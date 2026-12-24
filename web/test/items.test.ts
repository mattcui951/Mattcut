import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { AudioItem } from '../src/audio'
import type { Clip, Segment, Track } from '../src/model'
import {
  moveCut, moveItems, nearestCut, nudgeItems, placeItems, snapPoints, snapTo, splitItem, splitItems, stepItems, swapShots, trimEdge, trimTo,
  underPlayhead, type Target,
} from '../src/items'
import { blank, type Project } from '../src/project'
import { allItems } from '../src/selection'
import type { TextCue } from '../src/titles'
import { patchTrack, protect, settle } from '../src/tracks'

const clip = (id: string, kind: Clip['kind'], duration: number) => ({ id, kind, duration, name: id }) as Clip
const shot = (id: string, start: number, end: number, more: Partial<Segment> = {}): Segment =>
  ({ id, clipId: 'video', start, end, offset: 0, locked: false, ...more })
const title = (id: string, start: number, end: number, track: string): TextCue => ({ id, kind: 'title', start, end, text: id, track })
const sound = (id: string, start: number, end: number, track: string, more: Partial<AudioItem> = {}): AudioItem =>
  ({ id, name: id, file: new File([], id), start, end, offset: 0, track, ...more })
const track = (id: string, kind: Track['kind']): Track => ({ id, kind })
function example(magnet = true): Project {
  return {
    ...blank(), duration: 9, magnet, clips: [clip('video', 'video', 4), clip('photo', 'image', 3)],
    tracks: [track('main', 'main'), track('o1', 'overlay'), track('o2', 'overlay'), track('t1', 'title'), track('t2', 'title'), track('a1', 'audio'), track('a2', 'audio')],
    segments: [shot('m1', 0, 2, { transition: 'wipe-left', transitionDuration: 0.5, visual: { rotation: 5 } }), shot('m2', 2, 5), shot('m3', 5, 9)],
    overlays: [shot('x', 0, 2, { track: 'o1' }), shot('y', 4, 6, { track: 'o1' }), shot('z', 1, 5, { track: 'o2' })],
    texts: [title('low', 0, 2, 't1'), title('high', 5, 8, 't2')],
    audio: [sound('s1', 1, 4, 'a1'), sound('s2', 4, 9, 'a2')],
  }
}
/** Every item as "track start-end", with new tracks named by their place. */
function look(before: Project, after: Project) {
  const p = settle(before, after)
  const rows = p.tracks.map(({ id }) => (before.tracks.some((t) => t.id === id) ? id : 'new' + p.tracks.findIndex((t) => t.id === id)))
  return Object.fromEntries(allItems(p).map((item) =>
    [item.id, [rows[p.tracks.findIndex(({ id }) => id === (item.track ?? 'main'))], +item.start.toFixed(3), +item.end.toFixed(3)].join(' ')]))
}
/** Only what differs from the project before. */
function moved(before: Project, after: Project) {
  const old = look(before, before)
  return Object.fromEntries(Object.entries(look(before, after)).filter(([id, value]) => old[id] !== value))
}
const drag = (p: Project, ids: string[], dt: number, target?: Target, cut = 0) => {
  const placement = target && placeItems(p, ids, ids.at(-1)!, target)
  assert.ok(!target || placement, 'the items can go there')
  return moved(p, moveItems(p, ids, { dt, placement, cut }))
}

test('items move together in time, and one that lands on occupied time gets a track next to its own', () => {
  const p = example()
  assert.deepEqual(drag(p, ['y', 'low', 's1'], 1), { y: 'o1 5 7', low: 't1 1 3', s1: 'a1 2 5' })
  assert.deepEqual(drag(p, ['y'], -3), { y: 'new2 1 3' })
  const q = { ...p, audio: [...p.audio!, sound('s3', 4, 6, 'a1')] }
  assert.deepEqual(drag(q, ['s3'], -2), { s3: 'new6 2 4' })
})

test('items change tracks and keep their distance', () => {
  const p = example()
  assert.deepEqual(drag(p, ['x'], 5, { track: 'o2' }), { x: 'o2 5 7' })
  assert.deepEqual(drag(p, ['x'], 0, { track: 'o2' }), { x: 'new3 0 2' })
  assert.deepEqual(drag(p, ['y', 'z'], 0, { after: 'o2' }), { y: 'o2 4 6', z: 'new3 1 5' })
  assert.deepEqual(drag(p, ['z', 'y'], 0, { track: 'o2' }), { y: 'o2 4 6', z: 'new3 1 5' })
  assert.deepEqual(drag(p, ['s1'], 0, { after: 'a2' }), { s1: 'new6 1 4' })
  assert.equal(placeItems(p, ['x'], 'x', { track: 't1' }), undefined)
  assert.equal(placeItems(p, ['low', 's1'], 's1', { track: 'a2' }), undefined)
  assert.equal(placeItems(p, ['x', 'z'], 'z', { track: 'o1' }), undefined, 'x would end up in the main track')
  assert.equal(placeItems(patchTrack(p, 'o2', { locked: true }), ['x'], 'x', { track: 'o2' }), undefined)
})

