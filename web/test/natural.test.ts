import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { prepareAudio, scheduleAudio, type AudioItem } from '../src/audio'
import { compoundClip } from '../src/compounds'
import type { Segment, Track } from '../src/model'
import { cuesInNatural, cuesOnTimeline, stretches, toNatural, toTimeline, type Stretch, type Voice } from '../src/natural'
import { recognizeOverlap } from '../src/overlap'
import { blank, emptyAnalysis, type Media, type Project, type Sequence } from '../src/project'
import { timelineData } from '../src/sequences'
import { mono, recognize } from '../src/speech'
import { beeping, beepsIn, install, soundFile } from './made-up-sound'

install()
const signal = new AbortController().signal
const close = (actual: number, wanted: number, slack: number, what = '') =>
  assert.ok(Math.abs(actual - wanted) <= slack, `${what} ${actual} instead of ${wanted}`)
const speeds = (table: Stretch[]) => table.map(({ start, speed }) => [Number(start.toFixed(6)), speed])

const beeps = [1, 3, 5, 7, 9]
const clipOf = (file: File, duration = 10): Media =>
  ({ id: file.name, kind: 'video', name: file.name, file, duration, url: '', thumb: '', width: 16, height: 9 })
const speech = clipOf(soundFile('speech', 10, beeping(...beeps)))
const silent = clipOf(new File(['no sound inside'], 'silent'))
const clips = [speech, silent]
const row = (id: string, kind: Track['kind'], more: Partial<Track> = {}): Track => ({ id, kind, ...more })
let ids = 0
const shot = (start: number, end: number, speed = 1, more: Partial<Segment> = {}): Segment =>
  ({ id: 'shot ' + ids++, clipId: 'speech', start, end, offset: 0, locked: false, speed, ...more })
const sound = (start: number, end: number, speed = 1, more: Partial<AudioItem> = {}): AudioItem =>
  ({ id: 'sound ' + ids++, name: 'speech', file: speech.file!, start, end, offset: 0, speed, track: 'a1', ...more })
const rows = [row('main', 'main'), row('o1', 'overlay'), row('o2', 'overlay'), row('a1', 'audio'), row('a2', 'audio')]
const make = (scene: Partial<Project>): Project => {
  const all = [...(scene.segments ?? []), ...(scene.overlays ?? []), ...(scene.audio ?? [])]
  return { ...blank(), clips, tracks: rows, duration: Math.max(...all.map(({ end }) => end)), ...scene }
}
/** A project with one compound clip, whose shots have the clip id `compound`. */
const compound = (inside: Project, scene: Partial<Project>, multicam?: Sequence['multicam']) => {
  const sequence: Sequence = { id: 'inside', name: 'compound', playhead: 0, compound: true, ...(multicam && { multicam }), timeline: timelineData(inside) }
  return make({ clips: [...clips, compoundClip('compound', sequence)], otherSequences: [sequence], ...scene })
}
/** Checks that the beeps lie where the table says, at their own pitch. */
function hears({ samples, table }: Awaited<ReturnType<typeof mono>>, wanted: number[]) {
  const found = beepsIn(samples)
  assert.equal(found.length, wanted.length, `beeps at ${found.map(({ at }) => toTimeline(table, at))}`)
  for (const [i, { at, hz }] of found.entries()) {
    close(at, toNatural(table, wanted[i]), 0.002, 'beep')
    close(hz, 1000, 10, 'pitch')
  }
}
function thereAndBack(table: Stretch[], duration: number) {
  const borders = [...table.map(({ start }) => start), duration]
  let before = -1
  for (const time of borders.flatMap((border, i) => (i ? [(border + borders[i - 1]) / 2, border] : [border]))) {
    const natural = toNatural(table, time)
    assert.ok(natural > before)
    before = natural
    close(toTimeline(table, natural), time, 1e-9)
  }
  for (const [i, one] of table.slice(1).entries()) close(one.natural, table[i].natural + (one.start - table[i].start) * table[i].speed, 1e-9, 'border')
}

