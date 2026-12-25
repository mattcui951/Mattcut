import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Clip, Scene, Segment } from '../src/model'
import { belongs, inTurn } from '../src/render'
import { Composition, mediaLayers, outside, type Frame } from '../src/render-composition'

const clip = (id: string, sequence?: string): Clip =>
  ({ id, name: id, kind: sequence ? 'compound' : 'video', duration: 20, url: id, thumb: '', width: 1, height: 1, ...(sequence && { sequence }) })
const shot = (id: string, clipId: string, start: number, end: number, offset = 0, more: Partial<Segment> = {}): Segment =>
  ({ id, clipId, start, end, offset, locked: false, ...more })
type Inside = { segments?: Segment[]; overlays?: Segment[]; duration: number; transition?: Scene['transition'] }
const base = { ratio: '16:9' as const, beats: [], transition: 'cut' as const, zoom: false }
function composition({ segments = [], overlays = [], duration, transition = 'cut' }: Inside, inside: Record<string, Inside> = {}) {
  const tracks = [{ id: 'main', kind: 'main' }, { id: 'A', kind: 'overlay' }, { id: 'B', kind: 'overlay' }]
  const otherSequences = Object.entries(inside).map(([id, one]) => ({ id, name: id, timeline: { ...base, tracks, segments: [], overlays: [], texts: [], ...one } }))
  return new Composition({
    ...base, tracks, texts: [], segments, overlays, duration, transition, otherSequences,
    clips: [clip('a'), clip('b'), ...Object.keys(inside).map((id) => clip(id, id))],
  } as unknown as Scene)
}
const round = (value: number) => Math.round(value * 1e6) / 1e6
const ranges = (frame: Frame) => Object.fromEntries(mediaLayers(frame).map(({ segment, from, until }) => [segment.id, [round(from), round(until)]]))

test('a shot may be seen from its first to its last picture, in the time of its source', () => {
  const c = composition({ segments: [shot('1', 'a', 0, 5, 2), shot('2', 'a', 5, 8, 1, { speed: 2 }), shot('3', 'b', 9, 10)], duration: 10 })
  assert.deepEqual(ranges(c.frame(1)), { 1: [2, 7] })
  assert.deepEqual(ranges(c.frame(6)), { 2: [1, 7] })
  // After a gap.
  assert.deepEqual(ranges(c.frame(9.5)), { 3: [0, 1] })
  const { next } = c.frame(6)
  assert.deepEqual([next?.from, next?.until], [0, 1])
})

test('a transition that shows both shots lets the first one run on, during the whole shot', () => {
  const pair = (more: Partial<Segment>) => composition({ segments: [shot('1', 'a', 0, 4, 1, { speed: 2 }), shot('2', 'b', 4, 8, 3, more)], duration: 8 })
  const mixed = pair({ transition: 'dissolve', transitionDuration: 0.5 })
  assert.deepEqual(ranges(mixed.frame(1)), { 1: [1, 10] })
  assert.deepEqual(ranges(mixed.frame(4.2)), { 1: [1, 10], 2: [3, 7] })
  assert.deepEqual(ranges(pair({ transition: 'dissolve' }).frame(1)), { 1: [1, 9.42] })
  for (const transition of ['cut', 'flash'] as const) assert.deepEqual(ranges(pair({ transition, transitionDuration: 0.5 }).frame(1)), { 1: [1, 9] })
  const gap = composition({ segments: [shot('1', 'a', 0, 4), shot('2', 'b', 5, 8, 0, { transition: 'dissolve', transitionDuration: 0.5 })], duration: 8 })
  assert.deepEqual(ranges(gap.frame(1)), { 1: [0, 4] })
})

test('overlays have their own start and end', () => {
  const c = composition({ segments: [shot('1', 'a', 0, 9)], overlays: [shot('o', 'b', 2, 4, 3, { track: 'A' }), shot('p', 'b', 4, 6, 5, { track: 'A' })], duration: 9 })
  assert.deepEqual(ranges(c.frame(3)), { 1: [0, 9], o: [3, 5] })
  assert.deepEqual(ranges(c.frame(5)), { 1: [0, 9], p: [5, 7] })
})

