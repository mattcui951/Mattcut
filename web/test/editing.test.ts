import { test } from 'node:test'
import assert from 'node:assert/strict'
import { copyItems, pasteItems } from '../src/clipboard'
import { arrange, overlapsLayer, patchShot, stepLayer, timed, trimSource } from '../src/editing'
import { splitItem } from '../src/items'
import { atTime, blank, type Project } from '../src/project'
import { unpackProject } from '../src/portable'
import type { Segment } from '../src/model'
import { patchTrack } from '../src/tracks'
import { Composition, resolveVisual } from '../src/render-composition'

function example() {
  const a: Segment = { clipId: 'v', start: 0, end: 4, offset: 0, locked: false, id: 'a', speed: 2 }
  const b: Segment = { ...a, id: 'b', speed: 1, start: 4, end: 6 }
  const p: Project = {
    ...blank(),
    duration: 6,
    clips: [
      { id: 'v', duration: 10, width: 1280, height: 720, kind: 'video', url: '', thumb: '', name: 'Test' },
    ],
    segments: [a, b],
  }
  return { p, a, b }
}
test('trim source in with speed and ripple downstream shots', () => {
  const { p, a } = example()
  const next = trimSource(p, a, 'in', 1.5)
  assert.deepEqual(
    next.segments.map((s) => [s.start, s.end, s.offset]),
    [
      [0, 2.5, 3],
      [2.5, 4.5, 0],
    ],
  )
  assert.equal(next.duration, 4.5)
})
test('split and paste preserve source sampling and give new ids', () => {
  const { p, a, b } = example()
  const { project, right } = splitItem(p, a, 2)
  assert.equal(right.offset, 4)
  assert.equal(project.duration, 6)
  const dup = pasteItems(project, copyItems(project, [right.id]), { after: b, time: 3 })
  assert.equal(dup.project.duration, 8)
  assert.equal(dup.start, 6)
  assert.notEqual(dup.ids[0], right.id)
})
test('independent layers keep absolute time, locked shots prevent timing shifts', () => {
  const { p, a, b } = example()
  const overlay = { ...a, id: 'top', start: 3, end: 8 }
  const scene = timed({ ...p, overlays: [overlay] })
  assert.equal(scene.duration, 8)
  assert.equal(patchShot(scene, overlay, { end: 10 }).duration, 10)
  b.locked = true
  assert.throws(() => arrange(p, [b]))
  assert.throws(() => patchShot(p, a, { end: 1 }))
  assert.throws(() => splitItem(patchTrack(p, 'main', { locked: true }), a, 1))
})

test('split and trims preserve the motion path on both sides of non-keyed cuts', () => {
  const { p, a } = example()
  a.visualKeyframes = [
    { time: 0.5, x: 0, rotation: 0 },
    { time: 1, opacity: 1 },
    { time: 3.5, x: 0.75, rotation: 120 },
    { time: 4, opacity: 0 },
  ]
  const sample = (s: Segment, time: number) => resolveVisual(s.visual, s.visualKeyframes, time)
  const { project, right } = splitItem(p, a, 2)
  const left = project.segments[0]
  const trimmedIn = trimSource(p, a, 'in', 2).segments[0]
  const trimmedOut = trimSource(p, a, 'out', 2).segments[0]
  for (const segment of [right, trimmedIn]) {
    for (const time of [0, 0.5, 1.5, 2])
      assertVisualClose(sample(segment, time), sample(a, time + 2))
  }
  for (const segment of [left, trimmedOut]) {
    for (const time of [0, 0.5, 1.5, 2])
      assertVisualClose(sample(segment, time), sample(a, time))
  }
  assert.equal(a.visualKeyframes.length, 4)

  function assertVisualClose(actual: ReturnType<typeof sample>, expected: ReturnType<typeof sample>) {
    for (const key of ['x', 'rotation', 'opacity'] as const)
      assert.ok(Math.abs(actual[key] - expected[key]) < 1e-10, key)
  }
})

