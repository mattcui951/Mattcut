import type { Segment, Track, TrackKind } from './model'
import { clamp, uid, type Project } from './project'
import { arrange, assertEditable, retimeVisualKeyframes, timed, trimSource } from './editing'
import { speedOf } from './render-composition'
import { allItems, isAudio, isShot, isText, updateItems, type AnyItem } from './selection'
import { isLocked, meets, newTrack, tolerance } from './tracks'

export const shortest = 0.06
const noRoom = 'There is no room on the main track.'
const trackOf = (item: AnyItem) => item.track ?? 'main'
const byStart = (a: AnyItem, b: AnyItem) => a.start - b.start
/** The same length at another time, but never before the start of the timeline. */
function shifted<T extends AnyItem>(item: T, by: number): T {
  const dt = Math.max(by, -item.start)
  return dt ? { ...item, start: item.start + dt, end: item.end + dt } : item
}
const chosenItems = (p: Project, ids: string[]) => {
  const wanted = new Set(ids)
  return allItems(p).filter(({ id }) => wanted.has(id))
}

/** Where a dragged item goes: to a track, or to a new track that comes after one in the list. */
export type Target = { track: string } | { after: string }
type Placement = { tracks: Track[]; to: Map<string, string> }

const insertAfter = (tracks: Track[], id: string, track: Track) => tracks.toSpliced(tracks.findIndex((t) => t.id === id) + 1, 0, track)
/** The tracks an item can move through, in their saved order. Shots change between the main track and the overlay tracks. */
function chainOf(tracks: Track[], kind: TrackKind) {
  if (kind !== 'main' && kind !== 'overlay') return tracks.filter((track) => track.kind === kind)
  return [...tracks.filter((track) => track.kind === 'main'), ...tracks.filter((track) => track.kind === 'overlay')]
}
const freshFor = (kind: TrackKind) => newTrack(kind === 'main' ? 'overlay' : kind)
/** The kind of track that all these items are on, if it is the same. */
export function sharedKind(p: Project, items: AnyItem[]): TrackKind | undefined {
  const own = new Set(items.map(trackOf))
  const kinds = new Set(p.tracks.filter(({ id }) => own.has(id)).map(({ kind }) => kind))
  return kinds.size === 1 ? [...kinds][0] : undefined
}

/** Moves a selection by as many tracks as the grabbed item. Undefined when one of them cannot go there. */
export function placeItems(p: Project, ids: string[], grabbed: string, target: Target): Placement | undefined {
  const items = chosenItems(p, ids)
  const kind = sharedKind(p, items), own = items.find(({ id }) => id === grabbed)
  if (!kind || !own) return
  let { tracks } = p
  let goal = 'track' in target ? target.track : ''
  if ('after' in target) {
    const fresh = freshFor(kind)
    tracks = insertAfter(tracks, target.after, fresh)
    goal = fresh.id
  }
  const chain = chainOf(tracks, kind)
  const step = chain.findIndex(({ id }) => id === goal) - chain.findIndex(({ id }) => id === trackOf(own))
  if (!chain.some(({ id }) => id === goal)) return
  const to = new Map<string, string>()
  for (const item of items) {
    const index = chain.findIndex(({ id }) => id === trackOf(item)) + step
    if (index < 0 || (chain[index]?.kind === 'main' && goal !== 'main')) return
    while (index >= chain.length) {
      const fresh = freshFor(kind)
      tracks = insertAfter(tracks, chain.at(-1)!.id, fresh)
      chain.push(fresh)
    }
    if (chain[index].locked) return
    to.set(item.id, chain[index].id)
  }
  return { tracks, to }
}

/** The start of the shot, or the end of the last one, that is nearest to a time. */
export function nearestCut(segments: Segment[], time: number) {
  const cuts = [0, ...segments.map(({ end }) => end)]
  const index = cuts.reduce((best, cut, i) => (Math.abs(cut - time) < Math.abs(cuts[best] - time) ? i : best), 0)
  return { index, time: cuts[index] }
}