test('a compound clip limits what is in it, at every depth', () => {
  const inside = { q: { segments: [shot('x', 'a', 0, 3, 1), shot('y', 'b', 3, 10, 2, { speed: 2 })], duration: 10 }, r: { segments: [shot('z', 'q', 0, 8, 1)], duration: 8 } }
  const one = composition({ segments: [shot('1', 'q', 0, 4, 1), shot('2', 'a', 4, 6)], duration: 6 }, inside)
  assert.deepEqual(ranges(one.frame(1)), { x: [2, 4] })
  assert.deepEqual(ranges(one.frame(3)), { y: [2, 6] })
  // Inside r from 2 to 5, which is from 3 to 6 inside q.
  const two = composition({ segments: [shot('1', 'r', 0, 3, 2), shot('2', 'a', 3, 6)], duration: 6 }, inside)
  assert.deepEqual(ranges(two.frame(1)), { y: [2, 8] })
})

test('a compound clip that goes out lets its last shot run on past its end, and only that one', () => {
  const next = (transition: 'dissolve' | 'cut') => shot('2', 'a', 4, 8, 0, { transition, transitionDuration: 0.5 })
  const inside = { q: { segments: [shot('x', 'a', 0, 6), shot('y', 'b', 6, 10, 1)], duration: 10 }, r: { segments: [shot('z', 'q', 0, 10)], duration: 10 } }
  for (const of of ['q', 'r']) {
    const c = composition({ segments: [shot('1', of, 0, 4, 6), next('dissolve')], duration: 8 }, inside)
    assert.deepEqual(ranges(c.frame(1)), { y: [1, 5.5] })
    assert.deepEqual(ranges(c.frame(4.2)), { y: [1, 5.5], 2: [0, 4] })
    assert.deepEqual(ranges(composition({ segments: [shot('1', of, 0, 4, 6), next('cut')], duration: 8 }, inside).frame(1)), { y: [1, 5] })
  }
  // It goes out before its end, so the cut inside still counts.
  const early = composition({ segments: [shot('1', 'q', 0, 4, 1.8), next('dissolve')], duration: 8 }, inside)
  assert.deepEqual(ranges(early.frame(1)), { x: [1.8, 6] })
  // Longer than what is in it, without a transition.
  const long = composition({ segments: [shot('1', 'q', 0, 12)], duration: 12 }, inside)
  assert.deepEqual(ranges(long.frame(9)), { y: [1, 5] })
})

test('parts of a multicamera clip are one range while the angle stays, and in the grid over every switch', () => {
  const inside = { q: { overlays: [shot('one', 'a', 0, 20, 0, { track: 'A' }), shot('two', 'b', 0, 20, 0, { track: 'B' })], duration: 20 } }
  const part = (id: string, start: number, end: number, angle: string, offset = start) => shot(id, 'q', start, end, offset, { angle })
  const segments = [part('1', 0, 3, 'A'), part('2', 3, 5, 'A'), part('3', 5, 9, 'B'), part('4', 9, 12, 'B', 10)]
  const c = composition({ segments, duration: 12 }, inside)
  for (const time of [1, 4]) assert.deepEqual(ranges(c.frame(time)), { one: [0, 5] })
  assert.deepEqual(ranges(c.frame(6)), { two: [5, 9] })
  // The last one jumps in its source, so it has a reader of its own.
  assert.deepEqual(ranges(c.frame(10)), { two: [10, 13] })
  assert.deepEqual(ranges(c.grid(segments[1], ['A', 'B'], 2, 4)), { one: [0, 9], two: [0, 9] })
  const above = segments.map((segment) => ({ ...segment, track: 'A' }))
  assert.deepEqual(ranges(composition({ overlays: above, duration: 12 }, inside).grid(above[2], ['A', 'B'], 2, 6)), { one: [0, 9], two: [0, 9] })
})

test('the live timeline before a rendered part ends where the part begins', () => {
  const c = composition({ segments: [shot('1', 'q', 0, 8, 1)], duration: 8 }, { q: { segments: [shot('x', 'a', 0, 20, 2)], duration: 20 } })
  assert.deepEqual(ranges(c.frame(4, { ...outside, until: 5 })), { x: [3, 8] })
  assert.deepEqual(ranges(c.frame(5.1)), { x: [3, 11] })
})