test('with the magnet on, shots go in at the nearest cut and the others move as far as the first shot did', () => {
  const p = example()
  assert.deepEqual(nearestCut(p.segments, 4), { index: 2, time: 5 })
  assert.deepEqual(drag(p, ['m1'], 4, undefined, 4.5), { m1: 'main 3 5', m2: 'main 0 3' })
  assert.deepEqual(drag(p, ['m1', 'low'], 4, undefined, 4.5), { m1: 'main 3 5', m2: 'main 0 3', low: 't1 3 5' })
  assert.deepEqual(drag(p, ['m3', 'm1'], 0, undefined, 5), { m2: 'main 0 3', m1: 'main 3 5' })
  assert.deepEqual(drag(p, ['m1'], 1, undefined, 1.2), {}, 'a cut next to the shot changes nothing')
  const locked = { ...p, segments: p.segments.map((s) => (s.id === 'm2' ? { ...s, locked: true } : s)) }
  assert.throws(() => drag(locked, ['m1'], 4, undefined, 4.5), /Unlock later shots/)
})

test('a shot dragged out becomes an overlay without a transition, and one dragged in loses its track', () => {
  const p = example()
  const out = settle(p, moveItems(p, ['m1'], { dt: 6, cut: 0, placement: placeItems(p, ['m1'], 'm1', { track: 'o1' }) }))
  assert.deepEqual(out.overlays!.at(-1), { ...shot('m1', 6, 8), visual: { rotation: 5 }, track: 'o1' })
  assert.deepEqual(moved(p, out), { m1: 'o1 6 8', m2: 'main 0 3', m3: 'main 3 7' })
  const back = moveItems(p, ['x'], { dt: 0, cut: 5.2, placement: placeItems(p, ['x'], 'x', { track: 'main' }) })
  assert.deepEqual(back.segments[2], shot('x', 5, 7))
  assert.deepEqual(moved(p, back), { x: 'main 5 7', m3: 'main 7 11' })
})

test('with the magnet off, shots stay where they are dropped or go above when there is no room', () => {
  const p = example(false)
  assert.deepEqual(drag(p, ['m3'], 2), { m3: 'main 7 11' })
  assert.deepEqual(drag(p, ['m3'], -2), { m3: 'new1 3 7' })
  assert.deepEqual(drag(p, ['m1'], 6, { track: 'o1' }), { m1: 'o1 6 8' })
  assert.deepEqual(drag(p, ['x'], 9, { track: 'main' }), { x: 'main 9 11' })
  assert.deepEqual(drag(p, ['x'], 1, { track: 'main' }), { x: 'new1 1 3' })
})

test('the keyboard moves a selection to the next track and into the main track', () => {
  const p = example(), off = example(false)
  const step = (p: Project, ids: string[], up: 1 | -1) => moved(p, stepItems(p, ids, up))
  assert.deepEqual(step(p, ['z'], 1), { z: 'new2 1 5' }, 'the empty track below it goes')
  assert.deepEqual(step(p, ['x'], 1), { x: 'new3 0 2' })
  assert.deepEqual(step(p, ['x', 'z'], 1), { x: 'o2 0 2', z: 'new3 1 5' })
  assert.deepEqual(step(p, ['z'], -1), { z: 'new1 1 5' })
  assert.deepEqual(step(p, ['y'], -1), { y: 'main 5 7', m3: 'main 7 11' })
  assert.throws(() => step(off, ['y'], -1), /There is no room on the main track\./)
  assert.deepEqual(step({ ...off, segments: off.segments.slice(0, 1) }, ['y'], -1), { y: 'main 4 6' })
})

test('the keyboard steps that leave the main track or the outer rows', () => {
  const p = example(false)
  const step = (p: Project, ids: string[], up: 1 | -1) => moved(p, stepItems(p, ids, up))
  assert.deepEqual(step(p, ['m1'], 1), { m1: 'new1 0 2' })
  assert.deepEqual(step(p, ['m3'], -1), {})
  assert.deepEqual(step({ ...p, overlays: [shot('x', 0, 2, { track: 'o1' })] }, ['m2'], 1), { m2: 'o1 2 5' })
  assert.deepEqual(step(p, ['low'], 1), { low: 't2 0 2' })
  assert.deepEqual(step(p, ['high'], 1), { high: 'new4 5 8' })
  assert.deepEqual(step(p, ['low'], -1), { low: 'new3 0 2' })
  assert.deepEqual(step(p, ['s1'], -1), { s1: 'a2 1 4' })
  assert.deepEqual(step(p, ['low', 's1'], 1), {}, 'two kinds do not move')
})

