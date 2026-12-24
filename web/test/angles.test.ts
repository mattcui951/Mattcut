import assert from 'node:assert/strict'
import { test } from 'node:test'
import { angleList, applySwitches, hasMulticam, multicamAt, setAngle, setSound, soundOf } from '../src/angles'
import { makeMulticam } from '../src/compounds'
import { timed } from '../src/editing'
import { splitItem } from '../src/items'
import type { Segment } from '../src/model'
import { blank, type Media, type Project } from '../src/project'

const media = (id: string): Media => ({ id, kind: 'video', duration: 30, name: id + '.mp4', url: '', thumb: '', width: 640, height: 360 })
const shot = (id: string, clipId: string, start: number, end: number, more: Partial<Segment> = {}): Segment => ({ id, clipId, start, end, offset: 0, locked: false, ...more })
/** Three cameras of 10 s, then a shot. */
function example(more: Partial<Segment> = {}) {
  const p = timed({
    ...blank(), clips: ['a', 'b', 'c'].map(media), tracks: [{ id: 'main', kind: 'main' }, { id: 'x', kind: 'overlay' }, { id: 'y', kind: 'overlay' }],
    segments: [shot('1', 'a', 0, 10), shot('end', 'a', 10, 12)], overlays: [shot('2', 'b', 0, 10, { track: 'x' }), shot('3', 'c', 0, 10, { track: 'y' })],
  })
  const { project } = makeMulticam(p, [p.segments[0], ...p.overlays!], '2', new Map())
  const made: Project = { ...project, segments: project.segments.map((s) => (s.id === '1' ? { ...s, ...more } : s)) }
  const ids = angleList(made, made.segments[0]).map(({ id }) => id)
  const read = (q: Project) => q.segments.map(({ start, end, offset, angle }) => [+start.toFixed(3), +end.toFixed(3), +offset.toFixed(3), angle ? 'abc'[ids.indexOf(angle)] : '-'])
  const at = (time: number, i: number) => ({ time, clipId: made.segments[0].clipId, angle: ids[i] })
  return { p: made, ids, read, at }
}

test('a multicamera shot knows its cameras and their sound', () => {
  const { p, ids } = example()
  assert.deepEqual(angleList(p, p.segments[0]).map(({ name }) => name), ['a.mp4', 'b.mp4', 'c.mp4'])
  assert.deepEqual([hasMulticam(p), hasMulticam({ ...p, segments: p.segments.slice(1) }), soundOf(p, p.segments[0])], [true, false, ids[1]])
  assert.equal(soundOf(setSound(p, p.segments[0], ids[2]), p.segments[0]), ids[2])
  assert.deepEqual([0, 9.99, 10, 12].map((time) => multicamAt(p, undefined, time)?.id), ['1', '1', undefined, undefined])
})

test('switches become cuts, and the last one ends where playback stopped', () => {
  const { p, read, at } = example({ mix: { fadeIn: 1, fadeOut: 2 }, transition: 'dip' })
  const cut = applySwitches(p, [at(2, 1), at(4, 2), at(6, 0)], 8)
  assert.deepEqual(read(cut), [[0, 2, 0, 'a'], [2, 4, 2, 'b'], [4, 6, 4, 'c'], [6, 10, 6, 'a'], [10, 12, 0, '-']])
  assert.deepEqual(cut.segments.map(({ mix, transition }) => [mix?.fadeIn, mix?.fadeOut, transition]), [[1, 0, 'dip'], [0, 0, 'cut'], [0, 0, 'cut'], [0, 2, 'cut'], [undefined, undefined, undefined]])
  assert.equal(new Set(cut.segments.map(({ id }) => id)).size, 5)
  // A switch replaces the cuts that were there.
  assert.deepEqual(read(applySwitches(cut, [at(3, 0)], 7)), [[0, 2, 0, 'a'], [2, 3, 2, 'b'], [3, 10, 3, 'a'], [10, 12, 0, '-']])
  assert.deepEqual(read(applySwitches(cut, [at(3, 1)], Infinity)), [[0, 2, 0, 'a'], [2, 10, 2, 'b'], [10, 12, 0, '-']])
  // Back to the first angle at once is no cut at all, and neither is a switch near an end.
  assert.deepEqual(read(applySwitches(p, [at(3, 0)], 5)), read(p))
  assert.deepEqual(read(applySwitches(p, [at(0.03, 1)], 9.97)), [[0, 10, 0, 'b'], [10, 12, 0, '-']])
  assert.deepEqual(applySwitches(p, [at(3, 1)], 3.03).segments, p.segments)
})

test('parts that run on alike are joined after a switch, others stay', () => {
  const { p, ids, read } = example({ mix: { volume: 0.5, fadeIn: 1, fadeOut: 2 }, visual: { saturation: 0.5 } })
  const first = splitItem(p, p.segments[0], 4), b = setAngle(first.project, first.right, ids[1])
  assert.equal(read(b).length, 3)
  const back = setAngle(b, b.segments[1], ids[0])
  assert.deepEqual(back.segments.map((s) => ({ ...s, visualKeyframes: undefined })), p.segments.map((s) => ({ ...s, visualKeyframes: undefined })))
  const change = (more: Partial<Segment>) => {
    const other = { ...b, segments: b.segments.map((s, i) => (i === 1 ? { ...s, ...more } : s)) }
    return setAngle(other, other.segments[1], ids[0]).segments.length
  }
  assert.deepEqual([change({}), change({ speed: 1 }), change({ visual: { saturation: 1 } }), change({ transition: 'dissolve' }), change({ offset: 4.5 }), change({ mix: { volume: 0.6 } }), change({ disabled: true })], [2, 2, 3, 3, 3, 3, 3])
  // A split that no switch touched stays.
  const twice = splitItem(b, b.segments[1], 7)
  assert.equal(read(setAngle(twice.project, twice.project.segments[0], ids[2])).length, 4)
})
