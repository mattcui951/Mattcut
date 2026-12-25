// The editing functions of the interface at commit d121b45, before they became commands. Only for comparing the results.
import { followCompound } from '../src/compounds'
import { assertEditable, followMain, timed } from '../src/editing'
import { canSplit, nudgeItems, splitItems, stepItems, swapShots, trimTo, underPlayhead } from '../src/items'
import { pipDefaults, type Segment } from '../src/model'
import { uid, type Media, type Project } from '../src/project'
import { removeItems, type AnyItem } from '../src/selection'
import { currentSequence, usesClipInOtherSequence } from '../src/sequences'
import { protect, settle } from '../src/tracks'

function edit(p: Project, n: Project): Project {
  if (n === p) return p
  if (currentSequence(n).id === currentSequence(p).id) {
    protect(p, n)
    n = followCompound(p, timed(settle(p, n))).project
  }
  return timed(n)
}
const editMain = (p: Project, n: Project, own?: string[], trimmed?: string) => edit(p, followMain(p, n, own, trimmed).project)
function append(current: Project, clips: Media[]) {
  let t = current.segments.at(-1)?.end ?? 0
  const added = clips.map((c) => {
    const duration = c.kind === 'image' ? (current.stillSeconds ?? c.duration) : c.duration
    const s = { id: uid(), clipId: c.id, start: t, end: t + duration, locked: false, offset: 0 }
    t = s.end
    return s
  })
  return { ...current, segments: [...current.segments, ...added], duration: t }
}
export const split = (p: Project, targets: string[], time: number) => edit(p, splitItems(p, targets, time).project)
export const cut = (p: Project, at: number) => edit(p, splitItems(p, underPlayhead(p, at), at).project)
export const trim = (p: Project, item: AnyItem, edge: 'start' | 'end', time: number, ripple: boolean) =>
  editMain(p, trimTo(p, item, edge, time, ripple), [item.id], edge === 'start' ? item.id : undefined)
export const remove = (p: Project, ids: string[]) => editMain(p, removeItems(p, ids), ids)
export function removeSource(p: Project, clipId: string) {
  if (usesClipInOtherSequence(p, clipId)) throw Error('This source is still in use on another timeline.')
  const used = [...p.segments, ...(p.overlays ?? [])].filter((s) => s.clipId === clipId).map(({ id }) => id)
  const next = removeItems(p, used)
  return editMain(p, { ...next, clips: p.clips.filter((c) => c.id !== clipId) }, used)
}
export function insert(p: Project, clipId: string) {
  assertEditable(p)
  return edit(p, append(p, [p.clips.find((c) => c.id === clipId)!]))
}
export function overlay(p: Project, clipId: string, time: number) {
  const c = p.clips.find((c) => c.id === clipId)!
  const start = time >= p.duration ? 0 : time
  const duration = c.kind === 'image' ? (p.stillSeconds ?? c.duration) : c.duration
  const item = {
    id: uid(), clipId, start, end: start + Math.min(duration, p.duration - start || duration),
    visual: { ...pipDefaults }, offset: 0, locked: false,
  }
  return edit(p, { ...p, overlays: [...(p.overlays ?? []), item] })
}
export function move(p: Project, selected: Segment, n: 1 | -1) {
  const i = p.segments.indexOf(selected), other = p.segments[i + n]
  if (selected.locked || !other || other.locked) return p
  assertEditable(p)
  return editMain(p, swapShots(p, Math.min(i, i + n)))
}
export const nudge = (p: Project, targets: string[], dt: number) => editMain(p, nudgeItems(p, targets, dt), targets)
export const toTrack = (p: Project, targets: string[], direction: 1 | -1) => editMain(p, stepItems(p, targets, direction), targets)
export { canSplit }