type Move = {
  dt: number
  placement?: Placement
  /** With the magnet on, shots go in at the cut nearest to this time. */
  cut: number
  /** Refuse to move onto occupied time of the main track, instead of making a track above it. */
  strict?: boolean
}
/** Moves items in time and between tracks. What lands on occupied time goes to a new track next to the target. */
export function moveItems(p: Project, ids: string[], { dt, placement, cut, strict }: Move): Project {
  const items = chosenItems(p, ids), moving = new Set(ids)
  let tracks = placement?.tracks ?? p.tracks
  const goal = (item: AnyItem) => placement?.to.get(item.id) ?? trackOf(item)
  const rest = p.segments.filter(({ id }) => !moving.has(id))
  // An overlay that goes into the main track loses its track there.
  let shots = items.filter(isShot).filter((item) => goal(item) === 'main').map(({ track: _, ...item }) => item as Segment).sort(byStart)
  let segments = rest
  if (p.magnet) {
    if (shots.length) {
      const before = p.segments.slice(0, nearestCut(p.segments, cut).index).filter(({ id }) => !moving.has(id)).length
      const first = shots[0]
      segments = arrange(p, rest.toSpliced(before, 0, ...shots)).segments
      dt = segments.find(({ id }) => id === first.id)!.start - first.start
    } else if (rest.length < p.segments.length) segments = arrange(p, rest).segments
    shots = []
  }
  shots = shots.map((shot) => shifted(shot, dt))
  const raised = new Set(shots.filter((shot) => rest.some((other) => meets(shot, other))).map(({ id }) => id))
  if (raised.size && strict) throw Error(noRoom)
  const placed = items
    .filter((item) => goal(item) !== 'main' || raised.has(item.id))
    .map((item) => {
      if (item.track) return { ...shifted(item, dt), track: goal(item) }
      const { transition: _, transitionDuration: __, ...shot } = item as Segment
      return { ...shifted(shot, dt), track: goal(item) } as Segment
    })
  if (shots.length) segments = [...rest, ...shots.filter(({ id }) => !raised.has(id))].sort(byStart)
  const others = allItems(p).filter((item) => item.track && !moving.has(item.id))
  const occupied = placed.filter((item) => item.track === 'main' || others.some((other) => other.track === item.track && meets(other, item)))
  for (const track of new Set(occupied.map((item) => item.track!))) {
    const fresh = freshFor(tracks.find(({ id }) => id === track)!.kind)
    tracks = insertAfter(tracks, track, fresh)
    for (const item of occupied) if (item.track === track) item.track = fresh.id
  }
  const moved = new Map(placed.map((item) => [item.id, item]))
  const update = <T extends AnyItem>(list: T[] | undefined) => list?.map((item) => (moved.get(item.id) as T | undefined) ?? item)
  const out = placed.filter((item): item is Segment => isShot(item) && p.segments.some(({ id }) => id === item.id))
  const kept = p.overlays?.filter((item) => moved.has(item.id) || !moving.has(item.id))
  return timed({
    ...p, tracks, segments, texts: update(p.texts), audio: update(p.audio),
    overlays: kept || out.length ? [...(update(kept) ?? []), ...out] : undefined,
  })
}

/** Moves items to the next track up (1) or down (-1), and makes one at the end or beyond an occupied track. */
export function stepItems(p: Project, ids: string[], up: 1 | -1): Project {
  const items = chosenItems(p, ids), kind = sharedKind(p, items)
  if (!kind) return p
  const step = kind === 'audio' ? -up : up
  let { tracks } = p
  const to = new Map<string, string>(), moving = new Set(ids)
  const others = allItems(p).filter(({ id }) => !moving.has(id))
  const start = chainOf(tracks, kind)
  const own = start.filter(({ id }) => items.some((item) => trackOf(item) === id))
  // The furthest track first, so that a new one never comes between two selected tracks.
  for (const from of step > 0 ? own.reverse() : own) {
    const group = items.filter((item) => trackOf(item) === from.id)
    const chain = chainOf(tracks, kind)
    let goal: Track | undefined = chain[chain.indexOf(from) + step]
    if (!goal && from.kind === 'main' && step < 0) return p
    const add = (index: number) => {
      const fresh = freshFor(kind)
      tracks = tracks.toSpliced(index, 0, fresh)
      return fresh
    }
    if (!goal) goal = add(tracks.indexOf(from) + (step > 0 ? 1 : 0))
    else if (goal.kind !== 'main') {
      const { id } = goal
      if (goal.locked || others.some((other) => other.track === id && group.some((item) => meets(item, other))))
        goal = add(from.kind === 'main' ? tracks.indexOf(from) + 1 : tracks.indexOf(goal) + (step > 0 ? 1 : 0))
    }
    for (const item of group) to.set(item.id, goal.id)
  }
  const cut = Math.min(...items.filter((item) => to.get(item.id) === 'main').map((item) => item.start))
  return moveItems(p, ids, { dt: 0, placement: { tracks, to }, cut, strict: true })
}