const row3 = make({ segments: [
  shot(0, 4), shot(4, 7, 2, { offset: 2 }), shot(7, 11, 0.5, { offset: 0.5 }),
  // Goes on past the end of its file and begins again.
  shot(11, 17, 2, { offset: 4 }),
] })
const inRow3 = [1, 3, 4.5, 5.5, 6.5, 8, 11.5, 12.5, 13.5, 14.5, 15.5, 16.5]

test('three speeds in a row, a trimmed start and a loop: the table and the beeps', async () => {
  const heard = await mono(row3, 'camera', signal)
  assert.deepEqual(speeds(heard.table), [[0, 1], [4, 2], [7, 0.5], [11, 2]])
  assert.equal(toNatural(heard.table, 17), 24)
  assert.equal(heard.samples.length, 24 * 16000)
  thereAndBack(heard.table, 17)
  hears(heard, inRow3)
})

test('a gap has speed 1, neighbours of one speed are joined, and rounding at a cut makes no stretch', () => {
  const voice = (start: number, end: number, speed: number): Voice => ({ start, end, speed, place: [0] })
  const table = stretches([voice(0, 2.00000001, 2), voice(2, 4, 2.0001), voice(6, 8, 2)], 9)
  assert.deepEqual(speeds(table), [[0, 2], [4, 1], [6, 2], [8, 1]])
  thereAndBack(table, 9)
  assert.deepEqual(stretches([], 5), [{ start: 0, natural: 0, speed: 1 }])
  assert.deepEqual(stretches([voice(0, 5, 1.0005)], 5), [{ start: 0, natural: 0, speed: 1 }])
})

test('extracted sound has its own speed', async () => {
  const heard = await mono(make({
    segments: [shot(0, 5, 2, { mix: { mute: true } })],
    audio: [sound(0, 5, 2, { loopDuration: 10 })],
  }), 'mix', signal)
  assert.deepEqual(speeds(heard.table), [[0, 2]])
  hears(heard, [0.5, 1.5, 2.5, 3.5, 4.5])
})

test('speeds multiply through compounds, and a compound is slowed only from outside', async () => {
  const inside = make({ segments: [shot(0, 4), shot(4, 8, 0.5)] })
  const project = compound(inside, { segments: [shot(0, 1.5), shot(1.5, 5, 2, { clipId: 'compound', offset: 1 })] })
  const heard = await mono(project, 'camera', signal)
  // The compound begins at its first second, so its second part is heard from 3 seconds on.
  assert.deepEqual(speeds(heard.table), [[0, 1], [1.5, 2], [3, 1]])
  thereAndBack(heard.table, 5)
  hears(heard, [1, 1.5, 2.5, 4])
  const deeper: Sequence = { id: 'deeper', name: 'deeper', playhead: 0, compound: true, timeline: timelineData(make({ segments: [shot(0, 8, 0.5, { clipId: 'compound' })], clips: project.clips })) }
  const twice = await mono({
    ...project, clips: [...project.clips, compoundClip('deeper', deeper)], otherSequences: [...project.otherSequences!, deeper],
    segments: [shot(0, 4, 4, { clipId: 'deeper' })], duration: 4,
  }, 'camera', signal)
  // 4 x 0.5 x 1. The inner clip ends after 2 seconds, and then nothing is heard.
  assert.deepEqual(speeds(twice.table), [[0, 2], [2, 1]])
})

test('a multicamera clip has the speed of its shot and of its sound track', async () => {
  const inside = make({
    tracks: [row('main', 'main'), row('one', 'overlay'), row('sound', 'audio')],
    overlays: [shot(0, 8, 0.5, { track: 'one' })], audio: [sound(0, 8, 1, { track: 'sound' })],
  })
  const heard = await mono(compound(inside, { segments: [shot(0, 4, 2, { clipId: 'compound' })] }, { sound: 'sound' }), 'camera', signal)
  assert.deepEqual(speeds(heard.table), [[0, 2]])
  hears(heard, [0.5, 1.5, 2.5, 3.5])
})

