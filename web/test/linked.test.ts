import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { AudioItem } from '../src/audio'
import { followMain, patchShot, arrange } from '../src/editing'
import { moveItems, moveCut, placeItems, splitItem, swapShots, trimEdge, trimTo } from '../src/items'
import type { Clip, Segment, Track } from '../src/model'
import { blank, type Project } from '../src/project'
import { allItems, removeItems, updateItems } from '../src/selection'
import type { TextCue } from '../src/titles'
import { patchTrack } from '../src/tracks'

const shot = (id: string, start: number, end: number, more: Partial<Segment> = {}): Segment =>
  ({ id, clipId: 'video', start, end, offset: 0, locked: false, ...more })
const title = (id: string, start: number, end: number): TextCue => ({ id, kind: 'title', start, end, text: id, track: 't' })
const track = (id: string, kind: Track['kind']): Track => ({ id, kind })
function example(more: Partial<Project> = {}): Project {
  return {
    ...blank(), duration: 12, clips: [{ id: 'video', kind: 'video', duration: 20 } as Clip],
    tracks: [track('main', 'main'), track('o', 'overlay'), track('t', 'title'), track('a', 'audio')],
    segments: [shot('m1', 0, 4), shot('m2', 4, 8), shot('m3', 8, 12)],
    texts: [title('t1', 1, 2), title('t2', 5, 7), title('t3', 9, 10)],
    overlays: [shot('o2', 4.5, 9, { track: 'o', visualKeyframes: [{ time: 0, x: 0 }, { time: 4.5, x: 0.9 }] })],
    audio: [{ id: 'a2', name: 'a', file: new File([], 'a'), start: 4, end: 6, offset: 1, speed: 2, track: 'a', mix: { fadeIn: 0.2, fadeOut: 0.1 } }],
    ...more,
  }
}
const at = (p: Project) => Object.fromEntries(allItems(p).filter(({ track }) => track).map(({ id, start, end }) => [id, [+start.toFixed(4), +end.toFixed(4)]]))
const still = at(example())
const get = (p: Project, id: string) => allItems(p).find((item) => item.id === id)!
const run = (p: Project, next: Project, own: string[] = [], start?: string) => {
  const { project, removed } = followMain(p, next, own, start)
  return [at(project), removed] as const
}

test('items follow a shot that moves, and those that are off, locked, dragged or outside a shot stay', () => {
  const p = example(), next = swapShots(p, 0)
  assert.deepEqual(run(p, next), [{ t1: [5, 6], t2: [1, 3], t3: [9, 10], o2: [0.5, 5], a2: [0, 2] }, 0])
  const only = (follow: Partial<Project['follow']>) => { const q = example({ follow: { text: false, audio: false, overlay: false, ...follow } }); return run(q, swapShots(q, 0))[0] }
  assert.deepEqual(only({}), still)
  assert.deepEqual(only({ audio: true }), { ...still, a2: [0, 2] })
  assert.deepEqual(only({ overlay: true }), { ...still, o2: [0.5, 5] })
  const locked = updateItems(patchTrack(p, 't', { locked: true }), ['a2'], (item) => ({ ...item, locked: true }))
  assert.deepEqual(run(locked, swapShots(locked, 0))[0], { ...still, o2: [0.5, 5] })
  assert.deepEqual(run(p, next, ['t1', 'o2', 'a2'])[0], { ...still, t2: [1, 3] })
  // With a gap from 4 to 5, only the item inside a shot has something to follow.
  const gap = example({ magnet: false, segments: [shot('m1', 0, 4), shot('m2', 5, 8)], texts: [title('in gap', 4.2, 4.8), title('t2', 6, 7), title('after', 9, 10)] })
  assert.deepEqual(run(gap, arrange({ ...gap, magnet: true }, gap.segments))[0], { 'in gap': [4.2, 4.8], t2: [5, 6], after: [9, 10], o2: still.o2, a2: still.a2 })
})