test('a rendered part has edges at every cut, also inside compound clips', () => {
  const inside = { q: { segments: [shot('x', 'a', 0, 3), shot('y', 'b', 3, 9)], overlays: [shot('i', 'a', 4, 5, 0, { track: 'A' })], duration: 9 } }
  const c = composition({ segments: [shot('1', 'a', 0, 6), shot('2', 'q', 6, 10, 1, { speed: 2 })], overlays: [shot('o', 'b', 2, 3, 0, { track: 'A' })], duration: 10 }, inside)
  const edges = (time: number, from: number, until: number) => { const { from: a, until: b } = c.edges(time, { from, until }); return [round(a), round(b)] }
  assert.deepEqual(edges(1, 0, 5), [0, 2])
  assert.deepEqual(edges(2.5, 0, 5), [2, 3])
  assert.deepEqual(edges(4, 0, 5), [3, 5])
  assert.deepEqual(edges(5.5, 5, 10), [5, 6])
  // The cut inside at 3 is at 7, and its overlay from 4 to 5 is from 7.5 to 8.
  assert.deepEqual(edges(6.5, 5, 10), [6, 7])
  assert.deepEqual(edges(7, 5, 10), [7, 7.5])
  assert.deepEqual(edges(7.7, 5, 10), [7.5, 8])
  assert.deepEqual(edges(9, 5, 10), [8, 10])
})

test('only the pictures of a shot belong to it, at every frame rate', () => {
  for (const rate of [24000 / 1001, 30000 / 1001, 30, 60]) {
    const length = 1 / rate, stamp = (frame: number) => Math.round((frame / rate) * 1e6) / 1e6
    // From frame 40 to the one before frame 90, also with a microsecond of rounding.
    for (const off of [-1e-6, 0, 1e-6]) {
      const range = { from: 40 / rate + off, until: 90 / rate + off }
      const right = Array.from({ length: 130 }, (_, frame) => frame).filter((frame) => belongs(stamp(frame), length, range))
      assert.deepEqual([right[0], right.at(-1), right.length], [40, 89, 50])
    }
    // A cut in the middle of a picture shows it on both sides.
    const middle = 60.5 / rate
    assert.ok(belongs(stamp(60), length, { from: 0, until: middle }) && belongs(stamp(60), length, { from: middle, until: 9 }))
    assert.ok(!belongs(stamp(61), length, { from: 0, until: middle }) && !belongs(stamp(59), length, { from: middle, until: 9 }))
  }
})

test('pictures of uneven length belong to a shot by their own length', () => {
  const stamps = [0, 0.045, 0.09, 0.1, 0.145, 0.19, 0.2], length = (i: number) => stamps[i + 1] - stamps[i]
  assert.deepEqual([0, 1, 2, 3, 4, 5].filter((i) => belongs(stamps[i], length(i), { from: 0.09, until: 0.19 })), [2, 3, 4])
  // Without a length only the picture at the start or later counts.
  assert.ok(!belongs(0.09, 0, { from: 0.1, until: 1 }) && !belongs(0.1, 0, { from: 0.1, until: 1 }) && belongs(0.101, 0, { from: 0.1, until: 1 }))
})

test('a shot that is shorter than one picture still has one', () => {
  const picture = [2, 1 / 30] as const
  assert.ok(belongs(...picture, { from: 2.01, until: 2.012 }))
  assert.ok(belongs(...picture, { from: 2, until: 2.0001 }))
  assert.ok(!belongs(2 + 1 / 30, 1 / 30, { from: 2, until: 2.0001 }))
})

test('a source that repeats is counted on from turn to turn', () => {
  const near = (stamp: number, time: number, duration = 4) => round(inTurn(stamp, time, duration))
  assert.equal(near(1, 1.02), 1)
  assert.equal(near(1, 9.02), 9)
  // Around the seam the picture can still be the last one, or already the first one.
  assert.equal(near(3.97, 8.01), 7.97)
  assert.equal(near(0, 7.99), 8)
  assert.equal(near(3.97, 8), 7.97)
  assert.equal(near(1, 9, Infinity), 1)
  assert.ok(!belongs(near(2, 9.98), 1 / 30, { from: 7, until: 10 }))
  assert.ok(belongs(near(1.97, 9.98), 1 / 30, { from: 7, until: 10 }))
})
