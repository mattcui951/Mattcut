import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { AudioItem } from '../src/audio'
import { makeCompound, makeMulticam, openCompound, opened } from '../src/compounds'
import { patchShot, timed } from '../src/editing'
import { resolutions, type Segment } from '../src/model'
import { packageProject, unpackProject } from '../src/portable'
import { blank, emptyAnalysis, type Media, type Project } from '../src/project'
import { removeItems } from '../src/selection'
import { createSequence, currentSequence, switchSequence, withSequenceTime } from '../src/sequences'
import type { TextCue } from '../src/titles'
import { patchTrack } from '../src/tracks'
import { MadeUpDisk } from './made-up-indexeddb'
import { startPage } from './made-up-pages'
import { install, soundFile } from './made-up-sound'

// A browser in which every video lasts 8 seconds. It cannot read one whose name begins with "damaged".
install()
const poster = 'data:image/jpeg;base64,AAAA', size = { width: 640, height: 360 }
const addresses = new Map<string, Blob>(), address = URL.createObjectURL
URL.createObjectURL = (file) => {
  const url = address(file)
  addresses.set(url, file as Blob)
  return url
}
class MadeUpVideo extends EventTarget {
  duration = 8
  videoWidth = size.width
  videoHeight = size.height
  private tell(event: string) { setImmediate(() => this.dispatchEvent(new Event(event))) }
  set src(url: string) { this.tell((addresses.get(url) as File).name.startsWith('damaged') ? 'error' : 'loadeddata') }
  set currentTime(_: number) { this.tell('seeked') }
  removeAttribute() {}
  load() {}
}
Object.assign(globalThis, {
  Image: class { src = ''; width = size.width; height = size.height; async decode() {} },
  Worker: class {
    onmessage?: (event: object) => void
    postMessage() { this.onmessage?.({ data: { analysis: emptyAnalysis } }) }
    terminate() {}
  },
  document: { createElement: (name: string) => (name === 'video' ? new MadeUpVideo() : { getContext: () => ({ drawImage() {} }), toDataURL: () => poster }) },
})

const media = (id: string, kind: 'video' | 'image', more: Partial<Media> = {}): Media => {
  const name = id + (kind === 'video' ? '.mp4' : '.png'), type = kind === 'video' ? 'video/mp4' : 'image/png'
  return { id, kind, name, duration: kind === 'video' ? 8 : 5, url: 'blob:' + id, thumb: poster, ...size, file: new File(['bytes of ' + id], name, { type }), ...more }
}
const shot = (id: string, clipId: string, start: number, end: number, more: Partial<Segment> = {}): Segment => ({ id, clipId, start, end, offset: 0, locked: false, ...more })
const music = soundFile('music.wav', 12, () => 0), voice = soundFile('voice.wav', 3, () => 0)
const sound = (id: string, start: number, end: number, more: Partial<AudioItem> = {}): AudioItem =>
  ({ id, name: 'voice.wav', file: voice, start, end, offset: 0, track: 'sounds', sourceDuration: 3, ...more })
const title = (id: string, start: number, end: number, more: Partial<TextCue> = {}): TextCue => ({ id, kind: 'title', text: id, start, end, track: 'titles', ...more })

