import { blank, clamp, uid, type Project, type Sequence, type TimelineData } from './project'

export const sequenceNameLimit = 80

export function currentSequence(p: Project) {
  return p.activeSequence ?? { id: 'main', name: 'Timeline 1', playhead: 0, index: 0 }
}

export function sequenceList(p: Project) {
  const { index, ...active } = currentSequence(p)
  const entries = (p.otherSequences ?? []).map(({ id, name }) => ({ id, name }))
  entries.splice(index, 0, active)
  return entries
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

function snapshot(p: Project, time: number) {
  const { index, ...info } = currentSequence(withSequenceTime(p, time))
  const sequences = [...(p.otherSequences ?? [])]
  sequences.splice(index, 0, { ...info, timeline: timelineData(p) })
  return sequences
}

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
  const all = snapshot(p, time)
  const source = all[currentSequence(p).index]
  const { song, audio, ...edits } = source.timeline
  all.push({
    id: uid(),
    name: validName(name),
    playhead: source.playhead,
    timeline: {
      ...structuredClone(edits),
      song,
      audio: audio?.map((track) => ({ ...track, mix: track.mix && { ...track.mix } })),
    },
  })
  return openSequence(p, all, all.length - 1)
}

export function deleteSequence(p: Project): Project {
  if (!p.otherSequences?.length) return p
  const index = currentSequence(p).index
  return openSequence(p, [...p.otherSequences], Math.max(0, index - 1))
}

export function usesClipInOtherSequence(p: Project, id: string): boolean {
  return (
    p.otherSequences?.some(
      ({ timeline }) =>
        timeline.segments.some(({ clipId }) => clipId === id) ||
        timeline.overlays?.some(({ clipId }) => clipId === id),
    ) ?? false
  )
}