test('a nudge stops at the neighbours and at zero', () => {
  const p = example(false)
  assert.deepEqual(moved(p, nudgeItems(p, ['y', 'low'], 0.5)), { y: 'o1 4.5 6.5', low: 't1 0.5 2.5' })
  assert.deepEqual(moved(p, nudgeItems(p, ['y'], -5)), { y: 'o1 2 4' })
  assert.equal(nudgeItems(p, ['y', 'low'], -5), p)
  assert.equal(nudgeItems(p, ['m1'], 1), p)
  assert.deepEqual(moved(p, nudgeItems(p, ['m1', 'm2', 'm3'], 1)), { m1: 'main 1 3', m2: 'main 3 6', m3: 'main 6 10' })
  assert.throws(() => nudgeItems(example(), ['m1'], 1), /Turn off the main track magnet to move shots freely\./)
})

test('an edge stops at its neighbour, at the shortest length and at the ends of a sound', () => {
  const p = example(false), get = (p: Project, id: string) => allItems(p).find((item) => item.id === id)!
  const trim = (id: string, edge: 'start' | 'end', time: number, q = p) => moved(q, trimEdge(q, get(q, id), edge, time))
  assert.deepEqual(trim('x', 'end', 5), { x: 'o1 0 4' })
  assert.deepEqual(trim('y', 'start', 1), { y: 'o1 2 6' })
  assert.deepEqual(trim('y', 'start', 8), { y: 'o1 5.94 6' })
  const q = { ...p, audio: [sound('s1', 3, 5, 'a1', { offset: 1, speed: 2, sourceDuration: 7 }), sound('loop', 3, 5, 'a2', { offset: 1, loopDuration: 4, sourceDuration: 4 })] }
  assert.deepEqual(trim('s1', 'start', 0, q), { s1: 'a1 2.5 5' })
  assert.deepEqual(trim('s1', 'end', 20, q), { s1: 'a1 3 6' })
  assert.equal((get(trimEdge(q, get(q, 's1'), 'start', 4), 's1') as AudioItem).offset, 3)
  assert.equal((get(trimEdge(q, get(q, 'loop'), 'start', 0), 'loop') as AudioItem).offset, 2)
})

test('a free edge of a shot trims it, and with the magnet on later shots move along', () => {
  const on = example(), off = example(false), get = (p: Project, id: string) => p.segments.find((item) => item.id === id)!
  assert.deepEqual(moved(on, trimEdge(on, get(on, 'm1'), 'start', 0.5)), { m1: 'main 0 1.5', m2: 'main 1.5 4.5', m3: 'main 4.5 8.5' })
  assert.equal(get(trimEdge(on, get(on, 'm1'), 'start', 0.5), 'm1').offset, 0.5)
  assert.deepEqual(moved(off, trimEdge(off, get(off, 'm1'), 'start', 0.5)), { m1: 'main 0.5 2' })
  assert.deepEqual(moved(off, trimEdge(off, get(off, 'm3'), 'end', 12)), { m3: 'main 5 12' })
  assert.equal(get(trimEdge(on, get(on, 'm1'), 'start', -1), 'm1').offset, 3, 'video repeats before its start')
  const keyed = { ...off, segments: off.segments.map((s) => (s.id === 'm3' ? { ...s, visualKeyframes: [{ time: 0, x: 0 }, { time: 4, x: 1 }] } : s)) }
  assert.deepEqual(get(trimEdge(keyed, get(keyed, 'm3'), 'start', 6), 'm3').visualKeyframes, [{ time: 0, x: 0.25 }, { time: 3, x: 1 }])
  assert.deepEqual(moved(on, moveCut(on, 0, 3)), { m1: 'main 0 3', m2: 'main 3 5' })
  assert.equal(get(moveCut(on, 0, 3), 'm2').offset, 1)
})

test('two shots swap inside the time they cover together', () => {
  const p = { ...example(false), segments: [shot('m1', 1, 2), shot('m2', 4, 7), shot('m3', 8, 9)] }
  assert.deepEqual(moved(p, swapShots(p, 0)), { m2: 'main 1 4', m1: 'main 6 7' })
  assert.deepEqual(moved(example(), swapShots(example(), 0)), { m2: 'main 0 3', m1: 'main 3 5' })
})