/** Three shots with something on a track of every kind, in a project that never had another timeline. */
const made = (more: Partial<Project> = {}): Project => timed({
  ...blank(), name: 'Trip', clips: [media('one', 'video'), media('two', 'video'), media('photo', 'image')],
  tracks: [{ id: 'main', kind: 'main' }, { id: 'over', kind: 'overlay' }, { id: 'titles', kind: 'title' }, { id: 'captions', kind: 'caption' }, { id: 'sounds', kind: 'audio' }],
  segments: [shot('a', 'one', 0, 3), shot('b', 'photo', 3, 5), shot('c', 'two', 5, 9, { offset: 1.5, speed: 1.25 })],
  overlays: [shot('d', 'two', 1, 4, { track: 'over', visual: { x: 0.2, scale: 0.4, fit: 'fit' } })],
  texts: [title('Hello', 0, 2)], audio: [sound('e', 2, 4)],
  ...more,
})
const shotOf = (p: Project, id: string) => [...p.segments, ...(p.overlays ?? [])].find((one) => one.id === id)!
const change = (p: Project, id: string, more: Partial<Segment>) => patchShot(p, shotOf(p, id), more)
const compound = () => makeCompound(made(), ['a', 'b', 'd', 'Hello'])
const nested = () => {
  const { project, id } = compound()
  return makeCompound(project, [id, 'c'])
}
const cameras = () => {
  const p = made({ segments: [shot('a', 'one', 0, 6), shot('b', 'photo', 6, 8)], overlays: [shot('d', 'two', 1, 4, { track: 'over' })] })
  return makeMulticam(p, [p.segments[0], p.overlays![0]], 'd', new Map())
}
const linked = (id: string) => media(id, 'video', { offline: false, linked: { name: id + '.mp4' } as FileSystemFileHandle, linkedIdentity: { name: id + '.mp4', size: 12, digest: 'digest' } })

const kinds: Record<string, () => Project> = {
  'one timeline': made,
  'a new project': () => blank(),
  'several timelines': () => {
    const second = { ...createSequence(made(), 'Second', 1.5), segments: [shot('x', 'photo', 0, 2)] }
    return switchSequence(createSequence(timed(second), 'Third', 1), currentSequence(second).id, 0)
  },
  'a compound clip': () => compound().project,
  'nested compound clips': () => nested().project,
  'an open compound clip': () => {
    const { project, id } = nested()
    return openCompound(project, shotOf(project, id), 1)
  },
  'a compound clip on one of several timelines': () => createSequence(compound().project, 'Second', 2),
  cameras: () => cameras().project,
  'cameras with the other angle': () => {
    const { project, id } = cameras()
    return change(project, id, { angle: project.otherSequences![0].timeline.tracks[2].id })
  },
  'gaps with the magnet off': () => made({ magnet: false, follow: { text: false, audio: true, overlay: false }, segments: [shot('a', 'one', 1, 3), shot('b', 'photo', 4.5, 6)] }),
  ...Object.fromEntries(resolutions.map((resolution) => [`${resolution}p`, () => made({ resolution, ratio: '9:16', fps: 60 })])),
  'hidden, muted and locked tracks': () =>
    [['over', { hidden: true }], ['sounds', { muted: true }], ['titles', { locked: true }], ['main', { hidden: true, muted: true, locked: true }]].reduce((p, [id, patch]) => patchTrack(p, id as string, patch as object), made()),
  'linked media': () => made({ clips: [linked('one'), media('two', 'video'), media('photo', 'image')] }),
  'a video that the browser cannot read': () => made({ clips: [media('damaged', 'video', { offline: true, duration: 7.5 }), ...made().clips] }),
  'items that are off and deleted': () => removeItems(change(change(made(), 'a', { disabled: true }), 'd', { disabled: true, locked: true }), ['b', 'e']),
  'a deleted compound clip': () => {
    const { project, id } = compound()
    return removeItems(project, [id])
  },
  guides: () => made({ guides: [{ id: 'g', axis: 'x', at: 0.25 }, { id: 'h', axis: 'y', at: 1 }] }),
  'links and groups': () => made({ segments: [shot('a', 'one', 0, 3, { group: 'pair' }), shot('b', 'photo', 3, 5)], audio: [sound('e', 0, 3, { group: 'pair' })], texts: [title('Hello', 0, 2, { group: 'pair' })] }),
  markers: () => made({ markers: [0.5, 7], markerDetails: [{ time: 7, name: 'Chorus', color: '#ff8800' }] }),
  'a song with beats': () => made({
    song: { name: 'music.wav', file: music, buffer: new AudioBuffer({ length: 12 * 48000, sampleRate: 48000 }), analysis: emptyAnalysis }, musicMix: { volume: 0.5, fadeIn: 1, fadeOut: 2 },
    beats: [{ time: 1, strength: 0.9 }, { time: 2.25, strength: 1, manual: true }], emphasis: 'bass', options: { every: 2, strongOnly: true, minDuration: 0.5, maxDuration: 4, seed: 7 },
  }),
  // A title has no keyframes. Shots and overlays do.
  'titles and keyframes': () => made({
    texts: [
      title('Look', 0, 2, { size: 60, color: '#112233', font: 'Serif', position: 'top', align: 'left', effect: 'outline', outlineEnabled: true, outlineColor: '#000000', outlineWidth: 4, rotation: 5, opacity: 0.5, shiftX: 0.1, letterSpacing: 2, lineSpacing: 10, shadowEnabled: true, shadowAngle: 45 }),
      title('Said', 2, 4, { kind: 'caption', track: 'captions', speaker: 'Ann', hideSpeaker: true, language: 'en', translation: { text: '说', language: 'zh', source: 'Said', view: 'both' } }),
    ],
    segments: [shot('a', 'one', 0, 3, { visualKeyframes: [{ time: 0, x: 0 }, { time: 3, x: 0.3, opacity: 0.2 }], mix: { volume: 0.4, mute: true } }), shot('b', 'photo', 3, 5, { transition: 'dissolve', transitionDuration: 0.5 })],
    overlays: [shot('d', 'two', 1, 4, { track: 'over', visualKeyframes: [{ time: 0.5, scaleX: 0.5, scaleY: 0.5, rotation: 90 }] })],
  }),
  'settings of the timeline': () => made({
    ratio: '1:1', fps: 24, transition: 'wipe-left', zoom: true, background: '#102030', stillSeconds: 3, frameStep: 2, canvasFill: { mode: 'image', name: 'wall.png', src: 'data:image/png;base64,AAAA' },
    audio: [sound('e', 2, 8, { speed: 0.5, loopDuration: 3, mix: { fadeIn: 0.5 }, disabled: true })],
  }),
}

