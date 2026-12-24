import type { AudioItem } from './audio'
import type { Segment, TrackItem } from './model'
import type { Project } from './project'
import type { TextCue } from './titles'
import { arrange, assertEditable, timed } from './editing'
import { isLocked, tolerance, trackRows } from './tracks'

export type AnyItem = Segment | TextCue | AudioItem
export const isShot = (item: AnyItem): item is Segment => 'clipId' in item
export const isText = (item: AnyItem): item is TextCue => 'kind' in item
export const isAudio = (item: AnyItem): item is AudioItem => 'file' in item

type Items = Pick<Project, 'segments' | 'overlays' | 'texts' | 'audio'>
export const allItems = ({ segments, overlays, texts, audio }: Items): AnyItem[] =>
  [...segments, ...(overlays ?? []), ...(texts ?? []), ...(audio ?? [])]

/** Changes some items of any kind. Lists without a change stay the same object. */
export function updateItems<P extends Items>(p: P, ids: Iterable<string>, change: (item: AnyItem) => TrackItem): P {
  const wanted = new Set(ids)
  const update = <T extends AnyItem>(items: T[]) =>
    items.some(({ id }) => wanted.has(id)) ? items.map((item) => (wanted.has(item.id) ? (change(item) as T) : item)) : items
  return {
    ...p, segments: update(p.segments), overlays: p.overlays && update(p.overlays),
    texts: p.texts && update(p.texts), audio: p.audio && update(p.audio),
  }
}

/** Adds the other members of every group. The last id, which is the primary item, stays last. */
export function wholeGroups(p: Items, ids: string[]): string[] {
  const items = allItems(p)
  const wanted = new Set(ids)
  const groups = new Set(items.filter(({ id, group }) => group && wanted.has(id)).map(({ group }) => group))
  if (!groups.size) return ids
  return [...items.filter(({ id, group }) => groups.has(group) && !wanted.has(id)).map(({ id }) => id), ...ids]
}

/** Adds the clicked item with its group, or takes them out when it was selected. */
export function toggleSelected(p: Items, ids: string[], id: string): string[] {
  const group = new Set(wholeGroups(p, [id]))
  const rest = ids.filter((other) => !group.has(other))
  return ids.includes(id) ? rest : [...rest, ...group]
}

/** Every item that touches a rectangle of rows and time. */
export function selectBox(p: Project, tracks: Iterable<string>, start: number, end: number): string[] {
  const wanted = new Set(tracks)
  return allItems(p)
    .filter((item) => wanted.has(item.track ?? 'main') && item.start < end - tolerance && item.end > start + tolerance)
    .map(({ id }) => id)
}

/** Everything between the primary item, which stays the primary one, and a clicked item. */
export function selectRange(p: Project, primary: string | undefined, clicked: string): string[] {
  const items = allItems(p)
  const from = items.find(({ id }) => id === primary), to = items.find(({ id }) => id === clicked)
  if (!from || !to) return wholeGroups(p, [clicked])
  const order = trackRows(p.tracks).map(({ track }) => track.id)
  const [a, b] = [from, to].map((item) => order.indexOf(item.track ?? 'main')).sort((x, y) => x - y)
  const inside = selectBox(p, order.slice(a, b + 1), Math.min(from.start, to.start), Math.max(from.end, to.end))
  return wholeGroups(p, [...inside.filter((id) => id !== primary), from.id])
}

/** All items, or those that end before or start after a time. A group is left out when one of its members is. */
export function selectAll(p: Project, side?: 'before' | 'after', time = 0): string[] {
  const items = allItems(p)
  const allowed = (item: AnyItem) =>
    !isLocked(p, item) && (!side || (side === 'before' ? item.end <= time + tolerance : item.start >= time - tolerance))
  const out = new Set(items.filter((item) => item.group && !allowed(item)).map(({ group }) => group))
  return items.filter((item) => allowed(item) && !out.has(item.group)).map(({ id }) => id)
}

export function groupItems(p: Project, ids: string[]): Project {
  const group = crypto.randomUUID()
  return updateItems(p, ids, (item) => ({ ...item, group }))
}
export const ungroupItems = (p: Project, ids: string[]): Project =>
  updateItems(p, ids, (item) => (item.group ? { ...item, group: undefined } : item))

/** Switches a flag on for all items, or off when all have it. */
export function toggleItems(p: Project, ids: string[], key: 'disabled' | 'locked'): Project {
  const wanted = new Set(ids)
  const value = allItems(p).some((item) => wanted.has(item.id) && !item[key])
  return updateItems(p, ids, (item) => (!!item[key] === value ? item : { ...item, [key]: value }))
}

export function removeItems(p: Project, ids: string[]): Project {
  const wanted = new Set(ids)
  for (const s of [...p.segments, ...(p.overlays ?? [])]) if (wanted.has(s.id)) assertEditable(p, s)
  const keep = <T extends AnyItem>(items: T[]) => (items.some(({ id }) => wanted.has(id)) ? items.filter(({ id }) => !wanted.has(id)) : items)
  const next = { ...p, overlays: p.overlays && keep(p.overlays), texts: p.texts && keep(p.texts), audio: p.audio && keep(p.audio) }
  const segments = keep(p.segments)
  return segments === p.segments ? timed(next) : arrange(next, segments)
}
