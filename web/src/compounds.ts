import { followMain, patchShot, shortestShot, timed } from './editing'
import { exportDimensions, type Clip, type Segment } from './model'
import { uid, type Media, type Project, type Sequence, type SequenceInfo, type TimelineData } from './project'
import { speedOf } from './render-composition'
import { removeItems } from './selection'
import { currentSequence, sequenceNameLimit, switchSequence, timelineData } from './sequences'
import { protect, settle, tolerance } from './tracks'

export const nestingLimit = 4

type Shots = Pick<TimelineData, 'segments' | 'overlays'>
export const shotsOf = ({ segments, overlays }: Shots): Segment[] => [...segments, ...(overlays ?? [])]
/** The clips that have a file: all but the compound clips. */
export const footage = <C extends Clip>({ clips }: { clips: C[] }) => clips.filter(({ kind }) => kind !== 'compound')
export const isCompound = (p: Pick<Project, 'clips'>, shot: Pick<Segment, 'clipId'>) => p.clips.some(({ id, kind }) => id === shot.clipId && kind === 'compound')

/** Every timeline in the saved order, with the open one. */
export function timelines(p: Project): Sequence[] {
  const { index, path: _, ...active } = currentSequence(p)
  return (p.otherSequences ?? []).toSpliced(index, 0, { ...active, timeline: timelineData(p) })
}
const insideOf = (p: Pick<Project, 'clips'>) => new Map(p.clips.flatMap(({ id, sequence }) => (sequence ? [[id, sequence] as const] : [])))

/** The normal timelines, the open one, and the compounds that they need. Others only wait for undo. With `only`, just the open one and what it needs. */
function timelinesInUse(p: Project, only = false): Sequence[] {
  const all = timelines(p), inside = insideOf(p)
  const byId = new Map(all.map((one) => [one.id, one]))
  const used = new Set(all.filter(({ id, compound }) => (!compound && !only) || id === currentSequence(p).id))
  for (const { timeline } of used)
    for (const { clipId } of shotsOf(timeline)) {
      const next = byId.get(inside.get(clipId) ?? '')
      if (next) used.add(next)
    }
  return [...used]
}
/** The clips on the timelines in use. With `only`, those that the open one shows, also inside compounds. */
export const usedClips = (p: Project, only = false) => new Set(timelinesInUse(p, only).flatMap(({ timeline }) => shotsOf(timeline).map(({ clipId }) => clipId)))
export const usedElsewhere = (p: Project, clipId: string) =>
  timelinesInUse(p).some(({ id, timeline }) => id !== currentSequence(p).id && shotsOf(timeline).some((shot) => shot.clipId === clipId))

/** How many compounds lie inside each other. Infinite when one contains itself. */
export function nesting(list: (Pick<SequenceInfo, 'id' | 'compound'> & { timeline: Shots })[], clips: Pick<Clip, 'id' | 'sequence'>[]): number {
  const inside = insideOf({ clips: clips as Media[] })
  const byId = new Map(list.map((one) => [one.id, one])), known = new Map<string, number>()
  const depth = (id: string): number => {
    const done = known.get(id), one = byId.get(id)
    if (done !== undefined || !one) return done ?? 0
    known.set(id, Infinity)
    const children = new Set(shotsOf(one.timeline).flatMap(({ clipId }) => inside.get(clipId) ?? []))
    const value = Math.max(0, ...[...children].map(depth)) + (one.compound ? 1 : 0)
    known.set(id, value)
    return value
  }
  return Math.max(0, ...list.map(({ id }) => depth(id)))
}
export function checkDepth(p: Project) {
  if (nesting(timelinesInUse(p), p.clips) > nestingLimit) throw Error(`Compound clips can be nested up to ${nestingLimit} levels.`)
}

/** The size and length that the clip of a compound timeline has. */
export const compoundClip = (id: string, { id: sequence, name, timeline }: Pick<Sequence, 'id' | 'name' | 'timeline'>): Media => ({
  id, kind: 'compound', sequence, name, duration: timeline.duration, url: '', thumb: '', ...exportDimensions(timeline.ratio, timeline.resolution ?? 720),
})

/** The project on its outer timeline when a compound is open. */
export function outside(p: Project): Project {
  const active = currentSequence(p)
  if (!active.compound) return p
  const normal = timelines(p).filter(({ compound }) => !compound)
  const showing = () =>
    normal.find((one) =>
      timelinesInUse({ ...p, ...one.timeline, activeSequence: undefined, otherSequences: timelines(p).filter((other) => other.compound) }).some(({ id }) => id === active.id))
  const outer = normal.find(({ id }) => id === active.path?.[0].sequence) ?? showing() ?? normal[0]
  return outer ? switchSequence(p, outer.id, active.playhead) : p
}
/** The project as it opens: outside of every compound, and without those that nothing uses. */
export function opened(project: Project): Project {
  const p = outside(project)
  const used = new Set(timelinesInUse(p).map(({ id }) => id)), all = timelines(p)
  if (all.every(({ id }) => used.has(id)) && p.clips.every(({ sequence }) => !sequence || used.has(sequence))) return p
  const active = currentSequence(p)
  return {
    ...p,
    clips: p.clips.filter(({ sequence }) => !sequence || used.has(sequence)),
    activeSequence: { ...active, index: all.filter(({ id }) => used.has(id)).findIndex(({ id }) => id === active.id) },
    otherSequences: p.otherSequences?.filter(({ id }) => used.has(id)),
  }
}

