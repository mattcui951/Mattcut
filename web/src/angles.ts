import { shotsOf, timelines } from './compounds'
import { shortest, withEnds, withoutFade } from './editing'
import type { Segment } from './model'
import { uid, type Project } from './project'
import { speedOf } from './render-composition'
import { updateItems } from './selection'
import { same, tolerance } from './tracks'

export type Angle = { id: string; name: string }
const innerOf = (p: Project, { clipId }: Pick<Segment, 'clipId'>) => {
  const sequence = p.clips.find(({ id }) => id === clipId)?.sequence
  return sequence === undefined ? undefined : timelines(p).find(({ id }) => id === sequence)
}
/** Whether a shot on some timeline shows an angle. */
export const hasMulticam = (p: Project) => timelines(p).some(({ timeline }) => shotsOf(timeline).some(({ angle }) => angle))
/** The cameras of a multicamera shot, with the name of their first file. */
export function angleList(p: Project, shot: Segment): Angle[] {
  const inner = innerOf(p, shot)
  return (inner?.timeline.tracks ?? []).filter(({ kind }) => kind === 'overlay').map(({ id }) => {
    const first = inner!.timeline.overlays?.filter(({ track }) => track === id).reduce((a, b) => (b.start < a.start ? b : a))
    return { id, name: p.clips.find((clip) => clip.id === first?.clipId)?.name ?? '' }
  })
}
export const soundOf = (p: Project, shot: Segment) => innerOf(p, shot)?.multicam?.sound
/** Chooses the camera whose sound the whole multicamera clip has. */
export function setSound(p: Project, shot: Segment, sound: string): Project {
  const id = innerOf(p, shot)?.id
  return { ...p, otherSequences: p.otherSequences?.map((one) => (one.id === id ? { ...one, multicam: { sound } } : one)) }
}

const row = (p: Project, track?: string) => (track ? (p.overlays ?? []).filter((shot) => shot.track === track) : p.segments)
/** The multicamera shot at a time: on the track of the selected one, else on the main track. */
export function multicamAt(p: Project, selected: Segment | undefined, time: number): Segment | undefined {
  const at = (shots: Segment[]) => shots.find(({ angle, start, end }) => angle && time >= start - tolerance && time < end - tolerance)
  const above = selected?.track && selected.angle && at(row(p, selected.track))
  if (above) return above
  const last = p.segments.at(-1)
  // At the very end the preview still shows the last picture.
  return at(p.segments) ?? (last?.angle && time < last.end + tolerance && time >= last.start ? last : undefined)
}

/** Joins the parts of one multicamera clip that run on in the same way with the same angle, where a switch touched one of them. */
function join(p: Project, touched: Set<string>, track?: string): Project {
  const settings = ({ mix, ...shot }: Segment) =>
    ({ ...shot, id: 0, start: 0, end: 0, offset: 0, transition: 0, transitionDuration: 0, speed: speedOf(shot as Segment), disabled: !!shot.disabled, volume: mix?.volume ?? 1, mute: !!mix?.mute })
  const joined = new Map<string, Segment>(), gone = new Set<string>()
  let left: Segment | undefined
  for (const shot of row(p, track).toSorted((a, b) => a.start - b.start)) {
    const before = left
    left = shot
    if (!before || !shot.angle || (!touched.has(before.id) && !touched.has(shot.id))) continue
    const goesOn = Math.abs(before.end - shot.start) < tolerance && Math.abs(before.offset + (before.end - before.start) * speedOf(before) - shot.offset) < tolerance
    // shortcut: parts with keyframes stay apart, join their keys when someone misses it
    if (!goesOn || before.visualKeyframes?.length || shot.visualKeyframes?.length || before.mix?.fadeOut || shot.mix?.fadeIn) continue
    if ((shot.transition ?? p.transition) !== 'cut' || !same(settings(before), settings(shot))) continue
    left = { ...before, end: shot.end, ...(shot.mix?.fadeOut && { mix: { ...before.mix, fadeOut: shot.mix.fadeOut } }) }
    joined.set(before.id, left)
    gone.add(shot.id)
    touched.add(before.id)
  }
  if (!gone.size) return p
  const update = (shots: Segment[]) => shots.flatMap((shot) => (gone.has(shot.id) ? [] : [joined.get(shot.id) ?? shot]))
  return track ? { ...p, overlays: update(p.overlays!) } : { ...p, segments: update(p.segments) }
}

/** Changes the angle of a whole part. */
export function setAngle(p: Project, shot: Segment, angle: string): Project {
  if (shot.angle === angle) return p
  return join(updateItems(p, [shot.id], (item) => ({ ...item, angle })), new Set([shot.id]), shot.track)
}

/** During playback: from this time on, a multicamera clip on this track shows another angle. */
export type Switch = { time: number; clipId: string; track?: string; angle: string }
/** Cuts the parts of the clips where the switches begin and end. The last one ends at `end`. */
export function applySwitches(p: Project, switches: Switch[], end: number): Project {
  let next = p
  switches.forEach(({ time, clipId, track, angle }, i) => {
    const to = switches[i + 1]?.time ?? end, touched = new Set<string>()
    const cut = (shots: Segment[]) =>
      shots.flatMap((shot): Segment[] => {
        if (shot.clipId !== clipId || !shot.angle || (track && shot.track !== track)) return [shot]
        // No part gets shorter than after a split.
        const a = time - shot.start < shortest - 1e-9 ? shot.start : time, b = shot.end - to < shortest - 1e-9 ? shot.end : to
        if (b - a < shortest - 1e-9) return [shot]
        const parts: Segment[] = []
        const take = (from: number, until: number, change?: Partial<Segment>) => {
          let part = withEnds(next, shot, from, until)
          if (from > shot.start) part = withoutFade({ ...part, id: uid(), transition: 'cut', transitionDuration: undefined }, 'fadeIn')
          if (until < shot.end) part = withoutFade(part, 'fadeOut')
          parts.push({ ...part, ...change })
        }
        if (a > shot.start) take(shot.start, a)
        take(a, b, { angle })
        touched.add(parts.at(-1)!.id)
        if (b < shot.end) take(b, shot.end)
        return parts
      })
    next = track ? { ...next, overlays: cut(next.overlays ?? []) } : { ...next, segments: cut(next.segments) }
    next = join(next, touched, track)
  })
  return next
}
