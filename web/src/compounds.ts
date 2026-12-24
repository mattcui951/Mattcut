import type { AudioItem } from './audio'
import { arrange, followMain, patchShot, shortestShot, timed, withEnds, withoutFade } from './editing'
import { exportDimensions, type Clip, type Segment, type Track } from './model'
import { blank, clamp, uid, type Media, type Project, type Sequence, type SequenceInfo, type TimelineData } from './project'
import { speedOf } from './render-composition'
import { allItems, isAudio, isShot, isText, removeItems, type AnyItem } from './selection'
import { currentSequence, sequenceNameLimit, switchSequence, timelineData } from './sequences'
import { mainTrack, meets, newTrack, protect, settle, tolerance, trackEnd } from './tracks'

export const nestingLimit = 4
/** Why a command does not work on a compound shot. */
export const openToDo = 'Open the compound clip to do this.'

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
const insideOf = (p: { clips: Pick<Clip, 'id' | 'sequence'>[] }) => new Map(p.clips.flatMap(({ id, sequence }) => (sequence ? [[id, sequence] as const] : [])))

/** The compounds that some timelines need, also inside each other. */
function neededBy<T extends { id: string; timeline: Shots }>(roots: Shots[], all: T[], clips: Clip[]): T[] {
  const inside = insideOf({ clips }), byId = new Map(all.map((one) => [one.id, one])), needed = new Set<T>()
  const look = (timeline: Shots) => {
    for (const { clipId } of shotsOf(timeline)) {
      const next = byId.get(inside.get(clipId) ?? '')
      if (next) needed.add(next)
    }
  }
  roots.forEach(look)
  for (const { timeline } of needed) look(timeline)
  return [...needed]
}
/** The timelines of the compounds that a scene shows. */
export const innerTimelines = <T extends { id: string; timeline: Shots }>(scene: Shots & { clips: Clip[]; otherSequences?: T[] }) =>
  neededBy([scene], scene.otherSequences ?? [], scene.clips)
/** The normal timelines, the open one, and the compounds that they need. Others only wait for undo. */
function timelinesInUse(p: Project): Sequence[] {
  const all = timelines(p), open = currentSequence(p).id
  const roots = all.filter(({ id, compound }) => !compound || id === open)
  return [...new Set([...roots, ...neededBy(roots.map(({ timeline }) => timeline), all, p.clips)])]
}
/** The clips that the open timeline shows, also inside compounds. */
export const shownClips = (p: Project) => new Set([p, ...innerTimelines(p).map(({ timeline }) => timeline)].flatMap((timeline) => shotsOf(timeline).map(({ clipId }) => clipId)))
export const usedElsewhere = (p: Project, clipId: string) =>
  timelinesInUse(p).some(({ id, timeline }) => id !== currentSequence(p).id && shotsOf(timeline).some((shot) => shot.clipId === clipId))

