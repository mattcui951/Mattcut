import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { AudioItem } from '../src/audio'
import { timed } from '../src/editing'
import type { Segment, Track } from '../src/model'
import { blank, type Media, type Project, type TimelineData } from '../src/project'
import { Composition } from '../src/render-composition'
import { timelineData } from '../src/sequences'
import type { TextCue } from '../src/titles'
import { heard, mainTrack, patchTrack, protect, settle, shown, upgradeTimeline } from '../src/tracks'

const photo: Media = { id: 'photo', name: 'photo', kind: 'image', duration: 5, url: '', thumb: '', width: 1, height: 1 }
const shot = (id: string, start: number, end: number): Segment =>
  ({ id, clipId: 'photo', start, end, offset: 0, locked: false })
const cue = (id: string, kind: TextCue['kind'], start: number, end: number): TextCue => ({ id, kind, start, end, text: id })
const sound = (id: string, start: number, end: number): AudioItem =>
  ({ id, name: id, file: new File([], id), start, end, offset: 0 })
const old = (patch: Partial<TimelineData>) => {
  const { tracks, magnet, follow, ...timeline } = timelineData(blank())
  return { ...timeline, ...patch }
}
/** The items of each track, from the bottom up. */
const rows = (items: { id: string; track?: string }[] | undefined, { tracks }: TimelineData, kind: string) =>
  tracks.filter((track) => track.kind === kind).map(({ id }) => items!.filter((item) => item.track === id).map((item) => item.id).join(''))

test('the upgrade puts each overlay on the lowest track above everything it covers', () => {
  const next = upgradeTimeline(old({
    overlays: [shot('a', 0, 4), shot('b', 5, 9), shot('c', 3, 6), shot('d', 6, 9), shot('e', 1, 2), shot('f', 10, 11)],
  }))
  // d covers b on the first track only. e covers a only. f covers nothing.
  assert.deepEqual(rows(next.overlays, next, 'overlay'), ['abf', 'cde'])
  assert.deepEqual(next.overlays!.map(({ id }) => id).join(''), 'abcdef')
})

test('titles and captions are upgraded in one pass, each kind on its own tracks', () => {
  const next = upgradeTimeline(old({
    texts: [cue('a', 'title', 0, 4), cue('b', 'caption', 1, 3), cue('c', 'title', 2, 5), cue('d', 'caption', 3, 6), cue('e', 'title', 7, 8)],
  }))
  assert.deepEqual(next.tracks.map(({ kind }) => kind), ['main', 'title', 'caption', 'title', 'caption'])
  assert.deepEqual(rows(next.texts, next, 'title'), ['ae', 'c'])
  assert.deepEqual(rows(next.texts, next, 'caption'), ['b', 'd'])
})

test('sound goes on the first track with room, and the settings stay neutral', () => {
  const next = upgradeTimeline({ ...old({ audio: [sound('a', 0, 4), sound('b', 1, 2), sound('c', 4, 5), sound('d', 2, 3)] }), trackLocked: true })
  assert.deepEqual(rows(next.audio, next, 'audio'), ['ac', 'bd'])
  assert.deepEqual([next.magnet, next.follow], [true, { text: false, audio: false, overlay: false }])
  assert.deepEqual(next.tracks[0], { id: 'main', kind: 'main', locked: true })
  assert.ok(!('trackLocked' in next))
})

test('at every time the upgraded timeline draws the same items in the same order', () => {
  let seed = 7
  const random = () => ((seed = (seed * 48271) % 2147483647) / 2147483647)
  const span = () => {
    const start = Math.round(random() * 40) / 4
    return [start, start + 0.25 + Math.round(random() * 12) / 4] as const
  }
  for (let round = 0; round < 40; round++) {
    const before = old({
      duration: 14, segments: [shot('main', 0, 14)],
      overlays: Array.from({ length: 12 }, (_, i) => shot('o' + i, ...span())),
      texts: Array.from({ length: 14 }, (_, i) => cue('t' + i, random() < 0.5 ? 'title' : 'caption', ...span())),
    })
    const [a, b] = [before, upgradeTimeline(before)].map((timeline) => new Composition({ ...timeline, clips: [photo] }))
    const drawn = (composition: Composition, time: number) => {
      const { overlays, texts } = composition.frame(time)
      return [overlays.map(({ segment }) => segment.id), texts.filter((item) => item.start <= time && time < item.end).map(({ id }) => id)]
    }
    for (let time = 0; time < 14; time += 0.125) assert.deepEqual(drawn(b, time), drawn(a, time))
  }
})

