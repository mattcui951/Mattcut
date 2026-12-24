import { atTime, clamp, uid, type Project } from './project'
import { visualChannels, type Segment, type VisualKeyframe } from './model'
import { sampleVisualChannel, speedOf } from './render-composition'
import { allItems, isAudio, isShot, isText, type AnyItem } from './selection'
import { isLocked, mainLocked, meets, newTrack, tolerance } from './tracks'

export const shortest = 0.06

export function retimeVisualKeyframes(
  segment: Segment,
  nextStart: number,
  nextEnd: number,
  rate = 1,
): VisualKeyframe[] | undefined {
  const keys = segment.visualKeyframes
  if (!keys?.length) return keys
  const start = nextStart - segment.start
  const duration = nextEnd - nextStart
  if (start === 0 && Math.abs(duration - (segment.end - segment.start)) < 1e-7 && rate === 1) return keys
  const end = start + duration * rate
  const resized = new Map<number, VisualKeyframe>()
  const at = (local: number) => {
    const time = clamp((local - start) / rate, 0, duration)
    let key = resized.get(time)
    if (!key) {
      key = { time }
      resized.set(time, key)
    }
    return key
  }
  for (const channel of visualChannels) {
    const track = keys.filter((key) => Number.isFinite(key[channel]))
    if (!track.length) continue
    const retained = track.filter(({ time }) => time >= start && time <= end)
    for (const key of retained) at(key.time)[channel] = key[channel]
    // Preserve interpolation at a cut through a keyframed interval.
    if (
      !retained.length ||
      (track.some(({ time }) => time < start) && !retained.some(({ time }) => time === start))
    )
      at(start)[channel] = sampleVisualChannel(track, channel, start)
    if (
      track.some(({ time }) => time > end) &&
      track.some(({ time }) => time < end) &&
      !retained.some(({ time }) => time === end)
    )
      at(end)[channel] = sampleVisualChannel(track, channel, end)
  }
  return [...resized.values()].sort((a, b) => a.time - b.time)
}

/** Video repeats past the ends of its source. A picture has no position. */
function sourceOffset(p: Project, s: Segment, time: number) {
  const clip = p.clips.find(({ id }) => id === s.clipId)!
  return clip.kind === 'image' ? 0 : ((time % clip.duration) + clip.duration) % clip.duration
}
/** The item with other ends. What it shows or plays at a time stays the same. */
export function withEnds<T extends AnyItem>(p: Project, item: T, start: number, end: number): T {
  const by = start - item.start
  if (isShot(item))
    return {
      ...item, start, end, visualKeyframes: retimeVisualKeyframes(item, start, end),
      offset: by ? sourceOffset(p, item, item.offset + by * speedOf(item)) : item.offset,
    }
  if (!isAudio(item)) return { ...item, start, end }
  const offset = item.offset + by * (item.speed ?? 1), loop = item.loopDuration
  return { ...item, start, end, offset: loop ? ((offset % loop) + loop) % loop : Math.max(0, offset) }
}
/** A cut in the middle of an item must not make a dip in its sound. */
export const withoutFade = <T extends AnyItem>(item: T, fade: 'fadeIn' | 'fadeOut'): T =>
  isText(item) || !item.mix?.[fade] ? item : { ...item, mix: { ...item.mix, [fade]: 0 } }

/**
 * Keeps linked items in place relative to the picture of the main shot they start in, after a command changed the shots.
 * `own` are the items that the command itself moved. `trimmed` is a shot that lost or gained time at its start.
 */
export function followMain(previous: Project, next: Project, own: string[] = [], trimmed?: string): { project: Project; removed: number } {
  if (previous.segments === next.segments) return { project: next, removed: 0 }
  const now = new Map([...(next.overlays ?? []), ...next.segments].map((s) => [s.id, s]))
  const before = new Set(allItems(previous).map(({ id }) => id)), skip = new Set(own)
  let removed = 0
  const follow = (item: AnyItem): AnyItem | undefined => {
    if (!before.has(item.id) || skip.has(item.id) || isLocked(previous, item)) return item
    const from = item.start + tolerance
    const shot = atTime(previous.segments, from)
    if (!shot || shot.end <= from) return item
    const after = now.get(shot.id)
    if (after === shot) return item
    const length = shot.end - shot.start
    const cut = after && shot.id === trimmed ? length - (after.end - after.start) : 0
    const rate = after ? speedOf(after) / speedOf(shot) : 1
    let kept = item
    if (cut > 0 && item.start < shot.start + cut - tolerance) kept = withoutFade(withEnds(next, item, shot.start + cut, item.end), 'fadeIn')
    const place = (kept.start - shot.start - cut) / rate
    if (!after || kept.end - kept.start < shortest || place >= after.end - after.start - tolerance) {
      removed++
      return
    }
    const by = after.start + place - kept.start
    return Math.abs(by) < 1e-9 ? kept : { ...kept, start: kept.start + by, end: kept.end + by }
  }
  const update = <T extends AnyItem>(items: T[] | undefined, on: boolean) => {
    const changed = on ? items?.flatMap((item) => (follow(item) as T | undefined) ?? []) : items
    return changed?.length === items?.length && changed?.every((item, i) => item === items![i]) ? items : changed
  }
  const overlays = update(next.overlays, next.follow.overlay), texts = update(next.texts, next.follow.text), audio = update(next.audio, next.follow.audio)
  return { project: timed({ ...next, overlays, texts, audio }), removed }
}

