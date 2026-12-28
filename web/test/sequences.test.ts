import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Sessions } from '../src/commands/sessions'
import { splitItem } from '../src/items'
import { adjacentMarker } from '../src/markers'
import { packageProject, unpackProject } from '../src/portable'
import { blank, emptyAnalysis, type Media, type Project } from '../src/project'
import {
  createSequence, currentSequence, deleteSequence, duplicateSequence, renameSequence,
  sequenceList, switchSequence, usesClipInOtherSequence, withSequenceTime,
} from '../src/sequences'
import { freezeName } from '../src/freeze'
import * as sequences from '../src/sequences'
import { atTime } from '../src/project'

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
  const first = splitItem(project, shot, 2).project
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

  const second = splitItem({ ...blankTimeline, duration: 5, segments: [shot] }, shot, 3).project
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
  const edited = splitItem(copy, copy.segments[0], 3).project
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

const rates = [24, 25, 30, 60, 50]
const cut = 2.0045351473922906
const shots = (...spans: [string, number, number][]) =>
  spans.map(([id, start, end]) => ({ id, clipId: 'source', start, end, offset: 0, locked: false }))
const timeline = (fps: number, duration: number, more: Partial<Project> = {}): Project =>
  ({ ...blank(), fps, duration, ...more })
/** One press of a step key, or of a big one. */
const step = (p: Project, time: number, frames: number) => sequences.restAt(p, sequences.stepFrom(p.fps!, time, frames))

test('steps land on exact frames over a thousand of them, from the start and from the middle', () => {
  for (const fps of rates) {
    const p = timeline(fps, 1100 / fps)
    for (const from of [0, 431]) {
      let time = from / fps
      for (let n = from + 1; n <= 1000; n++) assert.equal((time = step(p, time, 1)), n / fps, `${fps} fps, on to ${n}`)
      for (let n = 999; n >= 0; n--) assert.equal((time = step(p, time, -1)), n / fps, `${fps} fps, back to ${n}`)
    }
  }
})

test('a cut, a marker and an end between frames are reached only by a movement aimed at them', () => {
  const marker = 3.0123, end = 5.0071
  const p = timeline(30, end, { segments: shots(['a', 0, cut], ['b', cut, end]), markers: [marker] })
  for (const point of [0, cut, marker, end]) assert.equal(sequences.restAt(p, point), point)
  assert.equal(sequences.restAt(p, 2.02), 60 / 30)
  assert.equal(sequences.restAt(p, 60 / 30), 60 / 30)
  assert.equal(step(p, cut, 1), 61 / 30)
  assert.equal(step(p, cut, -1), 60 / 30)
  assert.equal(step(p, marker, 1), 91 / 30)
  assert.equal(step(p, marker, -1), 90 / 30)
  assert.equal(step(p, end, -1), 150 / 30)
  assert.equal(step(p, end, 1), end)
  assert.equal(sequences.restAt(p, -1), 0)
  assert.equal(sequences.restAt(p, 99), end)
  const starts = p.segments.map((shot) => shot.start)
  let time = 0
  for (const target of [cut, end]) assert.equal((time = sequences.restAt(p, starts.find((start) => start > time + 0.01) ?? p.duration)), target)
  for (const target of [cut, 0]) assert.equal((time = sequences.restAt(p, starts.toReversed().find((start) => start < time - 0.01) ?? 0)), target)
  assert.equal(sequences.restAt(p, adjacentMarker(p.markers!, 0, 1)!), marker)
  assert.equal(adjacentMarker(p.markers!, marker, 1), undefined)
})

test('a clip end before a gap, and the end of items of every kind, rest exactly where they are stored', () => {
  const p = timeline(30, 9, {
    segments: shots(['a', 0, cut], ['b', 3.0051, 9]),
    texts: [{ id: 'title', kind: 'title', track: 't', text: 'x', start: 4.0099, end: 4.5077 }],
  })
  for (const point of [cut, 3.0051, 4.0099, 4.5077]) assert.equal(sequences.restAt(p, point), point)
})

test('a beat between frames is a point, and of two points together the later one counts', () => {
  const beat = 3.0123, crooked = 5.9999999999999885
  const p = timeline(30, 9, { segments: shots(['a', 0, 6], ['b', 6, 9]), markers: [crooked], beats: [{ time: beat, strength: 1 }] })
  assert.equal(sequences.restAt(p, beat), beat)
  for (const time of [6, crooked]) assert.equal(sequences.restAt(p, time), 6)
  // Alone it stays as it is.
  assert.equal(sequences.restAt({ ...p, segments: [] }, 6), crooked)
})

