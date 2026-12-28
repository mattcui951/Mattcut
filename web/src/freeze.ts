import { assertEditable, followMain, timed } from './editing'
import { canSplit, splitItem } from './items'
import { pictureAt, type Segment } from './model'
import { atTime, uid, type Media, type Project } from './project'
import { loopTime, resolveVisual, speedOf } from './render-composition'
import { allItems, updateItems, type AnyItem } from './selection'
import { isLocked, tolerance } from './tracks'

export const freezeSeconds = 3

/** The shot a command works on: the selected one under the playhead, else the one of the main track there. Only videos count. */
export function videoUnder(p: Project, selected: Segment | undefined, time: number): Segment | undefined {
  const isVideo = (shot: Segment) => p.clips.some((clip) => clip.id === shot.clipId && clip.kind === 'video')
  if (selected && isVideo(selected) && time >= selected.start && time < selected.end) return selected
  const shot = atTime(p.segments, time)
  // At the very end the preview still shows the last picture.
  return shot && time >= shot.start && time < shot.end + tolerance && isVideo(shot) ? shot : undefined
}

/** Where in its file a shot is at a time of the timeline. */
export function sourceTime(clip: Pick<Media, 'duration'>, shot: Segment, time: number) {
  const local = Math.min(time, shot.end - 0.001) - shot.start
  return loopTime(Math.max(0, shot.offset + local * speedOf(shot)), clip.duration)
}

/** The name of the picture, with the time of the playhead in minutes, seconds and frames. */
export function freezeName(source: string, time: number, fps: number) {
  const frame = pictureAt(fps, time), seconds = Math.floor(frame / fps)
  const two = (value: number) => String(value).padStart(2, '0')
  return `${source.replace(/\.[^.]+$/, '')} frame ${Math.floor(seconds / 60)}-${two(seconds % 60)}-${two(frame % fps)}.png`
}

/** Puts a still with the look of the shot at the playhead. What comes later on the track makes room. */
export function freeze(p: Project, shot: Segment, time: number, still: Media): { project: Project; id: string } {
  assertEditable(p, shot)
  if (isLocked(p, shot)) throw Error('Unlock the track first.')
  const inside = canSplit(shot, time)
  const at = inside ? time : time - shot.start < shot.end - time ? shot.start : shot.end
  const split = inside ? splitItem(p, shot, time).project : p
  const local = Math.min(time, shot.end) - shot.start
  const picture: Segment = {
    id: uid(), clipId: still.id, start: at, end: at + freezeSeconds, offset: 0, locked: false, transition: 'cut',
    visual: resolveVisual(shot.visual, shot.visualKeyframes, local),
    ...(shot.track && { track: shot.track }), ...(shot.group && { group: shot.group }),
  }
  const later = allItems(split).filter((item) => (item.track ?? '') === (shot.track ?? '') && item.start >= at - tolerance).map(({ id }) => id)
  const moved = updateItems(split, later, <T extends AnyItem>(item: T) => ({ ...item, start: item.start + freezeSeconds, end: item.end + freezeSeconds }))
  const next = { ...moved, clips: [...p.clips, still] }
  if (shot.track) return { project: timed({ ...next, overlays: [...next.overlays!, picture] }), id: picture.id }
  const segments = [...next.segments, picture].sort((a, b) => a.start - b.start)
  return { project: followMain(split, timed({ ...next, segments })).project, id: picture.id }
}