/** What an opened project has to be. Each line is a difference that is meant, with its reason. */
function wanted(written: Project, back: Project): Project {
  // The file never opens inside a compound clip, and compound clips that nothing shows only wait for undo.
  const p = opened(written)
  return {
    ...p,
    // It is another project than the one that was saved, and no upgraded copy.
    id: back.id, upgradedFrom: undefined,
    clips: p.clips.map((clip, i) => (clip.kind === 'compound' ? clip : {
      ...clip,
      // The address belongs to the page that opened the file.
      url: back.clips[i].url,
      // The file has the media itself, so the link to the disk ends, with what a linked file was known by and whether it was there.
      ...(clip.linked && { linked: undefined, linkedIdentity: undefined, offline: undefined }),
    })),
    // The way back into a compound clip is not saved. With other timelines the open one always has its name.
    activeSequence: p.activeSequence || p.otherSequences?.length ? { ...currentSequence(p), path: undefined } : undefined,
    // No list and an empty one are the same.
    audio: p.audio ?? [],
    otherSequences: (p.otherSequences ?? []).map((one) => ({ ...one, timeline: { ...one.timeline, audio: one.timeline.audio ?? [] } })),
  }
}

/** Values to compare. JSON has no `undefined`. Of a file the bytes, name and type count: the date in a project file is the one of opening. */
async function plain(value: unknown): Promise<unknown> {
  if (value instanceof File) return { name: value.name, type: value.type, bytes: await value.text() }
  if (value instanceof AudioBuffer) return { seconds: value.duration }
  if (Array.isArray(value)) return Promise.all(value.map(plain))
  if (typeof value !== 'object' || !value) return value
  const entries = Object.entries(value).filter(([, one]) => one !== undefined)
  return Object.fromEntries(await Promise.all(entries.map(async ([key, one]) => [key, await plain(one)])))
}

