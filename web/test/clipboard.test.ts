import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { AudioItem } from '../src/audio'
import { copyItems, duplicateItems, pasteAttributes, pasteItems, sharedGroups, type AttributeGroup } from '../src/clipboard'
import type { Clip, Segment, Track } from '../src/model'
import { blank, type Project } from '../src/project'
import { allItems, updateItems } from '../src/selection'
import type { TextCue } from '../src/titles'
import { patchTrack, settle } from '../src/tracks'

const clip = (id: string, kind: Clip['kind'], duration: number) => ({ id, kind, duration, name: id }) as Clip
const shot = (id: string, start: number, end: number, more: Partial<Segment> = {}): Segment =>
  ({ id, clipId: 'video', start, end, offset: 0, locked: false, ...more })
const title = (id: string, start: number, end: number, track: string, more: Partial<TextCue> = {}): TextCue =>
  ({ id, kind: 'title', start, end, text: id, track, ...more })
const sound = (id: string, start: number, end: number, track: string, more: Partial<AudioItem> = {}): AudioItem =>
  ({ id, name: id, file: new File([], id), start, end, offset: 0, track, ...more })
const track = (id: string, kind: Track['kind']): Track => ({ id, kind })
function example(more: Partial<Project> = {}): Project {
  return {
    ...blank(), duration: 9, clips: [clip('video', 'video', 4), clip('photo', 'image', 3)],
    tracks: [track('main', 'main'), track('o1', 'overlay'), track('o2', 'overlay'), track('t1', 'title'), track('t2', 'title'), track('a1', 'audio')],
    segments: [shot('m1', 0, 2), shot('m2', 2, 5), shot('m3', 5, 9)],
    overlays: [shot('x', 0, 2, { track: 'o1' }), shot('y', 1, 4, { track: 'o2' })],
    texts: [title('low', 0, 2, 't1'), title('high', 1, 3, 't2')], audio: [sound('s', 1, 4, 'a1')], ...more,
  }
}
/** The pasted items as "name track start-end". New tracks have a number by their place. */
function look(p: Project, { project, ids }: { project: Project; ids: string[] }, names: string[]) {
  const next = settle(p, project)
  return ids.map((id, i) => {
    const item = allItems(next).find((item) => item.id === id)!
    const index = next.tracks.findIndex(({ id }) => id === (item.track ?? 'main')), { id: own } = next.tracks[index]
    return `${names[i]} ${next.tracks[index].id === own && p.tracks.some((t) => t.id === own) ? own : 'new' + index} ${+item.start.toFixed(3)}-${+item.end.toFixed(3)}`
  })
}
const paste = (p: Project, names: string[], place: Parameters<typeof pasteItems>[2], to = p) => look(to, pasteItems(to, copyItems(p, names), place), names)

test('items keep their distance and their order of tracks', () => {
  const p = example()
  assert.deepEqual(paste(p, ['low', 'high', 's'], { time: 5 }), ['low t1 5-7', 'high t2 6-8', 's a1 6-9'])
  assert.deepEqual(paste(p, ['y', 'x'], { time: 1 }), ['y new4 2-5', 'x new2 1-3'], 'no room anywhere')
  assert.deepEqual(paste(p, ['x'], { time: 4 }), ['x o1 4-6'])
  assert.deepEqual(paste(p, ['x'], { time: 1 }, { ...p, overlays: p.overlays!.slice(0, 1) }), ['x o2 1-3'])
  assert.deepEqual(paste(p, ['x'], { time: 5 }, patchTrack(p, 'o1', { locked: true })), ['x o2 5-7'])
  // Another timeline does not have these tracks.
  const other = example({ tracks: [track('main', 'main'), track('n', 'title')], overlays: [], texts: [title('there', 2, 2.5, 'n')], audio: [] })
  assert.deepEqual(paste(p, ['low', 'high', 'x', 's'], { time: 0.2 }, other), ['low new3 0.2-2.2', 'high new4 1.2-3.2', 'x new1 0.2-2.2', 's new5 1.2-4.2'])
})

test('with the magnet on, shots go in after a shot and the rest keeps its distance to the first', () => {
  const p = example()
  assert.deepEqual(paste(p, ['m3', 'm1', 's'], { after: p.segments[1], time: 0 }), ['m3 main 7-11', 'm1 main 5-7', 's a1 6-9'])
  assert.deepEqual(paste(p, ['m1'], { time: 0 }), ['m1 main 9-11'])
  assert.throws(() => paste(p, ['m1'], { time: 0 }, patchTrack(p, 'main', { locked: true })), /Unlock the shot or video track first\./)
  assert.throws(() => paste(p, ['m1'], { time: 0 }, { ...p, clips: [] }), /The copied source is no longer in this project\./)
})

test('with the magnet off, shots go to the playhead, or to an overlay track when there is no room', () => {
  const p = example({ magnet: false })
  assert.deepEqual(paste(p, ['m1', 'm2', 's'], { time: 9 }), ['m1 main 9-11', 'm2 main 11-14', 's a1 10-13'])
  assert.deepEqual(paste(p, ['m1'], { time: 6 }), ['m1 o1 6-8'])
  assert.deepEqual(paste(p, ['m1'], { time: 1 }), ['m1 new1 1-3'])
  const styled = updateItems(p, ['m1'], (item) => ({ ...item, transition: 'wipe-left', transitionDuration: 1, visual: { x: 1 } }) as Segment)
  const { project, ids } = pasteItems(styled, copyItems(styled, ['m1']), { time: 6 })
  const copy = project.overlays!.find(({ id }) => id === ids[0])!
  assert.deepEqual([copy.transition, copy.transitionDuration, copy.visual], [undefined, undefined, { x: 1 }])
})