test('snapping brings the nearer edge to the nearest point in range', () => {
  const p = { ...example(), markers: [3.3], beats: [{ time: 7.7, strength: 1 }] }
  const points = snapPoints(p, ['y'], 1.5)
  for (const time of [0, 1.5, 3.3, 7.7, 9]) assert.ok(points.includes(time))
  assert.ok(!points.includes(6))
  assert.deepEqual(snapTo([1, 5], [0.8, 4.9], 0.3), { shift: 5 - 4.9, at: 5 })
  assert.equal(snapTo([1], [2], 0.3), undefined)
})

const find = (p: Project, id: string) => allItems(p).find((item) => item.id === id)!

test('a cut keeps track, group, look and text, and has no fade', () => {
  const mix = { volume: 0.5, fadeIn: 0.3, fadeOut: 0.4 }
  const p = {
    ...example(), segments: [shot('m', 0, 4, { speed: 2, offset: 1, mix, transition: 'flash', group: 'g', visual: { rotation: 3 } })],
    texts: [{ ...title('t', 1, 4, 't1'), color: '#ff0000', group: 'g' }], audio: [sound('s', 0, 4, 'a1', { offset: 0.5, speed: 1.5, mix, group: 'g' })],
  }
  const { project, rights } = splitItems(p, ['m', 't', 's'], 2)
  const right = (id: string) => find(project, rights.get(id)!)
  assert.deepEqual(find(project, 'm'), { ...p.segments[0], end: 2, visualKeyframes: undefined, mix: { ...mix, fadeOut: 0 } })
  assert.deepEqual(right('m'), { ...p.segments[0], id: rights.get('m'), start: 2, offset: 1, visualKeyframes: undefined, mix: { ...mix, fadeIn: 0 }, transition: 'cut' })
  assert.deepEqual(find(project, 't'), { ...p.texts[0], end: 2 })
  assert.deepEqual(right('t'), { ...p.texts[0], id: rights.get('t'), start: 2 })
  assert.deepEqual(right('s'), { ...p.audio[0], id: rights.get('s'), start: 2, offset: 3.5, mix: { ...mix, fadeIn: 0 } })
  assert.equal((find(project, 's') as AudioItem).mix!.fadeOut, 0)
  assert.equal(splitItem(example(), shot('m1', 0, 2), 1).right.mix, undefined)
})

test('cuts leave out items too close to an edge and locked ones', () => {
  const p = example(), locked = patchTrack(p, 'o2', { locked: true })
  assert.deepEqual(underPlayhead(p, 1.5), ['m1', 'x', 'z', 'low', 's1'])
  assert.deepEqual(underPlayhead(locked, 1.95), ['s1'])
  assert.deepEqual([...splitItems(p, ['m1', 's1'], 1.95).rights.keys()], ['s1'])
  assert.throws(() => splitItems(p, ['m1'], 1.95), /Place the playhead inside the shot\./)
  assert.throws(() => splitItems(p, [], 1), /Nothing to split at the playhead\./)
  assert.throws(() => splitItems(p, ['low'], 7), /Nothing to split at the playhead\./)
  assert.ok(splitItems(p, ['m1'], 1.94))
})

test('a trim to the playhead leaves a gap, and a ripple trim closes it on the track', () => {
  const p = { ...example(false), texts: [title('a', 1, 3, 't1'), title('b', 4, 6, 't1'), title('c', 0, 9, 't2')] }
  const trim = (id: string, edge: 'start' | 'end', time: number, ripple: boolean, q: Project = p) => moved(q, trimTo(q, find(q, id), edge, time, ripple))
  assert.deepEqual(trim('a', 'start', 2, false), { a: 't1 2 3' })
  assert.deepEqual(trim('a', 'start', 2, true), { a: 't1 1 2', b: 't1 3 5' })
  assert.deepEqual(trim('a', 'end', 2, true), { a: 't1 1 2', b: 't1 3 5' })
  assert.deepEqual(trim('m2', 'start', 3, false), { m2: 'main 3 5' })
  assert.deepEqual(trim('m2', 'start', 3, true), { m2: 'main 2 4', m3: 'main 4 8' })
  assert.deepEqual(trim('m2', 'end', 3, true), { m2: 'main 2 3', m3: 'main 3 7' })
  assert.deepEqual(trim('m2', 'end', 3, false, example()), { m2: 'main 2 3', m3: 'main 3 7' }, 'the magnet closes the gap')
  assert.throws(() => trim('a', 'start', 5, true), /Move the playhead inside the selected item\./)
  const next = trimTo(p, find(p, 's1'), 'start', 2, true)
  assert.equal((find(next, 's1') as AudioItem).offset, 1)
  assert.throws(() => protect({ ...p, texts: p.texts.map((t) => ({ ...t, locked: t.id === 'b' })) }, trimTo(p, find(p, 'a'), 'start', 2, true)), /Unlock this item first\./)
})