/** The lowest free number, as in "Compound 2". */
export function freeName(names: Set<string>, base: 'Compound' | 'Multicam') {
  let number = 1
  while (names.has(`${base} ${number}`)) number++
  return `${base} ${number}`
}
function copyName(names: Set<string>, name: string) {
  const base = /^(Compound|Multicam) \d+$/.exec(name)?.[1]
  if (base) return freeName(names, base as 'Compound' | 'Multicam')
  for (let number = 1; ; number++) {
    const end = ' copy' + (number > 1 ? ' ' + number : ''), next = name.slice(0, sequenceNameLimit - end.length) + end
    if (!names.has(next)) return next
  }
}

/** Gives the project its own copies of the compounds of another state of it. `ids` leads from the old clips to the new ones. */
export function copyCompounds(p: Project, from: Project, clipIds: Iterable<string>): { project: Project; ids: Map<string, string> } {
  const ids = new Map<string, string>(), clips: Media[] = [], added: Sequence[] = []
  const sources = new Map(timelines(from).map((one) => [one.id, one])), old = new Map(from.clips.map((clip) => [clip.id, clip]))
  const here = new Set(p.clips.map(({ id }) => id)), names = new Set(timelines(p).map(({ name }) => name))
  const copy = (clipId: string): string => {
    const done = ids.get(clipId), source = sources.get(old.get(clipId)?.sequence ?? '')
    if (done) return done
    if (!source) {
      if (!here.has(clipId)) throw Error('The copied source is no longer in this project.')
      return clipId
    }
    const id = uid(), own = uid(), name = copyName(names, source.name)
    ids.set(clipId, id)
    names.add(name)
    const change = (shot: Segment) => ({ ...shot, clipId: copy(shot.clipId) })
    const timeline = { ...source.timeline, segments: source.timeline.segments.map(change), overlays: source.timeline.overlays?.map(change) }
    const sequence = { ...source, id: own, name, timeline }
    added.push(sequence)
    clips.push(compoundClip(id, sequence))
    return id
  }
  for (const id of new Set(clipIds)) copy(id)
  return { project: added.length ? { ...p, clips: [...p.clips, ...clips], otherSequences: [...(p.otherSequences ?? []), ...added] } : p, ids }
}

/** Fits the shots of a compound to its new length: those that showed all of it still do, others stop at its end. */
function fitShots(p: Project, clipId: string, old: number, length: number) {
  let next = p
  const gone: string[] = []
  for (const { id } of shotsOf(p).filter((shot) => shot.clipId === clipId)) {
    const shot = shotsOf(next).find((one) => one.id === id)!
    const speed = speedOf(shot), last = shot.offset + (shot.end - shot.start) * speed
    const whole = shot.offset < tolerance && Math.abs(last - old) < tolerance
    if (!whole && last <= length + tolerance) continue
    const left = (length - shot.offset) / speed
    if (left < shortestShot) gone.push(id)
    else next = patchShot(next, shot, { end: shot.start + left })
  }
  if (gone.length) next = removeItems(next, gone)
  const { project, removed } = followMain(p, next)
  protect(p, project)
  return { project: timed(settle(p, project)), removed }
}

/** After an edit inside a compound: its clip takes the new length, size and name, and so do the shots that use it. */
export function followCompound(previous: Project, next: Project): { project: Project; removed: number } {
  const active = currentSequence(next)
  if (!active.compound) return { project: next, removed: 0 }
  if (active.multicam) {
    const tracks = new Set(next.tracks.map(({ id }) => id))
    const lost = new Set(previous.tracks.filter(({ id }) => !tracks.has(id)).map(({ id }) => id))
    const own = next.clips.find(({ sequence }) => sequence === active.id)?.id
    if (lost.has(active.multicam.sound) || (lost.size && timelinesInUse(next).some(({ timeline }) => shotsOf(timeline).some((shot) => shot.clipId === own && lost.has(shot.angle!)))))
      throw Error('This angle is used on the timeline.')
  }
  let project = next, removed = 0
  const queue = [active.id]
  for (const id of queue) {
    const sequence = timelines(project).find((one) => one.id === id)!
    const clip = project.clips.find((one) => one.sequence === id)
    if (!clip) continue
    const now = compoundClip(clip.id, sequence)
    if ((['name', 'duration', 'width', 'height'] as const).every((key) => now[key] === clip[key])) continue
    const clips = project.clips.map((one) => (one === clip ? now : one))
    project = { ...project, clips }
    if (now.duration === clip.duration) continue
    for (const one of timelinesInUse(project)) {
      if (one.id === active.id || !shotsOf(one.timeline).some(({ clipId }) => clipId === clip.id)) continue
      const fitted = fitShots({ ...project, ...one.timeline }, clip.id, clip.duration, now.duration)
      removed += fitted.removed
      const timeline = timelineData(fitted.project)
      project = { ...project, otherSequences: project.otherSequences!.map((other) => (other.id === one.id ? { ...other, timeline } : other)) }
      if (one.compound) queue.push(one.id)
    }
  }
  return { project, removed }
}
