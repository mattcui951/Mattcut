import { clamp, uid, type Project } from './project'
import { visualChannels, type Segment, type VisualKeyframe } from './model'
import { sampleVisualChannel, speedOf } from './render-composition'
import { mainLocked } from './tracks'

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
export function splitShot(p: Project, s: Segment, t: number) {
  assertEditable(p, s)
  if (t - s.start < 0.06 || s.end - t < 0.06) throw Error('Place the playhead inside the shot.')
  const c = p.clips.find((c) => c.id === s.clipId)!
  const right = {
    ...s,
    id: uid(),
    start: t,
    offset: c.kind === 'image' ? 0 : (s.offset + (t - s.start) * speedOf(s)) % c.duration,
    visualKeyframes: retimeVisualKeyframes(s, t, s.end),
    transition: 'cut' as const,
  }
  const field = p.overlays?.includes(s) ? 'overlays' : 'segments'
  return {
    project: {
      ...p,
      [field]: p[field]!.flatMap((v) =>
        v === s ? [{ ...s, end: t, visualKeyframes: retimeVisualKeyframes(s, s.start, t) }, right] : [v],
      ),
    },
    right,
  }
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