test('speed edits retime keyframes and moving an overlay keeps them relative', () => {
  const { p, a } = example()
  a.visualKeyframes = [{ time: 0, scaleY: 0.5 }, { time: 2, scaleY: 1 }, { time: 4, scaleY: 2 }]
  const faster = patchShot(p, a, { speed: 4, end: 2 }).segments[0]
  assert.deepEqual(faster.visualKeyframes, [
    { time: 0, scaleY: 0.5 },
    { time: 1, scaleY: 1 },
    { time: 2, scaleY: 2 },
  ])
  const overlay = { ...a, id: 'overlay' }
  const moved = patchShot({ ...p, overlays: [overlay] }, overlay, { start: 3, end: 7 }).overlays![0]
  assert.deepEqual(moved.visualKeyframes, a.visualKeyframes)
})
test('truncated portable projects cannot overwrite a draft', async () => {
  await assert.rejects(unpackProject(new Blob(['MattCut1'])))
  await assert.rejects(unpackProject(new Blob(['other file contents'])))
})

test('with the magnet off shots keep their time, and gaps show no shot', () => {
  const { p, a, b } = example()
  const free = { ...p, magnet: false }
  const next = arrange(free, [{ ...b, start: 7, end: 9 }, { ...a, start: 1, end: 3 }])
  assert.deepEqual(next.segments.map(({ id, start, end }) => [id, start, end]), [['a', 1, 3], ['b', 7, 9]])
  assert.equal(next.duration, 9)
  assert.throws(() => arrange(free, [a, { ...b, start: 3.9 }]), { message: 'There is no room on the main track.' })
  assert.throws(() => patchShot(free, a, { end: 5 }), { message: 'There is no room on the main track.' })
  const at = (time: number) => atTime(next.segments, time)?.id
  assert.deepEqual([0, 0.99, 1, 2.9, 3, 5, 7, 8.9, 9, 50].map(at), [undefined, undefined, 'a', 'a', undefined, undefined, 'b', 'b', 'b', 'b'])
  assert.equal(atTime([], 0), undefined)

  for (const transition of ['dissolve', 'flash', 'dip'] as const) {
    const joined = new Composition({ ...p, transition }).frame(4.01), apart = new Composition({ ...next, transition }).frame(7.01)
    assert.equal(!!joined.previous || joined.flash > 0, true)
    assert.deepEqual([apart.current?.segment.id, apart.previous, apart.flash], ['b', undefined, 0])
  }
  assert.equal(new Composition(next).frame(5).current, undefined)
})

test('an overlay moves one track at a time, and gets a new track where there is no room', () => {
  const { p, a } = example()
  const on = (id: string, track: string, start: number, end: number): Segment => ({ ...a, id, track, start, end })
  const scene: Project = {
    ...p, tracks: [...p.tracks, ...['low', 'middle', 'top'].map((id) => ({ id, kind: 'overlay' as const }))],
    overlays: [on('a', 'low', 0, 2), on('b', 'middle', 1, 3), on('c', 'top', 5, 6)],
  }
  const order = (q: Project) => q.tracks.slice(1).map(({ id }) => q.overlays!.filter((o) => o.track === id).map((o) => o.id).join(''))
  const [low, middle, top] = scene.overlays!
  assert.deepEqual([overlapsLayer(scene, low, 1), overlapsLayer(scene, low, -1), overlapsLayer(scene, middle, -1), overlapsLayer(scene, top, -1)], [true, false, true, false])
  assert.deepEqual(order(stepLayer(scene, low, 1)), ['', 'b', 'a', 'c'])
  assert.deepEqual(order(stepLayer(scene, middle, 1)), ['a', '', 'bc'])
  assert.deepEqual(order(stepLayer(scene, middle, -1)), ['b', 'a', '', 'c'])
  assert.equal(stepLayer(scene, top, 1), scene)
  assert.deepEqual(order(stepLayer(patchTrack(scene, 'top', { locked: true }), middle, 1)), ['a', '', 'c', 'b'])
})