/** A project with two overlay tracks, a title track, a caption track and two audio tracks. */
function layered(patch: Partial<Project> = {}): Project {
  const track = (id: string, kind: Track['kind']): Track => ({ id, kind })
  const on = <T extends object>(id: string, item: T) => ({ ...item, track: id })
  return timed({
    ...blank(), clips: [photo],
    tracks: [{ id: 'main', kind: 'main' }, track('o1', 'overlay'), track('o2', 'overlay'), track('t', 'title'), track('c', 'caption'), track('a1', 'audio'), track('a2', 'audio')],
    segments: [shot('m1', 0, 4), shot('m2', 4, 8)],
    overlays: [on('o1', shot('x', 0, 2)), on('o1', shot('y', 3, 5)), on('o2', shot('z', 0, 4))],
    texts: [on('t', cue('title', 'title', 0, 3)), on('c', cue('caption', 'caption', 0, 3))],
    audio: [on('a1', sound('s1', 0, 4)), on('a2', sound('s2', 1, 2))],
    ...patch,
  })
}
const change = (p: Project, list: 'overlays' | 'texts' | 'audio', id: string, patch: object): Project =>
  ({ ...p, [list]: p[list]!.map((item) => (item.id === id ? { ...item, ...patch } : item)) })
const place = (p: Project) =>
  Object.fromEntries([...p.overlays!, ...p.texts!, ...p.audio!].map(({ id, track }) => [id, p.tracks.findIndex((t) => t.id === track)]))

test('new items get the lowest free track of their kind, or a new one', () => {
  const p = layered()
  const next = settle(p, {
    ...p,
    overlays: [...p.overlays!, shot('free', 5, 6), shot('second', 2, 3), shot('over', 4, 5), shot('full', 1, 4)],
    texts: [...p.texts!, cue('new', 'title', 1, 2)], audio: [...p.audio!, sound('low', 2, 3), sound('new sound', 1, 3)],
  })
  assert.deepEqual(next.tracks.map(({ kind }) => kind), ['main', 'overlay', 'overlay', 'overlay', 'title', 'caption', 'title', 'audio', 'audio', 'audio'])
  const at = place(next)
  assert.deepEqual([at.free, at.second, at.over, at.full, at.new, at.low, at['new sound']], [1, 1, 2, 3, 6, 8, 9])
})

test('a changed item gives way to the items that stayed', () => {
  const p = layered()
  const up = settle(p, change(p, 'overlays', 'y', { start: 1, end: 3 }))
  assert.deepEqual([place(up).x, place(up).y, place(up).z], [1, 2, 3], 'both overlay tracks are taken, so a new one directly above its own')
  const higher = settle(p, change(p, 'overlays', 'x', { start: 3.5, end: 6, track: 'o1' }))
  assert.equal(place(higher).x, 2, 'a new track directly above its own, below the next one')
  assert.equal(place(higher).z, 3)
  const down = settle(p, change(p, 'audio', 's2', { track: 'a1' }))
  assert.equal(place(down).s2, place(p).s2, 'sound moves down to the next track with room')
  const locked = patchTrack(p, 'a2', { locked: true })
  const around = settle(locked, { ...locked, audio: [...locked.audio!, { ...sound('new', 3, 5), track: 'a1' }] })
  assert.deepEqual([place(around).new, place(around).s2], [6, 7], 'a locked track is passed over')
  const sliding = settle(p, { ...p, overlays: p.overlays!.map((item) => ({ ...item, start: item.start + 2, end: item.end + 2 })) })
  assert.deepEqual(place(sliding), place(p), 'items that move together keep their tracks')
})

test('empty tracks and groups of one disappear, and nothing else is touched', () => {
  const p = layered({ segments: [{ ...shot('m1', 0, 4), group: 'g' }, { ...shot('m2', 4, 8), group: 'h' }] })
  const grouped = change(change(p, 'overlays', 'z', { group: 'g' }), 'audio', 's2', { group: 'h' })
  const next = settle(grouped, { ...grouped, overlays: grouped.overlays!.filter(({ id }) => id !== 'z') })
  assert.deepEqual(next.tracks.map(({ id }) => id), ['main', 'o1', 't', 'c', 'a1', 'a2'])
  assert.deepEqual(next.segments.map(({ group }) => group), [undefined, 'h'])
  assert.equal(next.audio, grouped.audio)
  assert.equal(settle(p, { ...p, beats: [] }).overlays, p.overlays)
  const empty = settle(p, { ...p, segments: [], overlays: [], texts: [], audio: [] })
  assert.deepEqual(empty.tracks, [mainTrack()])
})