/** The nearest items before and after one on its track. */
function neighbours(p: Project, item: AnyItem, out: Set<string>) {
  let before = 0, after = Infinity
  for (const other of allItems(p)) {
    if (trackOf(other) !== trackOf(item) || other.id === item.id || out.has(other.id)) continue
    if (other.start < item.start) before = Math.max(before, other.end)
    else after = Math.min(after, other.start)
  }
  return { before, after }
}

/** Moves items by a small time. They stop at their neighbours. */
export function nudgeItems(p: Project, ids: string[], dt: number): Project {
  const moving = new Set(ids), items = chosenItems(p, ids)
  if (p.magnet && items.some((item) => !item.track)) throw Error('Turn off the main track magnet to move shots freely.')
  for (const item of items) {
    const { before, after } = neighbours(p, item, moving)
    dt = dt < 0 ? Math.max(dt, Math.min(0, before - item.start)) : Math.min(dt, Math.max(0, after - item.end))
  }
  return Math.abs(dt) < 1e-6 ? p : timed(updateItems(p, ids, (item) => shifted(item, dt)))
}

/** Video repeats past the ends of its source. A picture has no position. */
const sourceOffset = (p: Project, s: Segment, time: number) => {
  const clip = p.clips.find(({ id }) => id === s.clipId)!
  return clip.kind === 'image' ? 0 : ((time % clip.duration) + clip.duration) % clip.duration
}
/** The item with other ends. What it shows or plays at a time stays the same. */
export function withEnds<T extends AnyItem>(p: Project, item: T, start: number, end: number): T {
  const by = start - item.start
  if (isShot(item))
    return {
      ...item, start, end, visualKeyframes: retimeVisualKeyframes(item, start, end),
      offset: by ? sourceOffset(p, item, item.offset + by * speedOf(item)) : item.offset,
    }
  if (!isAudio(item)) return { ...item, start, end }
  const offset = item.offset + by * (item.speed ?? 1), loop = item.loopDuration
  return { ...item, start, end, offset: loop ? ((offset % loop) + loop) % loop : Math.max(0, offset) }
}

/** Sets one end of an item. It stops at its neighbour and at the ends of its sound. */
export function trimEdge(p: Project, item: AnyItem, edge: 'start' | 'end', time: number): Project {
  const packed = p.magnet && !item.track
  let { before, after } = packed ? { before: -Infinity, after: Infinity } : neighbours(p, item, new Set())
  if (isAudio(item) && !item.loopDuration) {
    const speed = item.speed ?? 1
    before = Math.max(before, item.start - item.offset / speed)
    if (item.sourceDuration !== undefined) after = Math.min(after, item.start + (item.sourceDuration - item.offset) / speed)
  }
  const start = edge === 'start' ? clamp(time, before, item.end - shortest) : item.start
  const end = edge === 'end' ? clamp(time, item.start + shortest, after) : item.end
  if (start === item.start && end === item.end) return p
  const next = withEnds(p, item, start, end)
  if (!packed) return timed(updateItems(p, [item.id], () => next))
  return arrange(p, p.segments.map((s) => (s.id === item.id ? (next as Segment) : s)))
}

/** Moves the cut between two shots that touch. */
export function moveCut(p: Project, index: number, time: number): Project {
  const left = p.segments[index], right = p.segments[index + 1]
  const t = clamp(time, left.start + shortest, right.end - shortest)
  return updateItems(p, [left.id, right.id], (item) =>
    item.id === left.id ? withEnds(p, left, left.start, t) : withEnds(p, right, t, right.end))
}