test('trimming the start removes what lies in the removed part and cuts what reaches out of it', () => {
  const p = example({ texts: [title('gone', 4, 4.8), title('cut', 4.2, 6), title('tiny', 4.9, 5.55), title('kept', 6, 7), title('next', 9, 10)] })
  const [items, removed] = run(p, trimTo(p, get(p, 'm2'), 'start', 5.5, true), [], 'm2')
  assert.deepEqual(items, { cut: [4, 4.5], kept: [4.5, 5.5], next: [7.5, 8.5], o2: [4, 7.5], a2: [4, 4.5] })
  assert.equal(removed, 2)
  const { project } = followMain(p, trimEdge(p, get(p, 'm2'), 'start', 5.5), [], 'm2')
  const sound = get(project, 'a2') as AudioItem, layer = get(project, 'o2') as Segment
  assert.equal(sound.offset, 4)
  assert.deepEqual(sound.mix, { fadeIn: 0, fadeOut: 0.1 })
  assert.equal(layer.offset, 1)
  assert.ok(Math.abs(layer.visualKeyframes![0].x! - 0.2) < 1e-9)
  assert.equal(layer.visualKeyframes!.at(-1)!.time, 3.5)
  // Without the magnet the picture stays where it is, and so do the items.
  const free = { ...p, magnet: false }
  assert.deepEqual(run(free, trimTo(free, get(free, 'm2'), 'start', 5.5), [], 'm2')[0], { cut: [5.5, 6], kept: [6, 7], next: [9, 10], o2: [5.5, 9], a2: [5.5, 6] })
  // A start that is dragged out shows more before the items.
  assert.deepEqual(run(p, trimEdge(p, get(p, 'm1'), 'start', -1), [], 'm1')[0].next, [10, 11])
})

test('trimming the end removes what starts in the removed part', () => {
  const p = example()
  assert.deepEqual(run(p, trimTo(p, get(p, 'm2'), 'end', 5)), [{ t1: [1, 2], t3: [6, 7], o2: [4.5, 9], a2: [4, 6] }, 1])
  assert.deepEqual(run(p, patchShot(p, p.segments[1], { end: 10 }))[0], { ...still, t3: [11, 12] })
})

test('a change of speed divides the distance and keeps the length', () => {
  const p = example()
  const next = patchShot(p, p.segments[1], { speed: 2, end: 6 })
  assert.deepEqual(run(p, next), [{ t1: [1, 2], t2: [4.5, 6.5], t3: [7, 8], o2: [4.25, 8.75], a2: [4, 6] }, 0])
})

test('deleting a shot deletes its items, and dragging one takes them along', () => {
  const p = example()
  assert.deepEqual(run(p, removeItems(p, ['m2']), ['m2']), [{ t1: [1, 2], t3: [5, 6] }, 3])
  assert.deepEqual(run(p, moveItems(p, ['m1'], { dt: 0, cut: 12 }), ['m1'])[0], { t1: [9, 10], t2: [1, 3], t3: [5, 6], o2: [0.5, 5], a2: [0, 2] })
  const out = moveItems(p, ['m1'], { dt: 6, cut: 0, placement: placeItems(p, ['m1'], 'm1', { track: 'o' }) })
  assert.deepEqual(run(p, out, ['m1'])[0], { t1: [7, 8], t2: [1, 3], t3: [5, 6], o2: [0.5, 5], a2: [0, 2], m1: [6, 10] })
})

test('a project where nothing linked moves comes back as it is', () => {
  const p = example()
  const cut = splitItem(p, p.segments[1], 6).project
  assert.equal(followMain(p, { ...p, name: 'x' }).project.texts, p.texts)
  assert.equal(moveCut(p, 0, 5).texts, p.texts)
  assert.equal(cut.texts, p.texts)
})

test('a very short item is removed only when a cut leaves too little of it', () => {
  const p = example({ overlays: [], audio: [], texts: [title('short', 5, 5.05)] })
  assert.deepEqual(run(p, swapShots(p, 0)), [{ short: [1, 1.05] }, 0])
  assert.deepEqual(run(p, moveItems(p, ['m2'], { dt: 0, cut: 12 }), ['m2']), [{ short: [9, 9.05] }, 0])
  const gap = { ...p, magnet: false, segments: [shot('m1', 0, 3), shot('m2', 4, 8)] }
  assert.deepEqual(run(gap, arrange({ ...gap, magnet: true }, gap.segments)), [{ short: [4, 4.05] }, 0])
  assert.deepEqual(run(p, trimTo(p, get(p, 'm2'), 'start', 4.5, true), [], 'm2'), [{ short: [4.5, 4.55] }, 0])
  const cut = { ...p, texts: [title('rest', 4.2, 4.55)] }
  assert.deepEqual(run(cut, trimTo(cut, get(cut, 'm2'), 'start', 4.5, true), [], 'm2'), [{}, 1])
})
