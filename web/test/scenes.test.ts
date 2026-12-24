import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Segment } from '../src/model'
import { blank, type Media, type Project } from '../src/project'
import { difference, toHsl } from '../src/scene-score'
import { findCuts, splitAtScenes, usedRange } from '../src/scenes'

const pixels = (...rgb: number[][]) => toHsl(new Uint8ClampedArray(rgb.flatMap((one) => [...one, 255])))
const frames = (...scores: number[]) => scores.map((score, i) => ({ time: i / 10, score }))

test('the score is the mean difference of hue, saturation and lightness, with hue in a circle', () => {
  assert.deepEqual([...pixels([255, 0, 0], [0, 0, 255], [255, 255, 255], [0, 0, 0])].map(Math.round), [0, 255, 128, 170, 255, 128, 0, 0, 255, 0, 0, 0])
  assert.equal(difference(pixels([0, 0, 0]), pixels([255, 255, 255])), 85)
  // From just above red to just below it is a short way.
  assert.ok(difference(pixels([255, 6, 0]), pixels([255, 0, 6])) < 1)
  assert.equal(difference(pixels([10, 200, 30]), pixels([10, 200, 30])), 0)
})

test('a cut stands out from its neighbours by the factor of the sensitivity, and by at least 15', () => {
  const found = (list: number[]) => (['low', 'medium', 'high'] as const).map((one) => findCuts(frames(...list), one).length)
  assert.deepEqual(found([1, 1, 15, 1, 1]), [1, 1, 1])
  assert.deepEqual(found([1, 1, 14.9, 1, 1]), [0, 0, 0])
  assert.deepEqual(found([10, 10, 35, 10, 10]), [0, 1, 1])
  assert.deepEqual(found([10, 10, 25, 10, 10]), [0, 0, 1])
  assert.deepEqual(found([10, 10, 40, 10, 10]), [1, 1, 1])
  // The first frame has no score, and the next cut needs half a second.
  assert.deepEqual(findCuts([{ time: 0 }, ...frames(0, 90, 0, 0, 0, 0, 90, 0).map((f) => ({ ...f, time: f.time + 0.1 }))], 'medium'), [0.2, 0.7])
  assert.equal(findCuts(frames(0, 90, 0, 0, 0, 90, 0), 'medium').length, 1)
})

const video = { id: 'v', name: 'v.mp4', kind: 'video', duration: 4, width: 640, height: 360, url: '', thumb: '' } as Media
const shot = (more: Partial<Segment>): Segment => ({ id: 'a', clipId: 'v', start: 0, end: 4, offset: 0, locked: false, ...more })
const make = (one: Segment, more: Partial<Project> = {}): Project => ({ ...blank(), clips: [video], segments: [one], duration: one.end, ...more })
const parts = (p: Project) => (p.overlays ?? p.segments).map(({ start, end, offset }) => [start, end, offset].map((n) => Math.round(n * 1000) / 1000))

test('splitting respects offset, speed, short parts and every pass of a loop', () => {
  let a = shot({})
  assert.deepEqual(parts(splitAtScenes(make(a), a, [1, 3])), [[0, 1, 0], [1, 3, 1], [3, 4, 3]])
  assert.equal(splitAtScenes(make(a), a, [1, 3]).segments[0].id, 'a')
  a = shot({ start: 1, end: 2.5, offset: 0.5, speed: 2 })
  assert.deepEqual(usedRange(video, a), [0.5, 3.5])
  assert.deepEqual(parts(splitAtScenes(make(a, { magnet: false }), a, [0.55, 1.5, 3.45])), [[1, 1.5, 0.5], [1.5, 2.5, 1.5]])
  a = shot({ end: 10, offset: 2 })
  assert.deepEqual(usedRange(video, a), [0, 4])
  assert.deepEqual(parts(splitAtScenes(make(a), a, [1, 3])), [[0, 1, 2], [1, 3, 3], [3, 5, 1], [5, 7, 3], [7, 9, 1], [9, 10, 3]])
  const over = shot({ track: 'o' })
  const p = make(shot({ id: 'm' }), { overlays: [over], tracks: [...blank().tracks, { id: 'o', kind: 'overlay' }] })
  assert.deepEqual(parts(splitAtScenes(p, over, [2])), [[0, 2, 0], [2, 4, 2]])
  assert.equal(splitAtScenes(p, over, [2]).segments, p.segments)
})