/** How many compounds lie inside each other. Infinite when one contains itself. */
export function nesting(list: (Pick<SequenceInfo, 'id' | 'compound'> & { timeline: Shots })[], clips: Pick<Clip, 'id' | 'sequence'>[]): number {
  const inside = insideOf({ clips })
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

/** The settings that a new compound timeline takes over. */
const like = ({ ratio, resolution, fps, frameStep, stillSeconds, transition, magnet }: Project): Project =>
  ({ ...blank(), ratio, resolution, fps, frameStep, stillSeconds, transition, magnet })

/** Puts the selected items into a compound clip that takes their place. */
export function makeCompound(p: Project, ids: string[]): { project: Project; id: string } {
  const wanted = new Set(ids), items = allItems(p).filter(({ id }) => wanted.has(id))
  if (items.every(isAudio)) throw Error('Select at least one shot, overlay or text.')
  const shots = p.segments.filter(({ id }) => wanted.has(id)), first = p.segments.indexOf(shots[0])
  if (shots.some((shot, i) => p.segments[first + i] !== shot)) throw Error('Select shots that follow each other.')
  const start = shots[0]?.start ?? Math.min(...items.map((item) => item.start))
  const end = shots.at(-1)?.end ?? Math.max(...items.map((item) => item.end))
  if (items.some((item) => item.start < start - tolerance || item.end > end + tolerance))
    throw Error('The selected items must lie within the time of the selected shots.')

  const inside = <T extends AnyItem>(list: T[] | undefined) =>
    list?.filter(({ id }) => wanted.has(id)).map((item) => ({ ...item, start: Math.max(0, item.start - start), end: item.end - start }))
  const segments = inside(p.segments)!
  const { transition, transitionDuration } = shots[0] ?? {}
  if (segments[0]) segments[0] = { ...segments[0], transition: undefined, transitionDuration: undefined }
  const holding = new Set(items.map(({ track }) => track ?? 'main'))
  const timeline = timelineData(timed({
    ...like(p),
    magnet: p.magnet && segments.every((shot, i) => Math.abs(shot.start - (segments[i - 1]?.end ?? 0)) < tolerance),
    tracks: [...(holding.has('main') ? [] : [mainTrack()]), ...p.tracks.filter(({ id }) => holding.has(id))],
    segments, overlays: inside(p.overlays), texts: inside(p.texts), audio: inside(p.audio),
  }))
  const name = freeName(new Set(timelines(p).map((one) => one.name)), 'Compound')
  const sequence: Sequence = { id: uid(), name, playhead: 0, compound: true, timeline }
  const clip = compoundClip(uid(), sequence)
  const made: Segment = { id: uid(), clipId: clip.id, start, end: start + timeline.duration, offset: 0, locked: false }

  const others = <T extends AnyItem>(list: T[] | undefined) => (list?.some(({ id }) => wanted.has(id)) ? list.filter(({ id }) => !wanted.has(id)) : list)
  let overlays = others(p.overlays), { tracks } = p
  if (!shots.length) {
    const highest = tracks.findLast(({ id, kind }) => kind === 'overlay' && holding.has(id))
    const room = highest && !overlays?.some((other) => other.track === highest.id && meets(other, made))
    const track = room ? highest : newTrack('overlay')
    if (!room) tracks = tracks.toSpliced(highest ? tracks.indexOf(highest) + 1 : trackEnd(tracks, 'overlay'), 0, track)
    overlays = [...(overlays ?? []), { ...made, track: track.id }]
  }
  const project = timed({
    ...p, tracks, overlays, texts: others(p.texts), audio: others(p.audio),
    segments: shots.length ? p.segments.toSpliced(first, shots.length, { ...made, ...(transition && { transition }), ...(transitionDuration !== undefined && { transitionDuration }) }) : p.segments,
    clips: [...p.clips, clip], otherSequences: [...(p.otherSequences ?? []), sequence],
  })
  checkDepth(project)
  return { project, id: made.id }
}

/** The thumbnail of the first shot or overlay inside, for an angle on its own track. */
export function thumbOf(p: Project, { clipId, angle }: Pick<Segment, 'clipId' | 'angle'>): string {
  const clip = p.clips.find(({ id }) => id === clipId)
  if (clip?.kind !== 'compound') return clip?.thumb ?? ''
  const inside = timelines(p).find(({ id }) => id === clip.sequence)
  const shots = inside ? shotsOf(inside.timeline).filter(({ track }) => !angle || track === angle) : []
  const first = shots.reduce<Segment | undefined>((best, shot) => (!best || shot.start < best.start ? shot : best), undefined)
  return first ? thumbOf(p, first) : ''
}

/** Opens the timeline of a compound shot at the place that was under the playhead. */
export function openCompound(p: Project, shot: Segment, time: number): Project {
  const from = currentSequence(p), clip = p.clips.find(({ id }) => id === shot.clipId)!
  const next = switchSequence(p, clip.sequence!, time)
  const playhead = clamp(shot.offset + (clamp(time, shot.start, shot.end) - shot.start) * speedOf(shot), 0, next.duration)
  return { ...next, activeSequence: { ...currentSequence(next), playhead, path: [...(from.path ?? []), { sequence: from.id, shot: shot.id }] } }
}
/** Leaves a compound to where it was opened. The playhead goes to the same picture if the shot still shows it. */
export function leaveCompound(p: Project, time: number): { project: Project; shot?: Segment } {
  const path = currentSequence(p).path ?? [], way = path.at(-1)
  if (!way) return { project: outside(p) }
  const next = switchSequence(p, way.sequence, time), active = currentSequence(next)
  const shot = shotsOf(next).find(({ id }) => id === way.shot)
  const place = shot ? shot.start + (time - shot.offset) / speedOf(shot) : -1
  const playhead = shot && place >= shot.start - tolerance && place < shot.end ? place : active.playhead
  return { project: { ...next, activeSequence: { ...active, playhead: clamp(playhead, 0, next.duration), ...(path.length > 1 && { path: path.slice(0, -1) }) } }, shot }
}

/** Puts the items of a compound back in the place of a shot, cut to the part it showed. */
export function breakApart(p: Project, shotId: string): { project: Project; ids: string[]; notes: string[] } {
  const shot = shotsOf(p).find(({ id }) => id === shotId)!, clip = p.clips.find(({ id }) => id === shot.clipId)!
  const { timeline, multicam } = timelines(p).find(({ id }) => id === clip.sequence)!
  if (speedOf(shot) !== 1) throw Error('Set the speed of this compound clip to 1x first.')
  // Another shot may still show the compounds inside.
  const shared = usedElsewhere(p, clip.id) || shotsOf(p).some((other) => other !== shot && other.clipId === clip.id)
  const inner = shotsOf(timeline).map(({ clipId }) => clipId).filter((id) => isCompound(p, { clipId: id }))
  const own = shared ? copyCompounds(p, p, inner) : { project: p, ids: new Map<string, string>() }

  const { angle } = shot, by = shot.start - shot.offset, groups = new Map<string, string>()
  const wanted = angle && new Set([angle, multicam?.sound])
  const taken = <T extends AnyItem>(list: T[] = []) =>
    list.flatMap((old): T[] => {
      if (wanted && !wanted.has(old.track ?? 'main')) return []
      let item: T = { ...old, id: uid(), start: Math.max(0, old.start + by), end: old.end + by }
      const from = Math.max(item.start, shot.start), to = Math.min(item.end, shot.end)
      if (to - from < 0.001) return []
      if (from > item.start + tolerance) item = withoutFade(withEnds(p, item, from, item.end), 'fadeIn')
      if (to < item.end - tolerance) item = withoutFade(withEnds(p, item, item.start, to), 'fadeOut')
      if (old.group && !groups.has(old.group)) groups.set(old.group, uid())
      return [{
        ...item, ...(old.group && { group: groups.get(old.group) }), ...(shot.disabled && { disabled: true }),
        ...(isShot(item) && own.ids.has(item.clipId) && { clipId: own.ids.get(item.clipId) }),
        ...(angle && old.track === angle && angle !== multicam?.sound && { mix: { ...(old as Segment).mix, mute: true } }),
      }]
    })

  const base = timeline.tracks.find(({ kind }) => kind === 'main'), ids = new Map<string, string>()
  const fresh = (track: Track): Track => {
    const id = uid()
    ids.set(track.id, id)
    return { ...track, id }
  }
  // The camera with the sound goes below the one that is shown.
  const rows = timeline.tracks.filter(({ id, kind }) => kind !== 'main' && (!wanted || wanted.has(id))).sort((a, b) => (angle ? Number(a.id === angle) - Number(b.id === angle) : 0))
  const added = rows.map(fresh)
  let segments = taken(timeline.segments), lowered: Segment[] = []
  if (!shot.track) {
    segments = segments.map((one, i): Segment => {
      const first = !i && one.start < shot.start + tolerance
      return {
        ...one, ...(base?.locked && { locked: true }), ...(base?.hidden && { disabled: true }), ...(base?.muted && { mix: { ...one.mix, mute: true } }),
        transition: first ? shot.transition : (one.transition ?? (timeline.transition === p.transition ? undefined : timeline.transition)),
        transitionDuration: first ? shot.transitionDuration : one.transitionDuration,
      }
    })
  } else if (segments.length) {
    const track = { ...base, ...newTrack('overlay') }
    added.unshift(track)
    lowered = segments.map(({ transition: _, transitionDuration: __, ...one }) => ({ ...one, track: track.id }))
    segments = []
  }
  const placed = <T extends AnyItem>(list: T[] | undefined) => taken(list).map((item) => ({ ...item, track: ids.get(item.track!) }))
  const overlays = [...lowered, ...placed(timeline.overlays)], texts = placed(timeline.texts), audio = placed(timeline.audio)
  const { song } = timeline
  if (song?.file && !angle) {
    const { duration } = song.buffer
    const [music] = taken<AudioItem>([{ id: '', name: song.name, file: song.file, start: 0, end: Math.min(duration, timeline.duration), offset: 0, sourceDuration: duration, mix: timeline.musicMix }])
    if (music) {
      const track = newTrack('audio')
      added.push(track)
      audio.push({ ...music, track: track.id })
    }
  }

  const index = p.segments.indexOf(shot), at = p.tracks.findIndex(({ id }) => id === (shot.track ?? 'main'))
  const main = index < 0 ? p.segments : p.segments.toSpliced(index, 1, ...segments)
  const gaps = main.some((one, i) => Math.abs(one.start - (main[i - 1]?.end ?? 0)) > tolerance)
  const join = <T extends AnyItem>(list: T[] | undefined, more: T[]) => (more.length || list?.some(({ id }) => id === shotId) ? [...(list ?? []).filter(({ id }) => id !== shotId), ...more] : list)
  const project = timed({
    ...own.project, segments: main, tracks: p.tracks.toSpliced(at + 1, 0, ...added), magnet: p.magnet && !gaps,
    overlays: join(p.overlays, overlays), texts: join(p.texts, texts), audio: join(p.audio, audio),
  })
  const set = (settings: object | undefined) => Object.values(settings ?? {}).some((value) => value !== undefined)
  return {
    project, ids: [...audio, ...texts, ...overlays, ...segments].map(({ id }) => id),
    notes: [
      ...(p.magnet && gaps ? ['The main track magnet was turned off, because the clip has gaps.'] : []),
      ...(set(shot.visual) || shot.visualKeyframes?.length || set(shot.mix) ? ["The compound clip's own look and sound settings were removed."] : []),
    ],
  }
}

export const angleLimit = 9
const videos = (p: Project, items: AnyItem[]) => items.filter((item): item is Segment => isShot(item) && p.clips.some(({ id, kind }) => id === item.clipId && kind === 'video'))
export const canMulticam = (p: Project, items: AnyItem[]) => videos(p, items).length > 1
/** The angles of a new multicamera clip: by their start, then from the main track up. */
export function anglesOf(p: Project, items: AnyItem[]): Segment[] {
  const shots = videos(p, items), order = p.tracks.map(({ id }) => id), wanted = new Set(items), out = <T extends AnyItem>(list: T[] | undefined) => list?.filter((item) => !wanted.has(item))
  if (shots.length < items.length) throw Error('Select only videos for a multicamera clip.')
  if (shots.length > angleLimit) throw Error(`A multicamera clip can have up to ${angleLimit} angles.`)
  if (shots.some((shot) => speedOf(shot) !== 1)) throw Error('Set the speed of these items to 1x before syncing.')
  protect(p, { ...p, segments: out(p.segments)!, overlays: out(p.overlays) })
  const row = ({ track }: Segment) => (track ? order.indexOf(track) + 1 : 0)
  return shots.sort((a, b) => a.start - b.start || row(a) - row(b))
}
const placing = ['x', 'y', 'scale', 'scaleX', 'scaleY', 'rotation'] as const
/** The whole frame for an angle. Fit, crop, color and opacity stay. */
function filled({ visual, visualKeyframes, ...shot }: Segment): Segment {
  const look = { ...visual }
  for (const key of placing) delete look[key]
  const keys = visualKeyframes?.flatMap(({ time, opacity }) => (opacity === undefined ? [] : [{ time, opacity }]))
  return { ...shot, ...(Object.keys(look).length && { visual: look }), ...(keys?.length && { visualKeyframes: keys }) }
}
/** Puts several cameras into one multicamera clip. `lags` say where their files begin in the file of the first one. */
export function makeMulticam(p: Project, angles: Segment[], sound: string, lags: Map<string, number>): { project: Project; id: string } {
  const [reference] = angles, wanted = new Set(angles.map(({ id }) => id))
  const starts = angles.map(({ id, start, offset }) => (lags.has(id) ? reference.start - reference.offset + lags.get(id)! + offset : start))
  const zero = Math.min(...starts)
  const tracks = angles.map(() => newTrack('overlay'))
  const overlays = angles.map((angle, i): Segment => {
    const { transition: _, transitionDuration: __, group: ___, ...shot } = filled(angle), start = starts[i] - zero
    return { ...shot, track: tracks[i].id, start, end: start + angle.end - angle.start, ...(shot.mix?.mute && { mix: { ...shot.mix, mute: false } }) }
  })
  const timeline = timelineData(timed({ ...like(p), tracks: [mainTrack(), ...tracks], overlays }))
  const name = freeName(new Set(timelines(p).map((one) => one.name)), 'Multicam')
  const sequence: Sequence = { id: uid(), name, playhead: 0, compound: true, multicam: { sound: tracks[angles.findIndex(({ id }) => id === sound)].id }, timeline }
  const clip = compoundClip(uid(), sequence)

  const first = p.segments.find(({ id }) => wanted.has(id)), { start } = first ?? reference
  // Linked items stay with a shot that keeps its id. A template would fill its own shots again.
  const id = first && !first.id.startsWith('template:') ? first.id : uid()
  const made: Segment = {
    id, clipId: clip.id, start, end: start + timeline.duration, offset: 0, locked: false, angle: tracks[0].id,
    ...(first?.transition && { transition: first.transition }), ...(first?.transitionDuration !== undefined && { transitionDuration: first.transitionDuration }),
  }
  const others = p.segments.filter((shot) => !wanted.has(shot.id)), above = p.overlays?.filter((shot) => !wanted.has(shot.id))
  const next: Project = { ...p, clips: [...p.clips, clip], otherSequences: [...(p.otherSequences ?? []), sequence], overlays: above }
  const raise = (track: string | undefined, list = next.tracks) => {
    const { transition: _, transitionDuration: __, ...shot } = made
    return timed({ ...next, tracks: list, segments: others, overlays: [...(above ?? []), { ...shot, track }] })
  }
  let project: Project
  if (!first) project = raise(reference.track)
  else if (p.magnet || !others.some((shot) => meets(shot, made))) {
    const before = p.segments.indexOf(first)
    project = arrange(next, others.toSpliced(before, 0, made))
  } else {
    // As with a paste, a clip without room on the main track goes above it.
    const room = p.tracks.find(({ id, kind, locked }) => kind === 'overlay' && !locked && !above?.some((shot) => shot.track === id && meets(shot, made)))
    const track = room ?? newTrack('overlay')
    project = raise(track.id, room ? p.tracks : p.tracks.toSpliced(p.tracks.findIndex(({ kind }) => kind === 'main') + 1, 0, track))
  }
  checkDepth(project)
  return { project, id }
}
