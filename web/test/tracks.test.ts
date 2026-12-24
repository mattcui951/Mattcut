import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { AudioItem } from '../src/audio'
import type { Segment } from '../src/model'
import { blank, type Media, type TimelineData } from '../src/project'
import { Composition } from '../src/render-composition'
import { timelineData } from '../src/sequences'
import type { TextCue } from '../src/titles'
import { upgradeTimeline } from '../src/tracks'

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
