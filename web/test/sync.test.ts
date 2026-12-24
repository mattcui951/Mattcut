import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { AudioItem } from '../src/audio'
import type { Segment } from '../src/model'
import { blank, type Media, type Project } from '../src/project'
import { allItems } from '../src/selection'
import { placeSynced, syncing } from '../src/sync'
import { matchSound, monoRate, Resampler } from '../src/sync-match'
import { settle } from '../src/tracks'

/** Always the same noise for the same seed. */
function random(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 2147483648 - 1
  }
}
/** Something like speech: bursts of noise with their own length, loudness and color, and pauses between them. */
function scene(seconds: number, seed: number, rate = monoRate) {
  const next = random(seed), out = new Float32Array(Math.round(seconds * rate))
  for (let at = 0; at < out.length; ) {
    const length = Math.round((0.08 + 0.2 * Math.abs(next())) * rate), loud = 0.05 + 0.4 * Math.abs(next()), color = 0.2 + 0.7 * Math.abs(next())
    let low = 0
    for (let i = 0; i < length && at + i < out.length; i++) {
      low += color * (next() - low)
      out[at + i] = loud * Math.sin((Math.PI * i) / length) * low
    }
    at += length + Math.round(0.12 * Math.abs(next()) * rate)
  }
  return out
}
const power = (list: Float32Array) => list.reduce((sum, one) => sum + one * one, 0) / list.length
function noisy(sound: Float32Array, seed: number, below = 10) {
  const next = random(seed), scale = Math.sqrt((power(sound) * 3) / 10 ** (below / 10))
  return sound.map((one) => one + scale * next())
}
const cut = (sound: Float32Array, from: number, to: number, volume = 1) => sound.slice(Math.round(from * monoRate), Math.round(to * monoRate)).map((one) => one * volume)

test('two recordings of one scene are placed to within a sample, whichever began first', () => {
  const all = scene(60, 1)
  const a = noisy(cut(all, 5, 45), 2), later = noisy(cut(all, 17.123, 40, 0.2), 3), earlier = noisy(cut(all, 1.5, 30, 2), 4), tail = noisy(cut(all, 38, 60), 5)
  for (const [other, lag] of [[later, 12.123], [earlier, -3.5], [tail, 33]] as const) {
    const found = matchSound(a, other)
    assert.ok(Math.abs(found.lag - lag) < 0.0005, `${found.lag} is not ${lag}`)
    assert.ok(found.ratio >= 1.5, 'ratio ' + found.ratio)
  }
})

test('unrelated sound, silence and nothing at all have no clear peak', () => {
  const a = noisy(scene(40, 1), 2)
  for (let seed = 10; seed < 22; seed++) {
    const { ratio } = matchSound(a, noisy(scene(30, seed), seed + 50))
    assert.ok(ratio < 1.5, `ratio ${ratio} for ${seed}`)
  }
  assert.equal(matchSound(a, new Float32Array(monoRate * 5)).ratio, 0)
  assert.equal(matchSound(a, new Float32Array(0)).ratio, 0)
})

test('resampling keeps the time and the level, and drops what 8 kHz cannot hold', () => {
  for (const rate of [48000, 44100, 22050, 8000]) {
    const at = Array.from({ length: rate }, (_, i) => Math.sin(2 * Math.PI * 700 * (i / rate)))
    const mono = new Resampler(rate)
    // In uneven pieces, as decoders give them.
    for (let i = 0; i < at.length; i += 1000) mono.add(Float32Array.from(at.slice(i, i + 1000)))
    const out = mono.finish()
    assert.ok(Math.abs(out.length - monoRate) <= 1)
    for (let i = 100; i < 7900; i++) assert.ok(Math.abs(out[i] - Math.sin(2 * Math.PI * 700 * (i / monoRate))) < 0.02, `${rate}: ${i}`)
  }
  const high = new Resampler(48000)
  high.add(Float32Array.from({ length: 48000 }, (_, i) => Math.sin(2 * Math.PI * 7300 * (i / 48000))))
  assert.ok(power(high.finish().slice(100, 7900)) < 0.0005)
})

