import type { AudioItem } from './audio'
import type { Scene, Segment, Track, TrackItem, TrackKind } from './model'
import type { TimelineData } from './project'
import type { TextCue } from './titles'

type Span = { start: number; end: number }
export type OldTimeline = Omit<TimelineData, 'tracks' | 'magnet' | 'follow'> & { trackLocked?: boolean }

/** Items on one track may overlap by this much, so that rounding does not count. */
export const tolerance = 0.0001
export const mainTrack = (): Track => ({ id: 'main', kind: 'main' })
export const newTrack = (kind: TrackKind): Track => ({ id: crypto.randomUUID(), kind })
export const mainLocked = (p: Pick<TimelineData, 'tracks'>) =>
  !!p.tracks.find(({ kind }) => kind === 'main')?.locked
export const patchTrack = <P extends Pick<TimelineData, 'tracks'>>(p: P, id: string, patch: Partial<Track>): P => ({
  ...p,
  tracks: p.tracks.map((track) => (track.id === id ? { ...track, ...patch } : track)),
})

const meet = (a: Span, b: Span, slack: number) => a.start < b.end - slack && b.start < a.end - slack

export const meets = (a: Span, b: Span) => meet(a, b, tolerance)

/** Items from the bottom to the top: by track, then in list order. */
export function byTrack<T extends { track?: string }>(items: T[], tracks: Scene['tracks']): T[] {
  if (!tracks || items.length < 2) return items
  const order = new Map(tracks.map(({ id }, index) => [id, index]))
  const position = (item: T) => order.get(item.track ?? '') ?? -1
  return [...items].sort((a, b) => position(a) - position(b))
}

/** Gives every item a track. With `ordered`, an item never ends up below an earlier one that it covers. */
function distribute<T extends Span>(items: T[], kindOf: (item: T) => TrackKind, ordered: boolean) {
  const rows: { track: Track; items: Span[] }[] = []
  const placed = items.map((item) => {
    const kind = kindOf(item)
    const covered = ordered ? rows.findLastIndex((row) => row.items.some((other) => meet(item, other, 0))) : 0
    let row = rows
      .slice(Math.max(0, covered))
      .find(({ track, items }) => track.kind === kind && !items.some((other) => meets(item, other)))
    if (!row) rows.push((row = { track: newTrack(kind), items: [] }))
    row.items.push(item)
    return { ...item, track: row.track.id }
  })
  return { placed, tracks: rows.map(({ track }) => track) }
}

/** Turns a timeline of format version 1 or 2 into one with tracks that looks and sounds the same. */
export function upgradeTimeline({ trackLocked, ...old }: OldTimeline): TimelineData {
  const overlays = distribute(old.overlays ?? [], () => 'overlay', true)
  const texts = distribute(old.texts ?? [], ({ kind }) => kind, true)
  const audio = distribute(old.audio ?? [], () => 'audio', false)
  return {
    ...old,
    overlays: old.overlays && overlays.placed,
    texts: old.texts && texts.placed,
    audio: old.audio && audio.placed,
    tracks: [
      { ...mainTrack(), ...(trackLocked && { locked: true }) },
      ...overlays.tracks, ...texts.tracks, ...audio.tracks,
    ],
    magnet: true,
    follow: { text: false, audio: false, overlay: false },
  }
}

const lists = ['overlays', 'texts', 'audio'] as const
type List = (typeof lists)[number]
type Item = Span & TrackItem & { id: string; kind?: TextCue['kind'] }
type Timeline = Pick<TimelineData, 'tracks' | 'segments' | List>
const kindOf = (list: List, item: Item): TrackKind =>
  list === 'overlays' ? 'overlay' : list === 'audio' ? 'audio' : item.kind!

