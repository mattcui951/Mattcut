import { canSplit, splitItem } from './items'
import type { Clip, Segment } from './model'
import type { Project } from './project'
import { speedOf } from './render-composition'
import type { FrameScore } from './scene-score'
import { tolerance } from './tracks'

/** How many times the score of a cut must stand above its neighbours. */
export const sensitivities = { low: 4, medium: 3, high: 2 }
export type Sensitivity = keyof typeof sensitivities
const leastScore = 15
const shortestScene = 0.5

/** The times of the frames that begin a new scene: clearly different, and much more so than the frames around them. */
export function findCuts(frames: FrameScore[], sensitivity: Sensitivity): number[] {
  const cuts: number[] = []
  frames.forEach(({ time, score }, i) => {
    if (score === undefined || score < leastScore || time - (cuts.at(-1) ?? -Infinity) < shortestScene - tolerance) return
    const around = [i - 2, i - 1, i + 1, i + 2].flatMap((at) => frames[at]?.score ?? [])
    const mean = around.reduce((sum, one) => sum + one, 0) / (around.length || 1)
    if (score >= sensitivities[sensitivity] * mean) cuts.push(time)
  })
  return cuts
}

/** The part of its file that a shot shows. A shot that repeats shows all of it. */
export function usedRange(clip: Pick<Clip, 'duration'>, shot: Segment): [number, number] {
  const end = shot.offset + (shot.end - shot.start) * speedOf(shot)
  return end > clip.duration + tolerance ? [0, clip.duration] : [shot.offset, end]
}

/** Cuts a shot where these times of its file are seen, in every pass of a loop. The first part keeps the id. */
export function splitAtScenes(p: Project, shot: Segment, cuts: number[]): Project {
  const { duration } = p.clips.find(({ id }) => id === shot.clipId)!, speed = speedOf(shot)
  const places = []
  const length = (shot.end - shot.start) * speed
  for (let pass = 0; pass <= shot.offset + length; pass += duration)
    for (const cut of cuts) places.push({ cut, time: shot.start + (pass + cut - shot.offset) / speed })
  let project = p, part = shot
  for (const { cut, time } of places) {
    if (!canSplit(part, time)) continue
    const split = splitItem(project, part, time)
    // Exactly the first frame of the scene, without the rounding of the way there.
    const right = { ...split.right, offset: cut }
    const put = (list: Segment[]) => (list.includes(split.right) ? list.map((item) => (item === split.right ? right : item)) : list)
    project = { ...split.project, segments: put(split.project.segments), overlays: split.project.overlays && put(split.project.overlays) }
    part = right
  }
  return project
}
