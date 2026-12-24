import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { defaultVideoBitrate, exportDimensions, resolutions } from '../src/model'
import { packageProject, unpackProject } from '../src/portable'
import { blank } from '../src/project'

async function manifestOf(blob: Blob) {
  const length = new DataView(await blob.slice(8, 12).arrayBuffer()).getUint32(0)
  return JSON.parse(await blob.slice(12, 12 + length).text())
}
function projectBlob(manifest: unknown) {
  const data = new TextEncoder().encode(JSON.stringify(manifest))
  const size = new DataView(new ArrayBuffer(4))
  size.setUint32(0, data.length)
  return new Blob(['MattCut1', size, data])
}

test('a project without a format version opens as version 1', async () => {
  const { formatVersion, ...legacy } = await manifestOf(await packageProject({ ...blank(), name: 'Old', resolution: 1080 }))
  assert.equal(formatVersion, 3)
  const restored = await unpackProject(projectBlob(legacy))
  assert.deepEqual([restored.name, restored.resolution], ['Old', 1080])
})

test('version 3 keeps the MattCut1 header and round-trips each resolution', async () => {
  for (const resolution of [undefined, ...resolutions]) {
    const packed = await packageProject({ ...blank(), resolution })
    assert.equal(await packed.slice(0, 8).text(), 'MattCut1')
    assert.equal((await unpackProject(packed)).resolution, resolution)
  }
  const manifest = await manifestOf(await packageProject(blank()))
  manifest.scene.resolution = 900
  await assert.rejects(unpackProject(projectBlob(manifest)), /unsupported format/)
})

test('a newer version asks for an update, even when its data is unknown', async () => {
  const message = 'This project was saved by a newer version of MattCut. Update MattCut to open it.'
  const manifest = await manifestOf(await packageProject(blank()))
  await assert.rejects(unpackProject(projectBlob({ ...manifest, formatVersion: 4 })), { message })
  await assert.rejects(unpackProject(projectBlob({ formatVersion: 4, tracks: [] })), { message })
  for (const formatVersion of ['2', 0, 1.5, null])
    await assert.rejects(unpackProject(projectBlob({ ...manifest, formatVersion })), /unsupported format/)
})

test('export dimensions are even whole numbers for every size and ratio', () => {
  const long = { 480: 854, 720: 1280, 1080: 1920, 1440: 2560, 2160: 3840 }
  for (const size of resolutions) {
    assert.deepEqual(exportDimensions('16:9', size), { width: long[size], height: size })
    assert.deepEqual(exportDimensions('9:16', size), { width: size, height: long[size] })
    assert.deepEqual(exportDimensions('1:1', size), { width: size, height: size })
  }
  assert.deepEqual(resolutions.map(defaultVideoBitrate), [2_000_000, 4_000_000, 8_000_000, 16_000_000, 35_000_000])
})

const shot = (id: string, start: number, end: number) => ({ id, clipId: 'photo', start, end, offset: 0, locked: false })
const tracked = {
  tracks: [
    { id: 'main', kind: 'main', locked: true }, { id: 'over', kind: 'overlay', hidden: true },
    { id: 'title', kind: 'title' }, { id: 'caption', kind: 'caption' }, { id: 'sound', kind: 'audio', muted: true },
  ],
  magnet: false,
  follow: { text: true, audio: false, overlay: true },
  segments: [shot('a', 1, 3), shot('b', 4, 6)],
  overlays: [{ ...shot('c', 0, 2), track: 'over', group: 'pair', disabled: true }, { ...shot('d', 2, 3), track: 'over', group: 'pair' }],
  texts: [
    { id: 'e', kind: 'title', text: 'Title', start: 0, end: 2, track: 'title', locked: true },
    { id: 'f', kind: 'caption', text: 'Caption', start: 0, end: 2, track: 'caption' },
  ],
}

/** A file with a photo and the timeline above, changed by `patch`. */
async function trackedFile(patch: object = {}, sound: object[] = [{ id: 'g', name: 'g', start: 0, end: 1, offset: 0, track: 'sound', index: 0 }], extra: object = {}) {
  const manifest = await manifestOf(await packageProject(blank()))
  const data = new TextEncoder().encode(JSON.stringify({
    ...manifest,
    scene: { ...manifest.scene, ...tracked, ...patch },
    audio: sound,
    clips: [{ id: 'photo', name: 'photo.png', index: 0 }],
    files: [{ name: 'photo.png', type: 'image/png', size: 5 }],
    ...extra,
  }))
  const size = new DataView(new ArrayBuffer(4))
  size.setUint32(0, data.length)
  return new Blob(['MattCut1', size, data, 'photo'])
}

function stubImages(t: TestContext) {
  const stubs = {
    Image: class { src = ''; width = 4; height = 3; async decode() {} },
    document: { createElement: () => ({ getContext: () => ({ drawImage() {} }), toDataURL: () => '' }) },
  }
  for (const [key, value] of Object.entries(stubs)) {
    Object.defineProperty(globalThis, key, { value, configurable: true })
    t.after(() => Reflect.deleteProperty(globalThis, key))
  }
}

