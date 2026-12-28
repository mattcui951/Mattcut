import { copyCompounds, shotsOf, timelines, usedElsewhere } from './compounds'
import { snapPoints } from './items'
import { pictureAt, type Segment } from './model'
import { blank, clamp, uid, type Project, type Sequence, type TimelineData } from './project'

export const sequenceNameLimit = 80

export function currentSequence(p: Pick<Project, 'activeSequence'>) {
  return p.activeSequence ?? { id: 'main', name: 'Timeline 1', playhead: 0, index: 0 }
}

/** The timelines to switch between. Compounds are opened from their shots. */
export function sequenceList(p: Project) {
  return timelines(p).filter(({ compound }) => !compound).map(({ id, name }) => ({ id, name }))
}

export function timelineData(p: TimelineData): TimelineData {
  const {
    segments,
    overlays,
    texts,
    audio,
    song,
    musicMix,
    beats,
    markers,
    markerDetails,
    stillSeconds,
    frameStep,
    guides,
    tracks,
    magnet,
    follow,
    duration,
    ratio,
    fps,
    resolution,
    background,
    canvasFill,
    transition,
    zoom,
    options,
    emphasis,
  } = p
  return {
    segments,
    overlays,
    texts,
    audio,
    song,
    musicMix,
    beats,
    markers,
    markerDetails,
    stillSeconds,
    frameStep,
    guides,
    tracks,
    magnet,
    follow,
    duration,
    ratio,
    fps,
    resolution,
    background,
    canvasFill,
    transition,
    zoom,
    options,
    emphasis,
  }
}

export function withSequenceTime(p: Project, time: number): Project {
  const sequence = currentSequence(p)
  const playhead = clamp(Number.isFinite(time) ? time : 0, 0, p.duration)
  return sequence.playhead === playhead ? p : { ...p, activeSequence: { ...sequence, playhead } }
}

/** Where the buttons for the previous and the next keyframe go. */
export const keyframeTime = ({ start, end }: Pick<Segment, 'start' | 'end'>, key: { time: number }) => Math.min(start + key.time, end - 0.001)

/**
 * Where the playhead rests: exactly on the point of the project that the time aims at, the later one of two that close,
 * else on the whole frame. Points are what snapping leads to, the keyframes of the shots, and the end.
 */
export function restAt(p: Project, time: number): number {
  const fps = p.fps ?? 30
  const keys = shotsOf(p).flatMap((shot) => shot.visualKeyframes?.map((key) => keyframeTime(shot, key)) ?? [])
  const points = [...snapPoints(p, [], 0), ...keys, p.duration]
  const pointAt = (at: number) => {
    const close = points.filter((point) => Math.abs(point - at) <= 1e-6)
    return close.length ? Math.max(...close) : undefined
  }
  // A frame that a point lies on is that point, so that resting twice changes nothing.
  const frame = pictureAt(fps, time) / fps
  return clamp(pointAt(time) ?? pointAt(frame) ?? frame, 0, p.duration)
}
/** The time some frames on or back. It counts frames, so that steps never add up an error. */
export const stepFrom = (fps: number, time: number, frames: number) =>
  ((frames > 0 ? pictureAt(fps, time) : Math.ceil((time - 2e-6) * fps)) + frames) / fps

const snapshot = (p: Project, time: number) => timelines(withSequenceTime(p, time))

function openSequence(p: Project, sequences: Sequence[], index: number): Project {
  const [active] = sequences.splice(index, 1)
  const { timeline, ...info } = active
  return { ...p, ...timeline, activeSequence: { ...info, index }, otherSequences: sequences }
}

export function switchSequence(p: Project, id: string, time: number): Project {
  if (currentSequence(p).id === id) return p
  const all = snapshot(p, time)
  const index = all.findIndex((sequence) => sequence.id === id)
  return index < 0 ? p : openSequence(p, all, index)
}

export function nextSequenceName(p: Project) {
  const names = new Set(sequenceList(p).map(({ name }) => name))
  let number = 2
  while (names.has('Timeline ' + number)) number++
  return 'Timeline ' + number
}

function validName(value: string) {
  const name = value.trim()
  if (!name || name.length > sequenceNameLimit) {
    throw Error('Enter a timeline name up to ' + sequenceNameLimit + ' characters.')
  }
  return name
}

export function createSequence(p: Project, name: string, time: number): Project {
  const all = snapshot(p, time)
  all.push({
    id: uid(),
    name: validName(name),
    playhead: 0,
    timeline: timelineData({
      ...blank(),
      ratio: p.ratio,
      fps: p.fps,
      resolution: p.resolution,
      frameStep: p.frameStep,
      stillSeconds: p.stillSeconds,
    }),
  })
  return openSequence(p, all, all.length - 1)
}

export function renameSequence(p: Project, name: string): Project {
  const active = currentSequence(p)
  const updated = validName(name)
  return active.name === updated ? p : { ...p, activeSequence: { ...active, name: updated } }
}

export function duplicateSequence(p: Project, name: string, time: number): Project {
  const { project, ids } = copyCompounds(p, p, shotsOf(p).map(({ clipId }) => clipId))
  const all = snapshot(project, time)
  const source = all[currentSequence(p).index]
  const { song, audio, ...edits } = source.timeline
  const own = (shot: Segment) => ({ ...shot, clipId: ids.get(shot.clipId) ?? shot.clipId })
  all.push({
    id: uid(),
    name: validName(name),
    playhead: source.playhead,
    timeline: {
      ...structuredClone({ ...edits, segments: edits.segments.map(own), overlays: edits.overlays?.map(own) }),
      song,
      audio: audio?.map((track) => ({ ...track, mix: track.mix && { ...track.mix } })),
    },
  })
  return openSequence(project, all, all.length - 1)
}

export function deleteSequence(p: Project): Project {
  const others = p.otherSequences ?? [], normal = others.flatMap(({ compound }, i) => (compound ? [] : [i]))
  if (!normal.length) return p
  return openSequence(p, [...others], normal.findLast((i) => i < currentSequence(p).index) ?? normal[0])
}

export function usesClipInOtherSequence(p: Project, id: string): boolean {
  return usedElsewhere(p, id)
}