test('the time of a keyframe between frames is aimed at, also one at the very end of its shot', () => {
  const p = timeline(30, 6, { segments: [{ ...shots(['a', cut, 6])[0], visualKeyframes: [{ time: 1, opacity: 1 }, { time: 6 - cut, opacity: 0 }] }] })
  for (const time of [cut + 1, 6 - 0.001]) assert.equal(sequences.restAt(p, time), time)
  assert.equal(sequences.restAt(p, 3.02), 90 / 30)
})

test('resting twice changes nothing, and a start a hair off a frame is that frame', () => {
  for (const [start, frame] of [[2.0000000000000027, 60], [7.999999999999981, 240]]) {
    const p = timeline(30, 10, { segments: shots(['old', 0, start], ['new', start, 10]) })
    const rested = step(p, (frame - 1) / 30, 1)
    assert.equal(rested, start)
    assert.equal(atTime(p.segments, rested)!.id, 'new')
    for (const time of [rested, 1.234, 2.02, 9.999, 10]) assert.equal(sequences.restAt(p, sequences.restAt(p, time)), sequences.restAt(p, time))
  }
})

/** A session as a command has it, without a window. */
const hidden = (project: Project) => new Sessions({ saveProject: async () => 1 } as never, () => ({} as never), async () => false).make(project, 0)

test('a stored playhead a hair off opens on its frame and changes nothing', () => {
  const p = timeline(30, 9, {
    segments: [{ ...shots(['a', 0, 6])[0], visualKeyframes: [{ time: 5.9999999999999885, opacity: 0.5 }] }, ...shots(['b', 6, 9])],
    markers: [1.5, 5.9999999999999885],
    activeSequence: { id: 'main', name: 'Timeline 1', playhead: 5.9999999999999885, index: 0 },
  })
  const session = hidden(p)
  assert.equal(session.view.cursor().time, 6)
  assert.deepEqual([session.project.segments, session.project.markers], [p.segments, p.markers])
  assert.equal(session.project.segments[0].visualKeyframes![0].time, 5.9999999999999885)
})

test('the frame rate changes and back, and undo and redo, give the frame of the stored playhead', async () => {
  const session = hidden(timeline(25, 4, { segments: shots(['a', 0, 4]), activeSequence: { id: 'main', name: 'Timeline 1', playhead: 1.04, index: 0 } }))
  const time = () => session.view.cursor().time
  assert.equal(time(), 26 / 25)
  await session.run('project set', { fps: '30' })
  assert.equal(time(), 31 / 30)
  await session.run('project set', { fps: '25' })
  assert.equal(time(), 26 / 25)
  await session.run('undo', {})
  assert.equal(time(), 31 / 30)
  await session.run('redo', {})
  assert.equal(time(), 26 / 25)
})

/** The picture that a time shows: a point that rests there, up to a millionth of a second short, counts as its picture. */
const pictureShown = (fps: number, time: number) => Math.floor((time + 2e-6) * fps)

test('stepping goes on past a clip end stored a third of a millionth short of its picture', () => {
  const end = 2.033333, p = timeline(30, 4, { segments: shots(['a', 0, end], ['b', end, 4]) })
  const way = [59 / 30, 60 / 30, end, 62 / 30, 63 / 30]
  let time = 58 / 30
  for (const wanted of way) assert.equal((time = step(p, time, 1)), wanted)
  for (const wanted of [...way.slice(0, -1).reverse(), 58 / 30]) assert.equal((time = step(p, time, -1)), wanted)
  assert.equal(freezeName('a.mp4', end, 30), 'a frame 0-02-01.png')
})

test('single and big steps cross a cut up to three millionths off its picture without staying or leaving one out', () => {
  const at = 61
  for (const fps of [24, 25, 30, 60]) for (let tenth = -30; tenth <= 30; tenth++) {
    const cut = at / fps + tenth * 1e-7
    const p = timeline(fps, 200 / fps, { segments: shots(['a', 0, cut], ['b', cut, 200 / fps]) })
    // The cut itself is on a whole picture for the count, when resting on that picture gives it.
    const snapped = sequences.restAt(p, at / fps) === cut
    for (const size of [1, 5]) for (const way of [1, -1]) {
      const starts = Array.from({ length: size }, (_, i) => (at - way * (i + 1)) / fps)
      for (const from of [...starts, cut]) {
        let time = from
        for (let i = 0; i < 10; i++) {
          const next = step(p, time, way * size), what = `${fps} fps, cut ${tenth} tenths of a millionth, ${way * size} from ${time}: ${next}`
          assert.ok(way * (next - time) > 0, what)
          if (time !== cut || snapped) assert.equal(pictureShown(fps, next) - pictureShown(fps, time), way * size, what)
          time = next
        }
      }
    }
  }
})
