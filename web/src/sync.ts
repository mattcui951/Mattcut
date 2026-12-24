import type { AudioItem } from './audio'
import { shortest, timed, withEnds } from './editing'
import type { Segment } from './model'
import type { Project } from './project'
import { speedOf } from './render-composition'
import { allItems, isAudio, isShot, updateItems, type AnyItem } from './selection'

export type Sounding = Segment | AudioItem

/** The items with sound among these: videos on any track, and audio items. */
export const sounding = (p: Project, items: AnyItem[]) =>
  items.filter((item): item is Sounding => isAudio(item) || (isShot(item) && p.clips.some((clip) => clip.id === item.clipId && clip.kind === 'video')))

/** The items to line up, the one that stays in place first. */
export function syncing(p: Project, items: AnyItem[]): Sounding[] {
  const list = sounding(p, items).sort((a, b) => a.start - b.start), main = list.filter((item) => !item.track)
  if (main.length > 1) throw Error('Sync works with one shot of the main track. Put the other cameras on overlay tracks.')
  if (list.some((item) => (isShot(item) ? speedOf(item) : (item.speed ?? 1)) !== 1)) throw Error('Set the speed of these items to 1x before syncing.')
  const reference = main[0] ?? list[0]
  return [reference, ...list.filter((item) => item !== reference)]
}

/** Moves items to where their sound fits. Each lag says where the file of an item begins within the file of the reference. */
export function placeSynced(p: Project, reference: Sounding, lags: Map<string, number>): { project: Project; outside: string[] } {
  const outside: string[] = [], moved = new Map<string, AnyItem>()
  for (const item of allItems(p) as Sounding[]) {
    const lag = lags.get(item.id)
    if (lag === undefined) continue
    const by = reference.start - reference.offset + lag + item.offset - item.start
    const kept = item.start + by < 0 ? withEnds(p, item, -by, item.end) : item
    if (kept.end - kept.start < shortest) outside.push(item.id)
    else if (Math.abs(by) > 1e-6) moved.set(item.id, { ...kept, start: Math.max(0, kept.start + by), end: kept.end + by })
  }
  return { project: moved.size ? timed(updateItems(p, moved.keys(), (item) => moved.get(item.id)!)) : p, outside }
}
