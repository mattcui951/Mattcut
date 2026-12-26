import type { AudioItem } from './audio'
import { checkDepth, copyCompounds } from './compounds'
import { arrange, assertEditable, patchShot, retimeVisualKeyframes, timed } from './editing'
import type { Segment, Track, TrackKind, Visual } from './model'
import { uid, type Project } from './project'
import { speedOf } from './render-composition'
import { allItems, isAudio, isShot, isText, updateItems, type AnyItem } from './selection'
import type { TextCue } from './titles'
import { meets, newTrack, trackEnd } from './tracks'

/** Copied items in the order they were selected, with the kinds and the order of their tracks. Compound clips are copied as they are in `from`. */
export type Copied = { items: AnyItem[]; tracks: Track[]; from: Project }
export function copyItems(p: Project, ids: string[]): Copied {
  const byId = new Map(allItems(p).map((item) => [item.id, item]))
  return { items: ids.flatMap((id) => byId.get(id) ?? []), tracks: p.tracks, from: p }
}
/** The copied items after files of the project were replaced by `copies`, as `withCopies` does it for a project. */
export const copiedWith = (copied: Copied, copies: Map<File, File>, withCopies: (p: Project) => Project): Copied => ({
  ...copied,
  items: copied.items.map((item) => ('file' in item ? { ...item, file: copies.get(item.file) ?? item.file } : item)),
  from: withCopies(copied.from),
})

type Place = {
  /** With the magnet on, shots go in after this one. */
  after?: Segment
  /** Where the first shot starts without the magnet. */
  time: number
  /** Where the other items start. By default they keep their distance to the first shot. */
  rest?: number
}
/** Adds copies of items. `ids` are the new ones, in the order they were selected. */
export function pasteItems(p: Project, copied: Copied, { after, time, rest }: Place) {
  const own = copyCompounds(p, copied.from, copied.items.filter(isShot).map(({ clipId }) => clipId))
  p = own.project
  const groups = new Map<string, string>()
  const fresh = <T extends AnyItem>(item: T): T => {
    const { group } = item
    if (group && !groups.has(group)) groups.set(group, uid())
    return {
      ...item, id: uid(), locked: false, ...(group && { group: groups.get(group) }),
      ...(isShot(item) && { clipId: own.ids.get(item.clipId) ?? item.clipId }),
    }
  }
  const copies = new Map(copied.items.map((item) => [item.id, fresh(item)]))
  const all = [...copies.values()]
  const shift = (items: AnyItem[], by: number) => {
    for (const item of items) {
      const length = item.end - item.start
      item.start = Math.max(0, item.start + by)
      item.end = item.start + length
    }
  }
  const first = (items: AnyItem[]) => Math.min(...items.map(({ start }) => start))
  const shots = all.filter((item): item is Segment => isShot(item) && !item.track).sort((a, b) => a.start - b.start)
  const others = all.filter((item) => item.track)
  let { segments, tracks } = p
  let by = (rest ?? time) - first(others)
  let raised: Segment[] = []
  if (shots.length) {
    assertEditable(p)
    const start = first(shots)
    if (p.magnet) {
      const index = after ? segments.findIndex(({ id }) => id === after.id) : -1
      segments = arrange(p, segments.toSpliced(index < 0 ? segments.length : index + 1, 0, ...shots)).segments
      if (rest === undefined) by = segments.find(({ id }) => id === shots[0].id)!.start - start
    } else {
      shift(shots, time - start)
      if (rest === undefined) by = time - start
      raised = shots.filter((shot) => p.segments.some((other) => meets(shot, other)))
      segments = [...segments, ...shots.filter((shot) => !raised.includes(shot))].sort((a, b) => a.start - b.start)
    }
  }
  if (others.length) shift(others, by)

  // Items that shared a track stay together, and keep their order: each track goes above the last one.
  const present = allItems(p)
  const floors = new Map<TrackKind, string>()
  const put = (items: AnyItem[], kind: TrackKind, old?: string) => {
    const room = (track: Track) =>
      track.kind === kind && !track.locked &&
      ![...present, ...others, ...raised].some((other) => !items.includes(other) && other.track === track.id && items.some((item) => meets(item, other)))
    const own = tracks.findIndex((track) => track.id === old && track.kind === kind && !track.locked)
    const floor = tracks.findIndex(({ id }) => id === floors.get(kind))
    let target = own > floor && room(tracks[own]) ? tracks[own] : tracks.find((track, index) => index > Math.max(floor, own) && room(track))
    if (!target) {
      target = newTrack(kind)
      const below = Math.max(floor, own)
      tracks = tracks.toSpliced(below < 0 ? (old ? trackEnd(tracks, kind) : 1 + tracks.findIndex((track) => track.kind === 'main')) : below + 1, 0, target)
    }
    for (const item of items) item.track = target.id
    floors.set(kind, target.id)
  }
  if (raised.length) {
    raised = raised.map(({ transition: _, transitionDuration: __, ...shot }) => shot)
    put(raised, 'overlay')
  }
  const rows = new Map(copied.tracks.map((track) => [track.id, others.filter((item) => item.track === track.id)]))
  // Until it is placed, a copy must not take room on the track of its original.
  for (const item of others) item.track = ''
  for (const { id, kind } of copied.tracks) if (rows.get(id)!.length) put(rows.get(id)!, kind, id)

  const add = <T extends AnyItem>(list: T[] | undefined, items: AnyItem[]) => (items.length ? [...(list ?? []), ...(items as T[])] : list)
  const project = timed({
    ...p, tracks, segments, overlays: add(p.overlays, [...raised, ...others.filter(isShot)]),
    texts: add(p.texts, others.filter(isText)), audio: add(p.audio, others.filter(isAudio)),
  })
  if (own.ids.size) checkDepth(project)
  const added = new Map(allItems(project).map((item) => [item.id, item]))
  const ids = copied.items.map(({ id }) => copies.get(id)!.id)
  return { project, ids, start: Math.min(...(shots.length ? shots : others).map(({ id }) => added.get(id)!.start)) }
}
/** Copies right after the original shots. Other items go to the playhead. */
export function duplicateItems(p: Project, ids: string[], time: number) {
  const copied = copyItems(p, ids)
  const shots = copied.items.filter((item): item is Segment => isShot(item) && !item.track)
  const after = p.segments.findLast((shot) => shots.includes(shot))
  return pasteItems(p, copied, { after, time: after?.end ?? time, rest: time })
}