test('version 3 round-trips tracks, gaps, groups and flags', async (t) => {
  stubImages(t)
  const first = await unpackProject(await trackedFile())
  const second = await unpackProject(await packageProject(first))
  t.after(() => [...first.clips, ...second.clips].forEach(({ url }) => URL.revokeObjectURL(url)))
  for (const project of [first, second]) {
    for (const key of ['tracks', 'magnet', 'follow', 'segments', 'overlays', 'texts'] as const)
      assert.deepEqual(project[key], tracked[key], key)
    assert.equal(project.audio?.[0].track, 'sound')
    assert.equal(project.duration, 6)
  }
})

test('a file from before tracks opens upgraded, for every timeline', async (t) => {
  stubImages(t)
  const strip = ({ track: _track, group: _group, disabled: _disabled, ...item }: { [key: string]: unknown }) => item
  const old = {
    tracks: undefined, magnet: undefined, follow: undefined, trackLocked: true,
    segments: [shot('a', 0, 3), shot('b', 3, 6)],
    overlays: tracked.overlays.map(strip), texts: tracked.texts.map(strip),
  }
  for (const formatVersion of [undefined, 2]) {
    const whole = await manifestOf(await trackedFile(old))
    const second = { id: 'second', name: 'Second', playhead: 0, scene: whole.scene, song: null, audio: [] }
    const project = await unpackProject(await trackedFile(old, [], {
      formatVersion, sequences: [second], activeSequence: { id: 'main', name: 'First', playhead: 1, index: 0 },
    }))
    t.after(() => project.clips.forEach(({ url }) => URL.revokeObjectURL(url)))
    for (const timeline of [project, project.otherSequences![0].timeline]) {
      assert.deepEqual(timeline.tracks.map(({ kind, locked }) => [kind, !!locked]), [['main', true], ['overlay', false], ['title', false], ['caption', false]])
      assert.deepEqual([timeline.magnet, timeline.follow], [true, { text: false, audio: false, overlay: false }])
      assert.ok(!('trackLocked' in timeline))
    }
    // The upgraded project is a valid file of the new version.
    await unpackProject(await packageProject(project)).then(({ clips }) => clips.forEach(({ url }) => URL.revokeObjectURL(url)))
  }
})

test('every version 3 rule rejects a file that breaks it', async (t) => {
  stubImages(t)
  const { tracks, overlays, texts, segments } = tracked
  const [main, ...others] = tracks
  const broken: [string, object, object[]?][] = [
    ['no tracks', { tracks: undefined }],
    ['the same track id twice', { tracks: [...tracks, { id: 'over', kind: 'overlay' }] }],
    ['no main track', { tracks: others }],
    ['two main tracks', { tracks: [...tracks, { id: 'other', kind: 'main' }] }],
    ['a main track with another id', { tracks: [{ ...main, id: 'first' }, ...others] }],
    ['an unknown kind', { tracks: [...tracks, { id: 'x', kind: 'effect' }] }],
    ['a flag that is not a boolean', { tracks: [{ ...main, hidden: 1 }, ...others] }],
    ['a magnet that is not a boolean', { magnet: 'yes' }],
    ['no follow settings', { follow: undefined }],
    ['a follow setting that is not a boolean', { follow: { text: 1, audio: true, overlay: true } }],
    ['an overlay without a track', { overlays: [{ ...overlays[0], track: undefined }] }],
    ['an overlay on a missing track', { overlays: [{ ...overlays[0], track: 'gone' }] }],
    ['a title on a caption track', { texts: [{ ...texts[0], track: 'caption' }] }],
    ['a sound on an overlay track', {}, [{ id: 'g', name: 'g', start: 0, end: 1, offset: 0, track: 'over', index: 0 }]],
    ['two overlays at one time on a track', { overlays: [overlays[0], { ...overlays[1], start: 1.9 }] }],
    ['shots that overlap', { segments: [segments[0], { ...segments[1], start: 2.9 }] }],
    ['shots out of order', { segments: [segments[1], segments[0]] }],
    ['a gap with the magnet on', { magnet: true }],
    ['a shot with a track', { segments: [{ ...segments[0], track: 'over' }] }],
    ['an empty group', { overlays: [{ ...overlays[0], group: '' }] }],
    ['a group that is not text', { texts: [{ ...texts[0], group: 4 }] }],
    ['a disabled flag that is not a boolean', { segments: [{ ...segments[0], disabled: 'no' }] }],
    ['a locked flag that is not a boolean', { texts: [{ ...texts[0], locked: 1 }] }],
  ]
  for (const [name, patch, sound] of broken)
    await assert.rejects(trackedFile(patch, sound).then(unpackProject), /unsupported format/, name)
})

test('guides are kept, and damaged ones are refused', async () => {
  const guides = [{ id: 'a', axis: 'x' as const, at: 0.25 }, { id: 'b', axis: 'y' as const, at: 1 }]
  const packed = await packageProject({ ...blank(), guides })
  assert.deepEqual((await unpackProject(packed)).guides, guides)
  assert.equal((await unpackProject(await packageProject(blank()))).guides, undefined)
  const manifest = await manifestOf(packed)
  const [one] = guides
  for (const bad of [null, {}, [null], [{ ...one, id: '' }], [one, one], [{ ...one, axis: 'z' }], [{ ...one, at: 1.01 }], [{ ...one, at: -0.1 }], [{ ...one, at: 'x' }],
    Array.from({ length: 51 }, (_, i) => ({ ...one, id: String(i) }))])
    await assert.rejects(unpackProject(projectBlob({ ...manifest, scene: { ...manifest.scene, guides: bad } })), /unsupported format/, JSON.stringify(bad))
})