test('which speed counts when several clips are heard at once', async () => {
  const speed = async (scene: Partial<Project>, source = 'mix') => (await mono(make(scene), source, signal)).table[0].speed
  const main = shot(0, 1, 2), over = (track: string, speed: number, more = {}) => shot(0, 1, speed, { track, ...more })
  const under = (track: string, speed: number, more = {}) => sound(0, 1, speed, { track, ...more })
  const muted = { mix: { mute: true } }, off = { mix: { volume: 0 } }
  // 1x always counts, up to a difference of 0.1 %.
  assert.equal(await speed({ segments: [main], audio: [under('a2', 1)] }), 1)
  assert.equal(await speed({ segments: [main], audio: [under('a2', 1.0009)] }), 1)
  assert.equal(await speed({ segments: [main], audio: [under('a2', 1.002)] }), 2)
  // Then the main track, and without it the nearest track, of two the one above.
  assert.equal(await speed({ segments: [main], overlays: [over('o1', 0.5)], audio: [under('a1', 4)] }), 2)
  const others = { overlays: [over('o1', 0.5)], audio: [under('a1', 4)] }
  for (const segments of [[], [{ ...main, ...muted }], [{ ...main, ...off }], [{ ...main, disabled: true }], [{ ...main, clipId: 'silent' }]])
    assert.equal(await speed({ segments, ...others }), 0.5)
  assert.equal(await speed({ segments: [main], ...others, tracks: [row('main', 'main', { muted: true }), ...rows.slice(1)] }), 0.5)
  assert.equal(await speed({ overlays: [over('o2', 0.5)], audio: [under('a1', 4)] }), 4)
  assert.equal(await speed({ audio: [under('a2', 0.5), under('a1', 4)] }), 4)
  // What cannot be heard does not keep it at 1x either.
  assert.equal(await speed({ segments: [main], audio: [under('a1', 1, muted)] }), 2)
  // The choice of a source leaves out mute and volume, so they do not count for the speed.
  assert.equal(await speed({ segments: [{ ...main, ...muted }], ...others, tracks: [row('main', 'main', { muted: true }), ...rows.slice(1)] }, 'camera'), 2)
  // The soundtrack counts only alone.
  const song = { name: 'song', file: speech.file!, buffer: (await prepareAudio(make({ audio: [under('a1', 1)] })))[0].buffer, analysis: emptyAnalysis }
  const { table } = await mono(make({ song, segments: [main], duration: 3 }), 'mix', signal)
  assert.deepEqual(speeds(table), [[0, 2], [1, 1]])
})

test('sound that goes on over a border has no gap or click, keeps its fades, and has no upper limit for its speed', async () => {
  const low = soundFile('low', 33, (time) => Math.sin(2 * Math.PI * 100 * time))
  // So quiet that only their speeds matter.
  const quiet = { mix: { volume: 0.000001 } }
  const { samples, table } = await mono(make({
    segments: [shot(0, 1.3, 2, quiet), shot(1.3, 4, 0.25, quiet)],
    audio: [sound(0, 4, 8, { file: low, offset: 0.0123, mix: { volume: 0.5, fadeIn: 2, fadeOut: 1 } })],
  }), 'mix', signal)
  assert.deepEqual(speeds(table), [[0, 2], [1.3, 0.25]])
  let worst = 0
  for (const [i, level] of samples.entries()) {
    const time = toTimeline(table, i / 16000)
    const wanted = 0.5 * Math.min(1, time / 2, 4 - time) * Math.sin(2 * Math.PI * 100 * (0.0123 + 8 * time))
    worst = Math.max(worst, Math.abs(level - wanted))
  }
  assert.ok(worst < 0.01, 'off by ' + worst)
})

test('a timeline that has only speed 1 gives the same samples as before', async () => {
  const inside = make({ segments: [shot(0, 3.3, 1, { offset: 1 / 3 })] })
  const project = compound(inside, {
    segments: [shot(0, 2.1, 1, { offset: 0.7, mix: { fadeIn: 0.5, fadeOut: 0.3 } }), shot(2.1, 4, 1, { clipId: 'compound', offset: 0.123456 }), shot(5, 17, 1, { offset: 4 })],
    audio: [sound(1, 3, 1, { offset: 0.2, mix: { volume: 0.4 } })],
  })
  const { samples, table } = await mono(project, 'mix', signal)
  assert.deepEqual(table, [{ start: 0, natural: 0, speed: 1 }])
  // The lines that made the sound before there was a table.
  const context = new OfflineAudioContext(1, Math.ceil(17 * 16000), 16000)
  scheduleAudio(context, context.destination, await prepareAudio(project), 0, 0, 17)
  const before = (await context.startRendering()).getChannelData(0)
  assert.equal(samples.length, before.length)
  assert.ok(samples.every((level, i) => level === before[i]))
  const cues = [{ start: 0.123, end: 1.234 }, { start: 1.234, end: 16.999 }]
  assert.deepEqual(cuesOnTimeline(table, cues), cues)
  assert.deepEqual(cuesInNatural(table, cues), cues)
})