/** The items on one track in order of time. Finding room takes the same few steps on a long track. */
class Row {
  private readonly items: Span[] = []
  constructor(readonly track: Track) {}
  private after(start: number) {
    let low = 0, high = this.items.length
    while (low < high) {
      const middle = (low + high) >>> 1
      if (this.items[middle].start <= start) low = middle + 1
      else high = middle
    }
    return low
  }
  get empty() { return !this.items.length }
  fits(item: Span) {
    const next = this.after(item.start)
    return ![this.items[next - 1], this.items[next]].some((other) => other && meets(item, other))
  }
  add(item: Span) {
    this.items.splice(this.after(item.start), 0, item)
  }
}

/** Where a new track of this kind goes: on top of its kind, or at the bottom for sound. */
export function trackEnd(tracks: Track[], kind: TrackKind) {
  const rank = (other: TrackKind) => (other === 'caption' ? 'title' : other)
  const order = ['main', 'overlay', 'title', 'audio']
  return tracks.findLastIndex((track) => order.indexOf(rank(track.kind)) <= order.indexOf(rank(kind))) + 1
}

/**
 * Gives every item of an edited timeline a track of its own kind with room for it. Items that did not move stay.
 * Then drops tracks without items, and groups with one member.
 */
export function settle<P extends Timeline>(previous: P, next: P): P {
  if (previous.tracks === next.tracks && [...lists, 'segments' as const].every((key) => previous[key] === next[key]))
    return next
  const rows = next.tracks.map((track) => new Row(track))
  const byId = new Map(rows.map((row) => [row.track.id, row]))
  const valid = (list: List, item: Item) => {
    const row = byId.get(item.track ?? '')
    return row?.track.kind === kindOf(list, item) ? row : undefined
  }
  const moving: { list: List; item: Item; row?: Row }[] = [], homeless: typeof moving = []
  for (const list of lists) {
    const before = new Map((previous[list] as Item[] | undefined)?.map((item) => [item.id, item]))
    for (const item of (next[list] ?? []) as Item[]) {
      const row = valid(list, item), old = before.get(item.id)
      if (!row) homeless.push({ list, item })
      else if (old && old.track === item.track && old.start === item.start && old.end === item.end) row.add(item)
      else moving.push({ list, item, row })
    }
  }
  const placed = new Map<Item, string>()
  for (const { list, item, row } of [...moving, ...homeless]) {
    const kind = kindOf(list, item)
    let target = row?.fits(item) ? row : undefined
    const from = row ? rows.indexOf(row) + 1 : 0
    target ??= rows.slice(from).find((other) => other.track.kind === kind && !other.track.locked && other.fits(item))
    if (!target) {
      target = new Row(newTrack(kind))
      rows.splice(row ? from : trackEnd(rows.map(({ track }) => track), kind), 0, target)
    }
    target.add(item)
    if (target.track.id !== item.track) placed.set(item, target.track.id)
  }
  const members = new Map<string, number>()
  for (const { group } of [...next.segments, ...lists.flatMap((list) => (next[list] ?? []) as Item[])])
    if (group) members.set(group, (members.get(group) ?? 0) + 1)
  const alone = new Set([...members].filter(([, count]) => count === 1).map(([group]) => group))
  const finish = <T extends Item>(items: T[]): T[] =>
    items.some((item) => placed.has(item) || alone.has(item.group!))
      ? items.map((item) => {
          const track = placed.get(item)
          const moved = track ? { ...item, track } : item
          return alone.has(item.group!) ? { ...moved, group: undefined } : moved
        })
      : items
  const tracks = rows.filter((row) => row.track.kind === 'main' || !row.empty).map(({ track }) => track)
  return {
    ...next,
    segments: finish(next.segments),
    overlays: next.overlays && finish(next.overlays),
    texts: next.texts && finish(next.texts),
    audio: next.audio && finish(next.audio),
    tracks: tracks.length === next.tracks.length && tracks.every((track, i) => track === next.tracks[i]) ? next.tracks : tracks,
  }
}

