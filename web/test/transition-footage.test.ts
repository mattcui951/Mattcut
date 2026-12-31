import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Scene, Segment } from '../src/model'
import { Composition, loopTime, mediaLayers } from '../src/render-composition'
import { partsOf, Signer } from '../src/signatures'

/** Every video here has 120 pictures, 4 s at 30 per second. */
const length = 4
const shot = (id: string, clipId: string, start: number, end: number, more: Partial<Segment> = {}): Segment =>
  ({ id, clipId, start, end, offset: 0, locked: false, ...more })
const mixed = (id: string, clipId: string, start: number, end: number, more: Partial<Segment> = {}) =>
  shot(id, clipId, start, end, { transition: 'dissolve', transitionDuration: 0.5, ...more })
type Inside = { segments?: Segment[]; overlays?: Segment[]; duration: number }
const base = { ratio: '16:9' as const, beats: [], transition: 'cut' as const, zoom: false, texts: [], tracks: [{ id: 'main', kind: 'main' }, { id: 'A', kind: 'overlay' }, { id: 'B', kind: 'overlay' }] }
function sceneOf(segments: Segment[], inside: Record<string, Inside> = {}, kind: 'video' | 'image' = 'video') {
  const clip = (id: string, sequence?: string) =>
    ({ id, name: id, kind: sequence ? 'compound' : kind, duration: length, url: id, thumb: '', width: 1, height: 1, ...(sequence && { sequence }) })
  return {
    ...base, segments, overlays: [], duration: segments.at(-1)!.end,
    clips: [clip('a'), clip('b'), ...Object.keys(inside).map((id) => clip(id, id))],
    otherSequences: Object.entries(inside).map(([id, one]) => ({ id, name: id, timeline: { ...base, segments: [], overlays: [], ...one } })),
  } as unknown as Scene
}
/** The number of the picture of a shot that the preview and the export read at this time. */
function picture(composition: Composition, id: string, time: number) {
  const found = mediaLayers(composition.frame(time)).find(({ segment }) => segment.id === id)
  assert.ok(found, `${id} is read at ${time}`)
  return Math.floor(loopTime(found.time, found.clip.duration) * 30 + 1e-6)
}
/** The pictures of shot `id` at these times. */
const pictures = (scene: Scene, id: string, times: number[]) => {
  const composition = new Composition(scene)
  return times.map((time) => picture(composition, id, time))
}
const pair = (end: number, more: Partial<Segment> = {}) => sceneOf([shot('1', 'a', 0, end, more), mixed('2', 'b', end, end + 4)])

test('with no footage left the last picture stands', () => {
  assert.deepEqual(pictures(pair(4), '1', [3.9, 4, 4.1, 4.45]), [117, 119, 119, 119])
})
test('with a little footage left the video goes on to its end and stands there', () => {
  assert.deepEqual(pictures(pair(3.9), '1', [3.9, 3.95, 4.05, 4.35]), [117, 118, 119, 119])
})
test('a repeating video goes on to the end of the pass of the cut', () => {
  assert.deepEqual(pictures(pair(11.9), '1', [5, 11.9, 11.95, 12.1, 12.35]), [30, 117, 118, 119, 119])
})
test('a cut at the end of a pass shows its last picture from the first moment', () => {
  assert.deepEqual(pictures(pair(12), '1', [11.9, 12, 12.3]), [117, 119, 119])
})
test('a cut that is stored a hair after the end of a pass starts no new pass', () => {
  assert.deepEqual(pictures(pair(4.0004), '1', [4.0004, 4.2]), [119, 119])
})
test('double and half speed need their own amount of footage', () => {
  assert.deepEqual(pictures(pair(2, { speed: 2 }), '1', [1.9, 2, 2.3]), [114, 119, 119])
  assert.deepEqual(pictures(pair(1.9, { speed: 2 }), '1', [1.9, 1.95, 2.2]), [114, 117, 119])
  assert.deepEqual(pictures(pair(8, { speed: 0.5 }), '1', [7.9, 8, 8.3]), [118, 119, 119])
})
test('a transition between shots inside a compound', () => {
  const scene = sceneOf([shot('o', 'q', 0, 8)], { q: { segments: [shot('x', 'a', 0, 4), mixed('y', 'b', 4, 8)], duration: 8 } })
  assert.deepEqual(pictures(scene, 'x', [4, 4.2, 4.45]), [119, 119, 119])
})
test('a compound that goes out, used to its end and before its end', () => {
  const used = sceneOf([shot('o', 'q', 0, 4), mixed('2', 'b', 4, 8)], { q: { segments: [shot('x', 'a', 0, 4)], duration: 4 } })
  assert.deepEqual(pictures(used, 'x', [4, 4.2]), [119, 119])
  // The video inside repeats, and the compound goes out just before the end of a pass.
  const early = sceneOf([shot('o', 'q', 0, 3.9), mixed('2', 'b', 3.9, 8)], { q: { segments: [shot('x', 'a', 0, 10)], duration: 10 } })
  assert.deepEqual(pictures(early, 'x', [3.9, 3.95, 4.05, 4.3]), [117, 118, 119, 119])
})
test('the camera that goes out in a multicamera clip', () => {
  const inside = { m: { overlays: [shot('x', 'a', 0, 10, { track: 'A' }), shot('y', 'b', 0, 10, { track: 'B' })], duration: 10 } }
  const scene = sceneOf([shot('o', 'm', 0, 4, { angle: 'A' }), mixed('p', 'm', 4, 8, { offset: 4, angle: 'B' })], inside)
  assert.deepEqual(pictures(scene, 'x', [4, 4.3]), [119, 119])
})
test('a camera that runs on through a transition stays one video', () => {
  const inside = { m: { overlays: [shot('x', 'a', 0, 10, { track: 'A' })], duration: 10 } }
  const composition = new Composition(sceneOf([shot('o', 'm', 0, 4, { angle: 'A' }), mixed('p', 'm', 4, 8, { offset: 4, angle: 'A' })], inside))
  const [now, before] = mediaLayers(composition.frame(4.2))
  assert.equal(before.key, now.key)
  assert.equal(before.time, now.time)
})
test('enough footage, a repeat without a transition and a still picture are as they were', () => {
  assert.deepEqual(pictures(pair(3), '1', [3, 3.2, 3.45]), [90, 96, 103])
  assert.deepEqual(pictures(sceneOf([shot('1', 'a', 0, 10)]), '1', [3.9, 4, 4.5, 9]), [117, 0, 15, 30])
  const still = new Composition(sceneOf([shot('1', 'a', 0, 5), mixed('2', 'b', 5, 9)], {}, 'image'))
  assert.equal(mediaLayers(still.frame(5.2)).find(({ segment }) => segment.id === '1')!.time, 5.2)
})
test('a part that 1.3.1 prepared is not used', async () => {
  const scene = { ...sceneOf([shot('1', 'a', 0, 5)]), transition: 'dissolve' } as Scene
  const signature = await new Signer(scene, (clip) => clip.url, { width: 1280, height: 720 }).signature(partsOf(scene)[0])
  assert.ok(signature)
  // What 7a3d088 gives for this scene.
  assert.notEqual(signature, '6a29ba2995754cbe397f3ae471faee4c27a86ececb35b8acbfee780cc3b135e7')
})