export function timed(p: Project): Project {
  const end = [...p.segments, ...(p.overlays ?? []), ...(p.audio ?? []), ...(p.texts ?? [])].reduce(
    (n, s) => Math.max(n, s.end),
    0,
  )
  const duration = end || p.song?.buffer.duration || 0
  return duration === p.duration ? p : { ...p, duration }
}

export function assertEditable(p: Project, s?: Segment) {
  if (s?.locked || (mainLocked(p) && (!s || p.segments.includes(s))))
    throw Error('Unlock the shot or video track first.')
}
export function arrange(p: Project, segments: Segment[]): Project {
  if (!p.magnet) {
    const ordered = [...segments].sort((a, b) => a.start - b.start)
    if (ordered.some((s, i) => i && s.start < ordered[i - 1].end - tolerance))
      throw Error('There is no room on the main track.')
    return timed({ ...p, segments: ordered })
  }
  let start = 0
  const ordered = segments.map((s) => {
    if (s.locked && Math.abs(s.start - start) > 0.00001)
      throw Error('Unlock later shots before shifting their timing.')
    const end = start + (s.end - s.start)
    const result = { ...s, start, end }
    start = end
    return result
  })
  return timed({ ...p, segments: ordered })
}
export function patchShot(p: Project, s: Segment, patch: Partial<Segment>) {
  const next = { ...s, ...patch }
  if (s.locked && patch.locked !== false) throw Error('Unlock this shot first.')
  const overlay = p.overlays?.includes(s)
  if (mainLocked(p) && !overlay) throw Error('Unlock the video track first.')
  if (next.end - next.start < 0.039 || next.start < 0 || !Number.isFinite(next.end + next.start))
    throw Error('Keep at least one frame.')
  if (!('visualKeyframes' in patch) && s.visualKeyframes?.length) {
    const rate = speedOf(next) / speedOf(s)
    const duration = next.end - next.start
    next.visualKeyframes = retimeVisualKeyframes(s, s.start, s.start + duration, rate)
  }
  if (overlay) return timed({ ...p, overlays: p.overlays!.map((a) => (a === s ? next : a)) })
  return arrange(
    p,
    p.segments.map((a) => (a === s ? next : a)),
  )
}
/** Whether another overlay lies over this one (1) or under it (-1) at some time. */
export function overlapsLayer(p: Project, s: Segment, direction: 1 | -1) {
  const order = p.tracks.map(({ id }) => id)
  const own = order.indexOf(s.track!)
  return !!p.overlays?.some((o) => (order.indexOf(o.track!) - own) * direction > 0 && meets(o, s))
}
/** Moves an overlay one track up (1) or down (-1), to a new track beyond that one when it has no room. */
export function stepLayer(p: Project, s: Segment, direction: 1 | -1): Project {
  const layers = p.tracks.filter(({ kind }) => kind === 'overlay')
  let target = layers[layers.findIndex(({ id }) => id === s.track) + direction]
  if (!target) return p
  let { tracks } = p
  if (target.locked || p.overlays!.some((o) => o.track === target.id && meets(o, s))) {
    const index = tracks.indexOf(target) + (direction > 0 ? 1 : 0)
    target = newTrack('overlay')
    tracks = tracks.toSpliced(index, 0, target)
  }
  return { ...p, tracks, overlays: p.overlays!.map((o) => (o === s ? { ...s, track: target.id } : o)) }
}

export function pasteShot(
  p: Project,
  s: Segment,
  after: Segment | undefined,
  time: number,
  overlay: boolean,
) {
  if (!p.clips.some((c) => c.id === s.clipId)) throw Error('The copied source is no longer in this project.')
  const copy = { ...s, id: uid(), locked: false }
  if (overlay) {
    copy.start = time
    copy.end = time + (s.end - s.start)
    return { project: timed({ ...p, overlays: [...(p.overlays ?? []), copy] }), copy }
  }
  assertEditable(p)
  const segments = p.segments.slice()
  const i = after ? segments.indexOf(after) : -1
  segments.splice(i < 0 ? segments.length : i + 1, 0, copy)
  const project = arrange(p, segments)
  return { project, copy: project.segments.find((v) => v.id === copy.id)! }
}

export function trimSource(p: Project, s: Segment, edge: 'in' | 'out', t: number) {
  const rate = speedOf(s)
  const clip = p.clips.find((c) => c.id === s.clipId)!
  if (t <= s.start + 0.04 || t >= s.end - 0.04) throw Error('Move the playhead inside the selected shot.')
  const patch =
    edge === 'out'
      ? { end: t }
      : {
          start: t,
          offset:
            clip.kind === 'image'
              ? 0
              : clamp((s.offset + (t - s.start) * rate) % clip.duration, 0, clip.duration),
        }
  return patchShot(p, s, {
    ...patch,
    visualKeyframes: retimeVisualKeyframes(s, patch.start ?? s.start, patch.end ?? s.end),
  })
}
