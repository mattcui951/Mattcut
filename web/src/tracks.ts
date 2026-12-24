import type { Scene, Track, TrackKind } from './model'
import type { TimelineData } from './project'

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
      .find(({ track, items }) => track.kind === kind && !items.some((other) => meet(item, other, tolerance)))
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