test('copies are unlocked and get their own ids and groups', () => {
  const p = updateItems(example(), ['x', 'low', 's'], (item) => ({ ...item, group: item.id === 's' ? 'h' : 'g', locked: true }))
  const { project, ids } = pasteItems(p, copyItems(p, ['x', 'low', 's']), { time: 5 })
  const copies = ids.map((id) => allItems(project).find((item) => item.id === id)!)
  assert.ok(copies.every((item) => !item.locked && item.group && !['g', 'h'].includes(item.group)))
  assert.equal(copies[0].group, copies[1].group)
  assert.notEqual(copies[0].group, copies[2].group)
  assert.equal(new Set(allItems(project).map(({ id }) => id)).size, allItems(p).length + 3)
})

test('a duplicate goes after the original shot, or to the playhead', () => {
  const p = example()
  assert.deepEqual(look(p, duplicateItems(p, ['m1', 'low'], 6), ['m1', 'low']), ['m1 main 2-4', 'low t1 6-8'])
  const q = example({ magnet: false, segments: [shot('m1', 0, 2), shot('m2', 5, 6)] })
  assert.deepEqual(look(q, duplicateItems(q, ['m1'], 0), ['m1']), ['m1 main 2-4'])
})

const all: AttributeGroup[] = ['place', 'opacity', 'colour', 'keyframes', 'sound', 'speed', 'style']
const get = (p: Project, id: string) => allItems(p).find((item) => item.id === id) as Segment & TextCue & AudioItem

test('the dialog offers what the copied item has and a selected one can take', () => {
  const p = example({
    segments: [shot('m1', 0, 2, { visualKeyframes: [{ time: 0, x: 1 }] }), shot('m2', 2, 5), shot('m3', 5, 9, { clipId: 'photo' })],
  })
  const groups = (from: string, ...to: string[]) => sharedGroups(p, get(p, from), to).join(' ')
  assert.equal(groups('m1', 'x'), 'place opacity colour keyframes sound speed')
  assert.equal(groups('m2', 'x'), 'place opacity colour sound speed')
  assert.equal(groups('m1', 'm3'), 'place opacity colour keyframes')
  assert.equal(groups('m1', 's'), 'sound speed')
  assert.equal(groups('m3', 's'), '')
  assert.equal(groups('low', 'high', 's'), 'style')
  assert.equal(groups('s', 'low', 'm1'), 'sound speed')
})

test('pasted attributes replace the chosen groups, and what is unset returns to its default', () => {
  const from = shot('from', 0, 4, {
    track: 'o1', visual: { x: 0.2, opacity: 0.5, blendMode: 'screen', hue: 20 }, mix: { volume: 0.5, fadeIn: 1 }, speed: 2,
    visualKeyframes: [{ time: 0, x: 0 }, { time: 4, x: 1 }],
  })
  const p = example({ overlays: [from, shot('y', 1, 4, { track: 'o2', visual: { y: 0.3, scale: 2, opacity: 0.1, saturation: 0 }, mix: { mute: true } })] })
  const place = get(pasteAttributes(p, ['y'], from, ['place']), 'y')
  assert.deepEqual(place.visual, { x: 0.2, opacity: 0.1, saturation: 0 })
  const everything = pasteAttributes(p, ['y', 'm1', 'low', 's'], from, all)
  assert.deepEqual(get(everything, 'y').visual, { x: 0.2, opacity: 0.5, blendMode: 'screen', hue: 20 })
  assert.deepEqual(get(everything, 'y').mix, { volume: 0.5, fadeIn: 1 })
  assert.deepEqual([get(everything, 'y').speed, get(everything, 'y').start, get(everything, 'y').end], [2, 1, 2.5])
  assert.deepEqual(get(everything, 'y').visualKeyframes, [{ time: 0, x: 0 }, { time: 1.5, x: 0.375 }])
  assert.deepEqual(get(everything, 'm1').visual, { x: 0.2, opacity: 0.5, hue: 20 }, 'the main track does not blend')
  assert.deepEqual(everything.segments.map(({ start, end }) => [start, end]), [[0, 1], [1, 4], [4, 8]])
  assert.deepEqual([get(everything, 's').speed, get(everything, 's').end, get(everything, 's').mix], [2, 2.5, { volume: 0.5, fadeIn: 1 }])
  assert.equal(get(everything, 'low'), get(p, 'low'))
})

test('a text style leaves text, time, speaker and translation alone', () => {
  const translation = { text: 'Hallo', language: 'de', source: 'cue', view: 'both' as const }
  const from = title('from', 0, 9, 't1', { color: '#ff0000', size: 12, speaker: 'A', position: 'top' })
  const p = example({ texts: [from, { ...title('cue', 1, 2, 't2', { font: 'Mono', speaker: 'B', translation }), kind: 'caption' }] })
  assert.deepEqual(get(pasteAttributes(p, ['cue'], from, all), 'cue'), {
    id: 'cue', kind: 'caption', start: 1, end: 2, text: 'cue', track: 't2', speaker: 'B', translation, color: '#ff0000', size: 12, position: 'top',
  })
})
