import assert from 'node:assert/strict'
import { test } from 'node:test'
import { splitShot } from '../src/editing'
import { packageProject, unpackProject } from '../src/portable'
import { blank, emptyAnalysis, type Media, type Project } from '../src/project'
import {
  createSequence, currentSequence, deleteSequence, duplicateSequence, renameSequence,
  sequenceList, switchSequence, usesClipInOtherSequence, withSequenceTime,
} from '../src/sequences'

function editWithMedia() {
  const clip: Media = {
    id: 'source', name: 'source.jpg', kind: 'image', duration: 5,
    file: new File(['source bytes'], 'source.jpg', { type: 'image/jpeg' }),
    width: 640, height: 360, url: 'blob:source', thumb: 'blob:source',
  }
  const audio = new File(['audio bytes'], 'voice.wav', { type: 'audio/wav' })
  const music = new File(['music bytes'], 'music.wav', { type: 'audio/wav' })
  const shot = { id: 'shot', clipId: clip.id, start: 0, end: 5, offset: 0, locked: false }
  const project: Project = {
    ...blank(),
    duration: 5,
    clips: [clip],
    segments: [shot],
    tracks: [
      ...blank().tracks,
      { id: 'over', kind: 'overlay' }, { id: 'titles', kind: 'title' }, { id: 'sound', kind: 'audio' },
    ],
    overlays: [{ ...shot, id: 'overlay', track: 'over', start: 1, end: 4, visualKeyframes: [{ time: 0, opacity: 0.5 }] }],
    texts: [{ id: 'title', kind: 'title', track: 'titles', text: 'First cut', start: 1, end: 3 }],
    audio: [{ id: 'voice', track: 'sound', name: audio.name, file: audio, start: 2, end: 3, offset: 0, mix: { volume: 0.7 } }],
    song: { name: music.name, file: music, buffer: { duration: 5 } as AudioBuffer, analysis: emptyAnalysis },
    musicMix: { volume: 0.4 },
    beats: [{ time: 0.5, strength: 1 }],
    markers: [1.5],
  }
  return { project, clip, shot }
}

test('separate cuts and playheads share one relinkable bin', () => {
  const { project, clip, shot } = editWithMedia()
  const first = splitShot(project, shot, 2).project
  const firstId = currentSequence(first).id
  const blankTimeline = createSequence(first, 'Short version', 2.25)
  const secondId = currentSequence(blankTimeline).id
  assert.equal(blankTimeline.clips, first.clips)
  assert.deepEqual(blankTimeline.segments, [])
  assert.equal(blankTimeline.song, null)
  assert.equal(blankTimeline.overlays, undefined)
  assert.equal(blankTimeline.texts, undefined)
  assert.equal(blankTimeline.audio, undefined)
  assert.equal(currentSequence(blankTimeline).playhead, 0)
  assert.equal(usesClipInOtherSequence(blankTimeline, clip.id), true)

  const second = splitShot({ ...blankTimeline, duration: 5, segments: [shot] }, shot, 3).project
  const replacement = { ...clip, file: new File(['replacement'], clip.name), url: 'blob:replacement' }
  const switched = switchSequence({ ...second, clips: [replacement] }, firstId, 3.25)
  assert.equal(switched.clips[0], replacement)
  assert.equal(switched.segments[0].end, 2)
  assert.equal(currentSequence(switched).playhead, 2.25)
  assert.equal(switched.overlays, first.overlays)
  assert.equal(switched.texts, first.texts)
  assert.equal(switched.audio, first.audio)
  assert.equal(switched.song, first.song)
  assert.equal(switched.musicMix, first.musicMix)
  assert.equal(switched.beats, first.beats)
  assert.equal(switched.markers, first.markers)

  const back = switchSequence(switched, secondId, 1)
  assert.equal(back.clips[0], replacement)
  assert.equal(back.segments[0].end, 3)
  assert.equal(currentSequence(back).playhead, 3.25)
  assert.equal(currentSequence(switchSequence(back, firstId, 2)).playhead, 1)
})

test('duplicate scopes item IDs and edits while keeping media references', () => {
  const { project } = editWithMedia()
  const copy = duplicateSequence(project, 'Alternate', 3)
  assert.deepEqual(copy.segments, project.segments)
  assert.notEqual(copy.segments, project.segments)
  assert.notEqual(copy.overlays![0].visualKeyframes, project.overlays![0].visualKeyframes)
  assert.notEqual(copy.audio![0].mix, project.audio![0].mix)
  assert.equal(copy.audio![0].file, project.audio![0].file)
  assert.equal(copy.song?.buffer, project.song?.buffer)
  assert.notEqual(currentSequence(copy).id, currentSequence(project).id)
  assert.equal(currentSequence(copy).playhead, 3)

  const renamed = renameSequence(copy, ' Review cut ')
  assert.deepEqual(sequenceList(renamed).map(({ name }) => name), ['Timeline 1', 'Review cut'])
  const deleted = deleteSequence(renamed)
  assert.equal(currentSequence(deleted).id, currentSequence(project).id)
  assert.equal(currentSequence(deleted).playhead, 3)
  assert.equal(deleteSequence(deleted), deleted)
  assert.strictEqual(deleted.clips, renamed.clips)
})