export function same(a: unknown, b: unknown, slack = 0.00001): boolean {
  if (a === b) return true
  // Closing gaps may move a shot by a rounding error.
  if (typeof a === 'number' && typeof b === 'number') return Math.abs(a - b) <= slack
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object' || a instanceof Blob || b instanceof Blob) return false
  const keys = new Set([...Object.keys(a), ...Object.keys(b)])
  return [...keys].every((key) => same(a[key as keyof typeof a], b[key as keyof typeof b], slack))
}

/** Refuses an edit that changes a locked item, or anything on a locked track. Compares contents, because edits rebuild lists. */
export function protect(previous: Timeline, next: Timeline): void {
  const locked = new Set(previous.tracks.filter((track) => track.locked).map(({ id }) => id))
  for (const list of ['segments', ...lists] as const) {
    const before = (previous[list] ?? []) as Item[], after = (next[list] ?? []) as Item[]
    if (before === after) continue
    const on = (item: Item) => (list === 'segments' ? 'main' : (item.track ?? ''))
    const now = new Map(after.map((item) => [item.id, item]))
    const stayed = new Set<string>()
    for (const item of before) {
      const other = now.get(item.id)
      const fixed = locked.has(on(item))
      if (fixed) stayed.add(item.id)
      if (!(fixed || item.locked) || item === other) continue
      if (!other || !same({ ...item, locked: 0 }, { ...other, locked: 0 }))
        throw Error(fixed ? 'Unlock the track first.' : 'Unlock this item first.')
    }
    if (locked.size && after.some((item) => locked.has(on(item)) && !stayed.has(item.id)))
      throw Error('Unlock the track first.')
  }
}

type Parts<T> = Pick<Scene, 'tracks'> & { segments: Segment[]; overlays?: Segment[] } & T
function live<T extends TrackItem>(items: T[] = [], tracks: Scene['tracks'], flag: 'hidden' | 'muted', main = false): T[] {
  const off = new Set(tracks?.filter((track) => track[flag]).map(({ id }) => id))
  return items.filter((item) => !item.disabled && !off.has(main ? 'main' : (item.track ?? '')))
}
/** What is drawn: items that are not disabled, on tracks that are not hidden. */
export const shown = ({ tracks, segments, overlays, texts }: Parts<Pick<Scene, 'texts'>>) => ({
  segments: live(segments, tracks, 'hidden', true),
  overlays: live(overlays, tracks, 'hidden'),
  texts: live(texts, tracks, 'hidden'),
})
/** What sounds besides the music: items that are not disabled, on tracks that are not muted. With `sound`, only that track of a multicamera timeline. */
export const heard = ({ tracks, segments, overlays, audio, sound }: Parts<{ audio?: AudioItem[]; sound?: string }>) => {
  const of = <T extends TrackItem>(items: T[]) => items.filter((item) => !sound || (item.track ?? 'main') === sound)
  return {
    segments: of(live(segments, tracks, 'muted', true)),
    overlays: of(live(overlays, tracks, 'muted')),
    audio: of(live(audio, tracks, 'muted')),
  }
}

const trackNames: Record<TrackKind, string> = { main: 'Video', overlay: 'Overlay', title: 'Title', caption: 'Caption', audio: 'Audio' }
/** Tracks as the timeline shows them, from the top row down. A kind with several tracks counts from the bottom, sound from the top. */
export function trackRows(tracks: Track[]) {
  const named = tracks.map((track) => {
    const same = tracks.filter(({ kind }) => kind === track.kind)
    return { track, name: trackNames[track.kind] + (same.length > 1 ? ' ' + (same.indexOf(track) + 1) : '') }
  })
  const only = (...kinds: TrackKind[]) => named.filter(({ track }) => kinds.includes(track.kind))
  return [...only('title', 'caption').reverse(), ...only('overlay').reverse(), ...only('main'), ...only('audio')]
}
export const isLocked = (p: Pick<Scene, 'tracks'>, item: TrackItem) =>
  !!item.locked || !!p.tracks?.find(({ id }) => id === (item.track ?? 'main'))?.locked