export const attributeGroups = {
  place: 'Position and size',
  opacity: 'Opacity and blend',
  colour: 'Color and filter',
  keyframes: 'Keyframes',
  sound: 'Sound',
  speed: 'Speed',
  style: 'Text style',
} as const
export type AttributeGroup = keyof typeof attributeGroups

const visualFields = {
  place: [
    'x', 'y', 'scale', 'scaleX', 'scaleY', 'linkScale', 'rotation', 'fit', 'mirrorX', 'mirrorY', 'cropLeft', 'cropTop', 'cropRight', 'cropBottom',
  ],
  opacity: ['opacity', 'blendMode'],
  colour: ['exposure', 'brightness', 'contrast', 'saturation', 'hue', 'filter', 'filterStrength'],
} satisfies Record<string, (keyof Visual)[]>
const styleFields = [
  'font', 'size', 'color', 'backplate', 'effect', 'outlineEnabled', 'outlineColor', 'outlineWidth', 'shadowEnabled', 'shadowColor',
  'shadowOpacity', 'shadowBlur', 'shadowDistance', 'shadowAngle', 'letterSpacing', 'lineSpacing', 'opacity', 'rotation', 'shiftX', 'shiftY',
  'position', 'align',
] as const satisfies (keyof TextCue)[]

/** What an item of this kind can have. A picture has no sound and no speed. */
function groupsOf(p: Project, item: AnyItem): AttributeGroup[] {
  if (isText(item)) return ['style']
  if (isAudio(item)) return ['sound', 'speed']
  const video = p.clips.find(({ id }) => id === item.clipId)?.kind !== 'image'
  return ['place', 'opacity', 'colour', 'keyframes', ...(video ? (['sound', 'speed'] as const) : [])]
}
/** What the copied item has and at least one of the others can take. */
export function sharedGroups(p: Project, from: AnyItem, ids: string[]): AttributeGroup[] {
  const wanted = new Set(ids)
  const taken = new Set(allItems(p).filter(({ id }) => wanted.has(id)).flatMap((item) => groupsOf(p, item)))
  return groupsOf(p, from).filter((group) => taken.has(group) && (group !== 'keyframes' || (isShot(from) && !!from.visualKeyframes?.length)))
}
/** The same fields as in the source. One that the source does not set is removed. */
function withFields<T extends object>(to: T, from: T, fields: readonly (keyof T)[]): T {
  const next = { ...to }
  for (const field of fields)
    if (from[field] === undefined) delete next[field]
    else next[field] = from[field]
  return next
}
export function pasteAttributes(p: Project, ids: string[], from: AnyItem, groups: AttributeGroup[]): Project {
  const picked = new Set(groups), wanted = new Set(ids)
  let next = p
  for (const target of allItems(p).filter(({ id }) => wanted.has(id))) {
    const can = new Set(groupsOf(p, target).filter((group) => picked.has(group)))
    if (can.has('speed') && !isText(from) && !isText(target)) {
      const old = isShot(target) ? speedOf(target) : (target.speed ?? 1), speed = isShot(from) ? speedOf(from) : (from.speed ?? 1)
      // The earlier shots may have moved this one already.
      const now = allItems(next).find(({ id }) => id === target.id) as Segment | AudioItem
      const patch = { speed, end: now.start + ((now.end - now.start) * old) / speed }
      if (speed !== old) next = isShot(now) ? patchShot(next, now, patch) : timed(updateItems(next, [now.id], () => ({ ...now, ...patch })))
    }
    next = updateItems(next, [target.id], (item) => {
      if (isText(item) && isText(from)) return can.has('style') ? withFields(item, from, styleFields) : item
      if (can.has('sound') && !isText(item) && !isText(from)) item = withFields<Segment | AudioItem>(item, from, ['mix'])
      if (!isShot(item) || !isShot(from)) return item
      const fields: (keyof Visual)[] = (['place', 'opacity', 'colour'] as const).flatMap((group) => (can.has(group) ? visualFields[group] : []))
      // The main track does not blend, so its shots neither give nor take a blend mode.
      const main = !item.track
      const visual = withFields(item.visual ?? {}, { ...from.visual, ...(!from.track && { blendMode: undefined }) }, fields.filter((field) => !(main && field === 'blendMode')))
      const visualKeyframes = can.has('keyframes') ? retimeVisualKeyframes(from, from.start, from.start + item.end - item.start) : item.visualKeyframes
      return { ...item, ...(fields.length && { visual }), visualKeyframes }
    })
  }
  return next
}