const video = (id: string) => ({ id, name: id + '.mp4', kind: 'video', duration: 20, width: 640, height: 360, url: '', thumb: '' }) as Media
const shot = (id: string, start: number, end: number, more: Partial<Segment> = {}): Segment => ({ id, clipId: 'v', start, end, offset: 0, locked: false, ...more })
const sound = (id: string, start: number, end: number, offset = 0) => ({ id, name: id + '.wav', file: new File([], id), start, end, offset, sourceDuration: 60, track: 'a' }) as AudioItem
const make = (more: Partial<Project>): Project => ({
  ...blank(), clips: [video('v'), { ...video('i'), kind: 'image' }], tracks: [...blank().tracks, { id: 'o', kind: 'overlay' }, { id: 'a', kind: 'audio' }], ...more,
})

test('the reference is the selected main shot, else the item that starts first, and pictures and titles do not count', () => {
  const p = make({ segments: [shot('m', 2, 8), shot('n', 8, 9), shot('pic', 9, 10, { clipId: 'i' })], overlays: [shot('o', 1, 4, { track: 'o' })], audio: [sound('s', 0, 5)] })
  const pick = (...ids: string[]) => syncing(p, ids.map((id) => allItems(p).find((item) => item.id === id)!)).map(({ id }) => id)
  assert.deepEqual(pick('o', 's', 'm', 'pic'), ['m', 's', 'o'])
  assert.deepEqual(pick('o', 's'), ['s', 'o'])
  assert.deepEqual(pick('o', 'pic'), ['o'])
  assert.throws(() => pick('m', 'n', 's'), /^Error: Sync works with one shot of the main track. Put the other cameras on overlay tracks.$/)
  const fast = { ...p, overlays: [{ ...p.overlays![0], speed: 2 }] }
  assert.throws(() => syncing(fast, [fast.overlays[0], p.audio![0]]), /^Error: Set the speed of these items to 1x before syncing.$/)
})

test('items move by their start and offset, are trimmed before 0 and go to a new track when theirs is taken', () => {
  const p = make({
    segments: [shot('m', 2, 8, { offset: 1 })], overlays: [shot('o', 9, 12, { track: 'o', offset: 0.5 })],
    audio: [sound('s', 0, 5, 3), sound('t', 5.5, 7), sound('gone', 20, 21)],
  })
  const place = (lags: [string, number][]) => {
    const { project, outside } = placeSynced(p, p.segments[0], new Map(lags))
    const done = settle(p, project)
    return { at: Object.fromEntries(allItems(done).map(({ id, start, end, ...item }) => [id, [start, end, 'offset' in item ? item.offset : 0].map((n) => +n.toFixed(6))])), done, outside }
  }
  // The file of the reference begins at 1 s on the timeline.
  const { at, done, outside } = place([['o', 2.25], ['s', -5]])
  assert.deepEqual(at.m, [2, 8, 1])
  assert.deepEqual(at.o, [3.75, 6.75, 0.5])
  // It would run from -1 to 4.
  assert.deepEqual(at.s, [0, 4, 4])
  assert.deepEqual(outside, [])
  assert.equal(done.tracks.length, p.tracks.length)
  const crowded = place([['s', 3]])
  assert.deepEqual(crowded.at.s, [7, 12, 3])
  const taken = place([['t', 1.5]])
  assert.deepEqual(taken.at.t, [2.5, 4, 0])
  assert.notEqual(taken.done.audio![1].track, 'a')
  assert.equal(taken.done.audio![0].track, 'a')
  // Nothing of this item would be left.
  assert.deepEqual(place([['gone', -10]]).outside, ['gone'])
  assert.equal(placeSynced(p, p.segments[0], new Map([['gone', -10]])).project, p)
})
