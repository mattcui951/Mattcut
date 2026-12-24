import assert from 'node:assert/strict'
import { test } from 'node:test'
import { freeze, freezeName, sourceTime, videoUnder } from '../src/freeze'
import type { Segment } from '../src/model'
import { blank, type Media, type Project } from '../src/project'
import { protect } from '../src/tracks'

const media = (id: string, kind: 'video' | 'image', duration = 4) => ({ id, name: id + '.mp4', kind, duration, width: 640, height: 360, url: '', thumb: '' }) as Media
const shot = (id: string, start: number, end: number, more: Partial<Segment> = {}): Segment => ({ id, clipId: 'v', start, end, offset: 0, locked: false, ...more })
const still = media('still', 'image')
const make = (more: Partial<Project> = {}): Project => ({
  ...blank(), clips: [media('v', 'video'), media('i', 'image')], duration: 9,
  tracks: [...blank().tracks, { id: 'o', kind: 'overlay' }, { id: 't', kind: 'title' }],
  segments: [shot('a', 0, 4), shot('b', 4, 8)], ...more,
})
const times = (list: { id: string; start: number; end: number }[] = []) => list.map(({ start, end }) => [start, end].map((n) => Math.round(n * 1000) / 1000).join('-')).join(' ')

test('the still goes into a cut at the playhead and what comes later moves by 3 seconds, with the magnet on and off', () => {
  for (const magnet of [true, false]) {
    const p = make({
      magnet, segments: [shot('a', 0, 4), shot('b', magnet ? 4 : 5, 8)],
      overlays: [shot('early', 0.5, 1.5, { track: 'o' }), shot('late', 2, 3, { track: 'o' })],
      texts: [{ id: 'title', kind: 'title', text: 'x', track: 't', start: 6, end: 7 }],
    })
    const { project, id } = freeze(p, p.segments[0], 1.5, still)
    assert.equal(times(project.segments), `0-1.5 1.5-4.5 4.5-7 ${magnet ? 7 : 8}-11`)
    assert.equal(project.segments[1].id, id)
    assert.equal(project.segments[2].offset, 1.5)
    // Linked items stay with their picture, on both sides of the cut.
    assert.equal(times(project.overlays), '0.5-1.5 5-6')
    assert.equal(times(project.texts), '9-10')
    assert.equal(project.duration, 11)
    assert.equal(project.clips.at(-1), still)
    const free = freeze({ ...p, follow: { text: false, audio: false, overlay: false } }, p.segments[0], 1.5, still).project
    assert.equal(times(free.overlays), '0.5-1.5 2-3')
  }
})

test('the still has the look of that moment, without keyframes, speed, sound and transition', () => {
  const a = shot('a', 0, 4, {
    speed: 2, group: 'g', transition: 'dissolve', mix: { volume: 0.5 }, visual: { cropLeft: 0.1, blendMode: 'screen', filter: 'noir' as never, fit: 'fit' },
    visualKeyframes: [{ time: 0, opacity: 1, x: 0 }, { time: 4, opacity: 0, x: 0.4 }],
  } as Partial<Segment>)
  const p = make({ segments: [a] })
  const [, picture, right] = freeze(p, a, 1, still).project.segments
  const { visual, id: _, ...rest } = picture
  assert.deepEqual(rest, { clipId: 'still', start: 1, end: 4, offset: 0, locked: false, transition: 'cut', group: 'g' })
  assert.deepEqual([visual!.opacity, visual!.x, visual!.cropLeft, visual!.blendMode, visual!.fit], [0.75, 0.1, 0.1, 'screen', 'fit'])
  assert.deepEqual([right.offset, right.speed], [2, 2])
})

test('close to an edge the still goes before or after the shot', () => {
  const p = make()
  assert.equal(times(freeze(p, p.segments[1], 4.05, still).project.segments), '0-4 4-7 7-11')
  assert.equal(times(freeze(p, p.segments[0], 3.95, still).project.segments), '0-4 4-7 7-11')
  assert.equal(times(freeze(p, p.segments[1], 8, still).project.segments), '0-4 4-8 8-11')
})

test('an overlay makes room on its own track only', () => {
  const p = make({ overlays: [shot('x', 1, 3, { track: 'o' }), shot('y', 5, 6, { track: 'o' })] })
  const { project } = freeze(p, p.overlays![0], 2, still)
  assert.deepEqual(project.segments, p.segments)
  assert.equal(times([...project.overlays!].sort((a, b) => a.start - b.start)), '1-2 2-5 5-6 8-9')
  assert.ok(project.overlays!.every(({ track }) => track === 'o'))
})

test('locked shots and tracks refuse', () => {
  const p = make()
  const locked = (segments: Segment[]) => ({ ...p, segments })
  assert.throws(() => freeze(locked([{ ...p.segments[0], locked: true }, p.segments[1]]), { ...p.segments[0], locked: true }, 1, still), /Unlock/)
  const later = locked([p.segments[0], { ...p.segments[1], locked: true }])
  assert.throws(() => protect(later, freeze(later, later.segments[0], 1, still).project), /Unlock this item first/)
  const track = { ...p, tracks: p.tracks.map((one) => ({ ...one, locked: one.id === 'main' })) }
  assert.throws(() => freeze(track, p.segments[0], 1, still), /Unlock/)
  const over = make({ overlays: [shot('x', 1, 3, { track: 'o' })], tracks: p.tracks.map((one) => ({ ...one, locked: one.id === 'o' })) })
  assert.throws(() => freeze(over, over.overlays![0], 3 - 0.01, still), /Unlock/)
})

test('it works on the selected video, else on the main shot, at the right source time', () => {
  const p = make({ segments: [shot('a', 0, 4), shot('i', 4, 6, { clipId: 'i' })], overlays: [shot('x', 1, 3, { track: 'o', offset: 3, speed: 2 }), shot('y', 0, 3, { track: 'o', clipId: 'i' })] })
  const [x, y] = p.overlays!
  assert.equal(videoUnder(p, x, 2), x)
  assert.equal(videoUnder(p, x, 3.5), p.segments[0])
  assert.equal(videoUnder(p, y, 2), p.segments[0])
  assert.equal(videoUnder(p, undefined, 5), undefined)
  assert.equal(videoUnder({ ...p, segments: [shot('a', 1, 3)] }, undefined, 0.5), undefined)
  assert.equal(videoUnder({ ...p, segments: [shot('a', 1, 3)] }, undefined, 3)?.id, 'a')
  // The second pass of a loop.
  assert.equal(sourceTime(p.clips[0], x, 2), 1)
  assert.equal(freezeName('my.clip.mp4', 62.5, 30), 'my.clip frame 1-02-15.png')
})
