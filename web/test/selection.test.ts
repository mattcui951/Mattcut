import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { AudioItem } from '../src/audio'
import type { Segment, Track } from '../src/model'
import { blank, type Project } from '../src/project'
import {
  allItems, groupItems, removeItems, selectAll, selectBox, selectRange, toggleItems, toggleSelected, ungroupItems, updateItems, wholeGroups,
} from '../src/selection'
import type { TextCue } from '../src/titles'
import { patchTrack, protect, settle } from '../src/tracks'

const shot = (id: string, start: number, end: number, track?: string): Segment =>
  ({ id, clipId: 'c', start, end, offset: 0, locked: false, ...(track && { track }) })
const title = (id: string, start: number, end: number, track: string): TextCue => ({ id, kind: 'title', start, end, text: id, track })
const sound = (id: string, start: number, end: number, track: string): AudioItem =>
  ({ id, name: id, file: new File([], id), start, end, offset: 0, track })
const track = (id: string, kind: Track['kind']): Track => ({ id, kind })
function example(): Project {
  return {
    ...blank(), duration: 9,
    tracks: [track('main', 'main'), track('o1', 'overlay'), track('o2', 'overlay'), track('t', 'title'), track('a', 'audio')],
    segments: [shot('m1', 0, 3), shot('m2', 3, 6), shot('m3', 6, 9)],
    overlays: [shot('x', 0, 2, 'o1'), shot('y', 4, 6, 'o1'), shot('z', 1, 5, 'o2')],
    texts: [title('t1', 0, 2, 't'), title('t2', 5, 8, 't')],
    audio: [sound('s1', 0, 4, 'a'), sound('s2', 4, 9, 'a')],
  }
}
const set = (p: Project, ids: string[], patch: object) => updateItems(p, ids, (item) => ({ ...item, ...patch }))
const sorted = (ids: string[]) => [...ids].sort().join(' ')

test('one member selects its whole group, and the primary item stays last', () => {
  const p = set(example(), ['m2', 'x', 's1'], { group: 'g' })
  assert.deepEqual(wholeGroups(p, ['t1', 'x']), ['m2', 's1', 't1', 'x'])
  assert.deepEqual(wholeGroups(p, ['t1']), ['t1'])
  assert.deepEqual(toggleSelected(p, ['t1'], 'x'), ['t1', 'm2', 's1', 'x'])
  assert.deepEqual(toggleSelected(p, ['m2', 's1', 'x', 't1'], 's1'), ['t1'])
})

test('a range is the rectangle of rows and time between two items', () => {
  const p = example()
  // From the title row over both overlay rows, from 0 to 6 seconds.
  assert.equal(sorted(selectRange(p, 't1', 'y')), 't1 t2 x y z')
  assert.equal(selectRange(p, 't1', 'y').at(-1), 't1')
  assert.equal(sorted(selectRange(p, 'y', 's2')), 'm2 m3 s2 y')
  assert.equal(sorted(selectRange(p, 'm1', 'm2')), 'm1 m2')
  assert.deepEqual(selectRange(p, undefined, 'x'), ['x'])
  assert.equal(sorted(selectRange(set(p, ['x', 'm3'], { group: 'g' }), 't1', 'x')), 'm3 t1 x z')
  assert.equal(sorted(selectBox(p, ['o1', 'o2'], 2, 4)), 'z')
})

test('selecting all leaves out locked items and incomplete groups', () => {
  let p = example()
  assert.equal(selectAll(p).length, allItems(p).length)
  assert.equal(sorted(selectAll(p, 'before', 5)), 'm1 s1 t1 x z')
  assert.equal(sorted(selectAll(p, 'after', 4)), 'm3 s2 t2 y')
  p = patchTrack(set(set(p, ['m1'], { locked: true }), ['m1', 'x'], { group: 'g' }), 'a', { locked: true })
  assert.equal(sorted(selectAll(p)), 'm2 m3 t1 t2 y z')
  assert.equal(sorted(selectAll(set(example(), ['x', 'y'], { group: 'g' }), 'before', 5)), 'm1 s1 t1 z')
})

test('grouping merges groups, and flags apply to all when the selection is mixed', () => {
  let p = groupItems(example(), ['x', 'y'])
  p = groupItems(p, ['x', 'y', 'm1'])
  const groups = allItems(p).filter(({ group }) => group)
  assert.equal(groups.length, 3)
  assert.equal(new Set(groups.map(({ group }) => group)).size, 1)
  assert.equal(allItems(ungroupItems(p, ['x', 'y', 'm1'])).filter(({ group }) => group).length, 0)
  const flags = (q: Project) => allItems(q).filter((item) => item.disabled).map(({ id }) => id).join(' ')
  p = toggleItems(example(), ['x'], 'disabled')
  p = toggleItems(p, ['x', 't1', 's1'], 'disabled')
  assert.equal(flags(p), 'x t1 s1')
  assert.equal(flags(toggleItems(p, ['x', 't1', 's1'], 'disabled')), '')
})

test('removing closes the gap on the main track only with the magnet on', () => {
  const p = example()
  const times = (q: Project) => q.segments.map(({ id, start }) => id + start).join(' ')
  const next = removeItems(p, ['m1', 'x', 't2', 's1'])
  assert.equal(times(next), 'm20 m33')
  assert.equal(sorted(allItems(next).map(({ id }) => id)), 'm2 m3 s2 t1 y z')
  assert.equal(next.overlays!.find(({ id }) => id === 'y')!.start, 4)
  assert.equal(times(removeItems({ ...p, magnet: false }, ['m1'])), 'm23 m36')
  const locked = set(p, ['t1'], { locked: true })
  assert.throws(() => protect(locked, settle(locked, removeItems(locked, ['x', 't1']))), { message: 'Unlock this item first.' })
  assert.throws(() => removeItems(set(p, ['m1'], { locked: true }), ['m1']), { message: 'Unlock the shot or video track first.' })
  assert.equal(removeItems(p, ['t1', 't2', 'm3', 's2', 'y']).duration, 6)
})