/** Stands in for the speech model: one caption for each window that it gets, with the pitch as its text. */
function model(t: TestContext) {
  const real = Object.getOwnPropertyDescriptor(globalThis, 'Worker')
  class ModelStub {
    onmessage?: (event: { data: unknown }) => void
    postMessage({ samples, windows }: { samples: Float32Array; windows: { from: number; to: number; start: number; end: number }[] }) {
      const results = windows.map((window) => {
        const [{ at, hz }] = beepsIn(samples.subarray(window.from, window.to))
        return { window, chunks: [{ text: String(Math.round(hz / 100) * 100), timestamp: [at, at + 0.3] }] }
      })
      queueMicrotask(() => this.onmessage?.({ data: { type: 'done', results } }))
    }
    terminate() {}
  }
  Object.defineProperty(globalThis, 'Worker', { configurable: true, value: ModelStub })
  t.after(() => (real ? Object.defineProperty(globalThis, 'Worker', real) : Reflect.deleteProperty(globalThis, 'Worker')))
}
const listen = (project: Project, source: string) => recognize(project, source, 'en', signal, () => undefined)

test('captions land at the right place on the timeline', async (t) => {
  model(t)
  const cues = await listen(row3, 'camera')
  assert.deepEqual(cues.map(({ text }) => text), inRow3.map(() => '1000'))
  const { table } = await mono(row3, 'camera', signal)
  for (const [i, { start, end }] of cues.entries()) {
    const { speed } = table.findLast((one) => one.start <= inRow3[i])!
    close(start, inRow3[i], 0.002, 'start')
    close(end, inRow3[i] + 0.3 / speed, 0.002, 'end')
    assert.ok(!i || start >= cues[i - 1].end)
  }
})

test('separate tracks and split stereo hear every voice at its own speed', async (t) => {
  model(t)
  const other = soundFile('other', 10, beeping(2, 6))
  const places = (cues: { speaker?: string; start: number; text: string }[]) =>
    cues.map(({ speaker, start, text }) => [speaker, Number(start.toFixed(2)), text])
  const tracks = make({ segments: [shot(0, 3, 2)], audio: [sound(0, 5, 0.5, { file: other })] })
  assert.deepEqual(places(await recognizeOverlap(tracks, { mode: 'tracks' }, signal, () => undefined, listen)), [
    ['Speaker 2', 0.5, '1000'], ['Speaker 2', 1.5, '1000'], ['Speaker 2', 2.5, '1000'], ['Speaker 1', 4, '1000'],
  ])
  const both = soundFile('both', 10, beeping(1, 5), beeping(3, 7))
  const stereo = make({ audio: [sound(0, 2, 2, { file: both }), sound(2, 6, 0.5, { id: 'late', file: both, offset: 4 })] })
  assert.deepEqual(places(await recognizeOverlap(stereo, { mode: 'stereo', source: 'audio:late' }, signal, () => undefined, listen)), [
    ['Speaker 1', 0.5, '1000'], ['Speaker 2', 1.5, '1000'], ['Speaker 1', 4, '1000'],
  ])
})

test('speaker names get the pieces of sound that belong to the captions', async () => {
  const { samples, table } = await mono(row3, 'camera', signal)
  const captions = inRow3.map((start) => ({ start, end: start + 0.3 / table.findLast((one) => one.start <= start)!.speed, text: 'kept' }))
  for (const { start, end, text } of cuesInNatural(table, captions)) {
    close(end - start, 0.3, 1e-9, 'length')
    const [beep] = beepsIn(samples.subarray(Math.round(start * 16000), Math.round(end * 16000)))
    close(beep.at, 0, 0.002, 'beep')
    assert.equal(text, 'kept')
  }
})