test('1,000 captions settle in under 20 ms', () => {
  const p = { ...layered(), texts: [] }
  const texts = Array.from({ length: 1000 }, (_, i) => cue('c' + i, 'caption', i * 2, i * 2 + 1.9))
  const full = settle(p, { ...p, texts })
  assert.equal(full.tracks.filter(({ kind }) => kind === 'caption').length, 1)
  const shifted = { ...full, texts: full.texts!.map((item) => ({ ...item, start: item.start + 0.5, end: item.end + 0.5 })) }
  const times = Array.from({ length: 9 }, () => {
    const start = performance.now()
    settle(p, { ...p, texts })
    settle(full, shifted)
    return (performance.now() - start) / 2
  }).sort((a, b) => a - b)
  console.log('settle 1,000 captions: ' + times[4].toFixed(2) + ' ms')
  assert.ok(times[4] < 20)
})

test('locked items and tracks refuse every change except their own lock', () => {
  const p = change(layered(), 'overlays', 'z', { locked: true, visual: { x: 0.5 } })
  const item = { message: 'Unlock this item first.' }, track = { message: 'Unlock the track first.' }
  protect(p, change(p, 'overlays', 'z', { visual: { x: 0.5 } }))
  protect(p, change(p, 'overlays', 'z', { locked: false }))
  protect(p, change(p, 'overlays', 'y', { start: 4 }))
  for (const patch of [{ start: 1 }, { visual: { x: 0.6 } }, { visual: undefined }, { track: 'o1' }, { group: 'g' }, { disabled: true }, { speed: 2 }])
    assert.throws(() => protect(p, change(p, 'overlays', 'z', patch)), item)
  assert.throws(() => protect(p, { ...p, overlays: [] }), item)

  const locked = patchTrack(patchTrack(layered(), 't', { locked: true }), 'main', { locked: true })
  protect(locked, change(locked, 'texts', 'title', { locked: true }))
  protect(locked, patchTrack(locked, 't', { hidden: true, locked: false }))
  assert.throws(() => protect(locked, change(locked, 'texts', 'title', { text: 'new' })), track)
  assert.throws(() => protect(locked, { ...locked, texts: [...locked.texts!, { ...cue('new', 'title', 5, 6), track: 't' }] }), track)
  protect(locked, { ...locked, texts: [...locked.texts!, cue('new', 'title', 5, 6)] })
  assert.throws(() => protect(locked, { ...locked, segments: [...locked.segments, shot('m3', 8, 9)] }), track)
  assert.throws(() => protect(locked, { ...locked, segments: [locked.segments[0]] }), track)
  const file = new File(['a'], 'a')
  const music = change(layered(), 'audio', 's1', { locked: true, file })
  protect(music, change(music, 'audio', 's1', { file }))
  assert.throws(() => protect(music, change(music, 'audio', 's1', { file: new File(['a'], 'a') })), item)
})

test('hidden stops the picture, muted stops the sound and disabled stops both', () => {
  let p = layered()
  const seen = (q: Project) => { const { segments, overlays, texts } = shown(q); return [...segments, ...overlays, ...texts].map(({ id }) => id).join(' ') }
  const audible = (q: Project) => { const { segments, overlays, audio } = heard(q); return [...segments, ...overlays, ...audio].map(({ id }) => id).join(' ') }
  p = patchTrack(patchTrack(p, 'o1', { hidden: true }), 'o2', { muted: true })
  assert.equal(seen(p), 'm1 m2 z title caption')
  assert.equal(audible(p), 'm1 m2 x y s1 s2')
  p = patchTrack(patchTrack(change(change(p, 'overlays', 'z', { disabled: true }), 'audio', 's1', { disabled: true }), 'main', { hidden: true }), 'a2', { muted: true })
  assert.equal(seen(p), 'title caption')
  assert.equal(audible(p), 'm1 m2 x y')
  assert.equal(timed(p).duration, 8)
  const { tracks, ...bare } = p
  assert.equal(shown(bare).overlays.length, 2)
})