for (const [kind, make] of Object.entries(kinds))
  test(`a project file gives back ${kind}`, async () => {
    const project = make()
    for (const [place, part] of [['the beginning', 0], ['the middle', 0.5], ['the end', 1]] as const) {
      const written = withSequenceTime(project, project.duration * part), back = await unpackProject(await packageProject(written))
      assert.notEqual(back.id, written.id)
      assert.deepEqual(await plain(back), await plain(wanted(written, back)), 'the playhead at ' + place)
    }
  })

type Manifest = { activeSequence?: object | null; sequences: Record<string, unknown>[]; clips: { sequence?: string }[] }
/** The same file with another description at its start. */
async function rewritten(file: Blob, edit: (manifest: Manifest) => void) {
  const length = new DataView(await file.slice(8, 12).arrayBuffer()).getUint32(0), manifest = JSON.parse(await file.slice(12, 12 + length).text())
  edit(manifest)
  const text = new TextEncoder().encode(JSON.stringify(manifest)), head = new DataView(new ArrayBuffer(4))
  head.setUint32(0, text.length)
  return new Blob(['MattCut1', head, text, file.slice(12 + length)])
}
/** As MattCut wrote files until the open timeline was always named. */
const older = (file: Blob) => rewritten(file, (manifest) => { delete manifest.activeSequence })
const main = { id: 'main', name: 'Timeline 1', playhead: 0, index: 0 }
const fresh = { 'a compound clip': () => compound().project, cameras: () => cameras().project, 'nested compound clips': () => nested().project }

test('a new project with compound clips names its open timeline, and one written without it opens too', async () => {
  for (const [kind, make] of Object.entries(fresh)) {
    const project = make()
    assert.equal(project.activeSequence, undefined, kind)
    const file = await packageProject(project)
    let named: unknown
    await rewritten(file, (manifest) => { named = manifest.activeSequence })
    assert.deepEqual(named, main, kind)
    for (const one of [file, await older(file)]) {
      const back = await unpackProject(one)
      assert.deepEqual(await plain(back), await plain(wanted(project, back)), kind)
    }
  }
})

test('without its open timeline a file is refused when anything else than compound clips is in it', async () => {
  const file = await packageProject(compound().project)
  const damaged: Record<string, (manifest: Manifest) => void> = {
    'a normal timeline': (m) => { delete m.sequences[0].compound },
    'another normal timeline': (m) => { m.sequences.push({ ...m.sequences[0], id: 'other', name: 'Other', compound: undefined }) },
    'a wrong mark': (m) => { m.sequences[0].compound = 1 },
    'nothing in place of a timeline': (m) => { m.sequences.push(null as never) },
    'the id of the open timeline': (m) => { m.sequences[0].id = m.clips.at(-1)!.sequence = 'main' },
    'nothing as the open timeline': (m) => { m.activeSequence = null },
    'a compound clip as the open timeline': (m) => { m.activeSequence = { ...main, compound: true } },
  }
  for (const [name, damage] of Object.entries(damaged))
    await assert.rejects(unpackProject(await rewritten(await older(file), damage)), { message: 'This MattCut file is incomplete or has an unsupported format.' }, name)
})

test('a browser that stores no files keeps projects with compound clips in one piece, and opens, copies and deletes them', async () => {
  for (const [kind, make] of Object.entries(fresh)) {
    const disk = new MadeUpDisk(), page = await startPage(disk), project = make(), { id } = project
    page.base.refusesFiles = true
    await page.project.saveProject(project)
    const [record] = disk.rows('mattcut-studio', 'projects')
    assert.ok(record.packed instanceof ArrayBuffer, kind)
    const same = async (of: string, name = project.name) => {
      const { project: back } = await page.project.restore(of)
      assert.deepEqual(await plain(back), await plain({ ...wanted(project, back), name }), kind)
    }
    await same(id)
    // As it was stored before.
    record.packed = await (await older(new Blob([record.packed]))).arrayBuffer()
    await same(id)
    const copy = await page.project.duplicateProject(id, id)
    await same(copy.id, copy.name)
    await page.project.deleteProject(id)
    await page.project.undelete(id)
    await same(id)
  }
})