export const canSplit = (item: AnyItem, time: number) => time - item.start >= shortest - 1e-9 && item.end - time >= shortest - 1e-9
/** The items a cut through all tracks goes through. */
export const underPlayhead = (p: Project, time: number) =>
  allItems(p).filter((item) => canSplit(item, time) && !isLocked(p, item)).map(({ id }) => id)

/** Cuts an item of any kind in two. The cut has no fade, so it makes no dip. */
export function splitItem<T extends AnyItem>(p: Project, item: T, time: number): { project: Project; right: T } {
  if (isShot(item)) assertEditable(p, item)
  if (!canSplit(item, time)) throw Error('Place the playhead inside the shot.')
  const steady = (part: T, fade: 'fadeIn' | 'fadeOut'): T =>
    isText(part) || !part.mix?.[fade] ? part : { ...part, mix: { ...part.mix, [fade]: 0 } }
  const left = steady(withEnds(p, item, item.start, time), 'fadeOut')
  const right = steady({ ...withEnds(p, item, time, item.end), id: uid(), ...(isShot(item) && { transition: 'cut' }) }, 'fadeIn')
  const cut = <A extends AnyItem>(list: A[]) =>
    list.some(({ id }) => id === item.id) ? list.flatMap((other) => (other.id === item.id ? ([left, right] as AnyItem[] as A[]) : [other])) : list
  return {
    project: { ...p, segments: cut(p.segments), overlays: p.overlays && cut(p.overlays), texts: p.texts && cut(p.texts), audio: p.audio && cut(p.audio) },
    right,
  }
}
/** Cuts several items at one time and leaves out those too close to an edge. `rights` has the new halves by their old id. */
export function splitItems(p: Project, ids: string[], time: number) {
  const items = chosenItems(p, ids), rights = new Map<string, string>()
  if (items.length > 1 || !items.some(isShot))
    if (!items.some((item) => canSplit(item, time))) throw Error('Nothing to split at the playhead.')
  let project = p
  for (const item of items) {
    if (items.length > 1 && !canSplit(item, time)) continue
    const result = splitItem(project, item, time)
    project = result.project
    rights.set(item.id, result.right.id)
  }
  return { project, rights }
}

/** Trims one end of an item to a time. A ripple trim also closes the gap that this leaves on the track. */
export function trimTo(p: Project, item: AnyItem, edge: 'start' | 'end', time: number, ripple = false): Project {
  let next: Project
  if (isShot(item)) next = trimSource(p, item, edge === 'start' ? 'in' : 'out', time)
  else {
    if (time <= item.start + 0.04 || time >= item.end - 0.04) throw Error('Move the playhead inside the selected item.')
    const [start, end] = edge === 'start' ? [time, item.end] : [item.start, time]
    next = timed(updateItems(p, [item.id], (old) => withEnds(p, old, start, end)))
  }
  if (!ripple || (p.magnet && !item.track)) return next
  const later = allItems(p).filter((other) => trackOf(other) === trackOf(item) && other.start >= item.end - tolerance).map(({ id }) => id)
  const gap = edge === 'start' ? time - item.start : item.end - time
  return timed(updateItems(next, edge === 'start' ? [item.id, ...later] : later, (other) => shifted(other, -gap)))
}

/** Swaps a shot with the one after it. Without the magnet both stay inside the time they cover together. */
export function swapShots(p: Project, index: number): Project {
  const first = p.segments[index], second = p.segments[index + 1]
  const pair = p.magnet ? [second, first] : [shifted(second, first.start - second.start), shifted(first, second.end - first.end)]
  return arrange(p, p.segments.toSpliced(index, 2, ...pair))
}

/** The times a dragged item can snap to. */
export function snapPoints(p: Project, moving: string[], playhead: number): number[] {
  const out = new Set(moving)
  return [
    0, playhead, ...allItems(p).filter(({ id }) => !out.has(id)).flatMap(({ start, end }) => [start, end]),
    ...(p.markers ?? []), ...p.beats.map(({ time }) => time),
  ]
}
/** The shortest way to bring one of these times to a point within the range. */
export function snapTo(points: number[], times: number[], range: number) {
  let best: { shift: number; at: number } | undefined
  for (const at of points)
    for (const time of times) {
      const shift = at - time
      if (Math.abs(shift) < range && (!best || Math.abs(shift) < Math.abs(best.shift) - tolerance)) best = { shift, at }
    }
  return best
}