async function manifestOf(packed: Blob) {
  const len = new DataView(await packed.slice(8, 12).arrayBuffer()).getUint32(0)
  return JSON.parse(await packed.slice(12, 12 + len).text())
}

function projectBlob(manifest: unknown) {
  const data = new TextEncoder().encode(JSON.stringify(manifest))
  const size = new DataView(new ArrayBuffer(4))
  size.setUint32(0, data.length)
  return new Blob(['MattCut1', size, data])
}

test('portable projects round-trip cuts and cross-sequence media references', async (t) => {
  class ImageStub {
    src = ''
    width = 640
    height = 360
    async decode() {}
  }
  let decodes = 0
  class AudioContextStub {
    async decodeAudioData() {
      decodes++
      return { duration: 5, numberOfChannels: 1, sampleRate: 44100, getChannelData: () => new Float32Array(64) }
    }
  }
  class WorkerStub {
    onmessage?: (event: { data: { analysis: typeof emptyAnalysis } }) => void
    postMessage() { this.onmessage?.({ data: { analysis: emptyAnalysis } }) }
    terminate() {}
  }
  const stubs = {
    Image: ImageStub,
    OfflineAudioContext: AudioContextStub,
    Worker: WorkerStub,
    document: {
      createElement: () => ({
        getContext: () => ({ drawImage() {} }),
        toDataURL: () => '',
      }),
    },
  }
  for (const [key, value] of Object.entries(stubs)) {
    const original = Object.getOwnPropertyDescriptor(globalThis, key)
    Object.defineProperty(globalThis, key, { value, configurable: true })
    t.after(() => {
      if (original) Object.defineProperty(globalThis, key, original)
      else Reflect.deleteProperty(globalThis, key)
    })
  }

  const { project, shot } = editWithMedia()
  const copy = duplicateSequence(project, 'Alternate', 1)
  const edited = splitShot(copy, copy.segments[0], 3).project
  const packed = await packageProject(withSequenceTime(edited, 3.5))
  const data = await manifestOf(packed)
  assert.equal(data.files.length, 3)
  assert.equal(data.clips.length, 1)
  assert.equal(data.song, data.sequences[0].song)
  assert.equal(data.audio[0].index, data.sequences[0].audio[0].index)

  const restored = await unpackProject(packed)
  t.after(() => restored.clips.forEach(({ url }) => URL.revokeObjectURL(url)))
  assert.equal(decodes, 1)
  assert.equal(currentSequence(restored).name, 'Alternate')
  assert.equal(currentSequence(restored).playhead, 3.5)
  assert.equal(restored.segments[0].end, 3)
  const original = switchSequence(restored, currentSequence(project).id, 4)
  assert.equal(currentSequence(original).playhead, 1)
  assert.deepEqual(original.segments, [shot])
  assert.deepEqual(original.overlays, project.overlays)
  assert.deepEqual(original.texts, project.texts)
  assert.equal(original.audio?.[0].file, restored.audio?.[0].file)
  assert.equal(original.song?.buffer, restored.song?.buffer)
  assert.equal(original.clips[0].file, restored.clips[0].file)
})

test('portable imports validate inactive timelines before any media loading', async () => {
  const legacy = await manifestOf(await packageProject(blank()))
  assert.equal(currentSequence(await unpackProject(projectBlob(legacy))).name, 'Timeline 1')
  const packed = await manifestOf(await packageProject(createSequence(blank(), 'Second', 0)))
  const malformed = [
    { ...packed, activeSequence: { ...packed.activeSequence, index: 2 } },
    { ...packed, sequences: [null] },
    { ...packed, sequences: [{ ...packed.sequences[0], id: packed.activeSequence.id }] },
    { ...packed, sequences: [{ ...packed.sequences[0], song: 0 }] },
    { ...packed, sequences: [{ ...packed.sequences[0], scene: { ...packed.sequences[0].scene, overlays: {} } }] },
    {
      ...packed,
      sequences: [{
        ...packed.sequences[0],
        scene: {
          ...packed.sequences[0].scene,
          segments: [{ id: 'bad', clipId: 'missing', start: 0, end: 2, offset: 0, locked: false }],
        },
      }],
    },
  ]
  for (const manifest of malformed) {
    await assert.rejects(unpackProject(projectBlob(manifest)), /unsupported format/)
  }
})
