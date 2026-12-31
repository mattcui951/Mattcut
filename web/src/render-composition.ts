import {
  canvasImageLimit,
  visualChannels,
  type Beat,
  type CanvasFillSettings,
  type Clip,
  type Scene,
  type Segment,
  type Visual,
  type VisualChannel,
  type VisualKeyframe,
} from './model'
import { byTrack, shown, tolerance } from './tracks'

export type Layer = {
  clip: Clip
  segment: Segment
  /** Where in its source the picture is. */
  time: number
  /** The part of its source that may be seen, counted on like `time` where the source repeats. */
  from: number
  until: number
  visual: Required<Visual>
  /** The way through the compounds to this shot. Every reader of a video has its own. */
  key: string
  /** Together with the speed of the compounds around it. */
  speed: number
  /** What a compound clip shows. Nothing past the end of its timeline. */
  inner?: Frame
}
type Shot = Pick<Layer, 'clip' | 'segment'> & { inside?: () => Composition }
export type Frame = {
  current: Layer | undefined
  previous: Layer | undefined
  next: Layer | undefined
  overlays: Layer[]
  transition: Scene['transition']
  mix: number
  zoom: number
  flash: number
  background: string
  canvasFill?: CanvasFillSettings
  backgroundPicture?: Picture
  texts: NonNullable<Scene['texts']>
  time: number
  ratio?: Scene['ratio']
}

export const BACKGROUND = '#111111'
export const clamp = (value: number) => Math.max(0, Math.min(1, value))
export const between = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value))

export type VisualSettings = Required<Omit<Visual, 'scaleX' | 'scaleY'>> & Pick<Visual, 'scaleX' | 'scaleY'>

export const visualDefaults: VisualSettings = {
  x: 0,
  y: 0,
  scale: 1,
  linkScale: true,
  rotation: 0,
  opacity: 1,
  blendMode: 'normal',
  fit: 'fill',
  mirrorX: false,
  mirrorY: false,
  cropLeft: 0,
  cropTop: 0,
  cropRight: 0,
  cropBottom: 0,
  exposure: 0,
  brightness: 1,
  contrast: 1,
  saturation: 1,
  hue: 0,
  filter: 'none',
  filterStrength: 1,
}

export function sampleVisualChannel(
  keys: readonly VisualKeyframe[],
  channel: VisualChannel,
  time: number,
): number | undefined {
  let previous: VisualKeyframe | undefined
  let next: VisualKeyframe | undefined
  for (const key of keys) {
    if (!Number.isFinite(key[channel]) || !Number.isFinite(key.time)) continue
    if (key.time <= time && (!previous || key.time >= previous.time)) previous = key
    if (key.time > time && (!next || key.time < next.time)) next = key
  }
  if (!previous || !next) return (previous ?? next)?.[channel]
  const start = previous[channel]!
  return start + (next[channel]! - start) * ((time - previous.time) / (next.time - previous.time))
}

export function resolveVisual(value?: Visual, keys?: readonly VisualKeyframe[], time = 0): Required<Visual> {
  const visual = { ...visualDefaults, ...value }
  const resolved = {
    ...visual,
    scaleX: visual.scaleX ?? visual.scale,
    scaleY: visual.scaleY ?? visual.scale,
  }
  if (keys?.length) {
    for (const channel of visualChannels) {
      resolved[channel] = sampleVisualChannel(keys, channel, time) ?? resolved[channel]
    }
  }
  return resolved
}

export function speedOf(segment: Segment): number {
  return Number.isFinite(segment.speed) ? between(segment.speed!, 0.25, 8) : 1
}

function floorIndex<T>(values: T[], time: number, timestamp: (value: T) => number): number {
  let start = 0
  let end = values.length
  while (start < end) {
    const middle = Math.floor((start + end) / 2)
    if (timestamp(values[middle]) <= time) start = middle + 1
    else end = middle
  }
  return start - 1
}

/** Parts of one multicamera clip that run on without a jump share their readers, so that a switch does not start them again. */
const readerOf = (segment: Segment) =>
  segment.angle ? `${segment.clipId}@${(segment.start - segment.offset / speedOf(segment)).toFixed(3)}x${speedOf(segment)}` : segment.id

/** Every picture that a frame needs, also inside compounds. */
export function mediaLayers({ current, previous, overlays }: Frame): Layer[] {
  return [current, previous, ...overlays].flatMap((layer) => (!layer ? [] : layer.inner ? mediaLayers(layer.inner) : layer.clip.kind === 'compound' ? [] : [layer]))
}
/** The pictures that come after the next cuts. */
export function upcomingLayers({ current, previous, next, overlays }: Frame): Layer[] {
  const after = next ? mediaLayers({ current: next, overlays: [] as Layer[] } as Frame) : []
  return [...after, ...[current, previous, ...overlays].flatMap((layer) => (layer?.inner ? upcomingLayers(layer.inner) : []))]
}

/** What an angle of a multicamera timeline shows. */
function angleScene(scene: Scene, angle: string): Scene {
  const segments = shown(scene).overlays.filter(({ track }) => track === angle).map((segment) => ({ ...segment, transition: 'cut' as const }))
  return { ...scene, tracks: undefined, segments, overlays: [], texts: [] }
}

/** The first and the last of the shots around this one that follow each other directly with the same reader. */
function runOf(shots: Shot[], index: number, anyAngle = false): [first: number, last: number] {
  const goesOn = (i: number) => {
    const a = shots[i]?.segment, b = shots[i + 1]?.segment
    return a && b && Math.abs(a.end - b.start) < tolerance && readerOf(a) === readerOf(b) && (anyAngle || a.angle === b.angle)
  }
  let first = index, last = index
  while (goesOn(first - 1)) first--
  while (goesOn(last)) last++
  return [first, last]
}

/**
 * The part of a timeline that may be seen of a shot. `runsOn` tells that the shot goes on past its end, for a transition.
 * `cut` is where that transition begins. `held` tells that the last picture of the video stands.
 */
export type Range = { from: number; until: number; runsOn?: boolean; cut?: number; held?: boolean }
/** A shot whose start or end is stored this little late still counts as on the frame, and the end of the timeline as this much earlier. */
const hair = 1e-6

/** Where a frame is drawn: the keys of the readers begin with `path`. `outgoing` runs on past the end of the timeline, for a transition. */
type Place = Range & { path: string; speed: number; outgoing: boolean }
export const outside: Place = { path: '', speed: 1, outgoing: false, from: 0, until: Infinity }

function layer(shot: Shot, time: number, { path, speed: around, outgoing, ...seen }: Place, range: Range): Layer {
  const { clip, segment } = shot
  const inSource = (time: number) => segment.offset + (time - segment.start) * speedOf(segment)
  const from = Math.max(0, inSource(Math.max(range.from, seen.from)))
  let until = inSource(Math.min(range.until, seen.until))
  // Never below 0: a shot found a hair before its stored start would ask for the picture before its first one.
  const localTime = Math.max(0, time - segment.start)
  const key = path + readerOf(segment), speed = around * speedOf(segment)
  let sourceTime = Math.max(0, segment.offset + localTime * speedOf(segment))
  // Where in its source this shot, or a compound around it, goes out into a transition.
  const cut = inSource(Math.min(range.cut ?? Infinity, seen.cut ?? Infinity))
  let held = false
  if (clip.kind === 'video' && cut < Infinity) {
    // The end of the pass of the source that the cut is in. No new pass starts within a transition.
    // A millisecond, because a stored time can lie just after the end that it means.
    const end = Math.ceil((Math.max(cut, segment.offset + 0.002) - 0.001) / clip.duration) * clip.duration
    until = Math.min(until, end)
    if (sourceTime > end - 0.001) {
      sourceTime = end - 0.001
      held = true
    }
  }
  return {
    clip,
    segment,
    key,
    speed,
    inner: shot.inside?.().inside(sourceTime, { path: key + '/', speed, outgoing, from, until, runsOn: range.runsOn, cut }),
    time: sourceTime,
    from,
    until,
    ...(held && { held }),
    visual: resolveVisual(
      segment.visual,
      segment.visualKeyframes,
      between(localTime, 0, segment.end - segment.start),
    ),
  }
}

export function loopTime(time: number, duration: number): number {
  if (!Number.isFinite(duration) || duration <= 0) return time
  // Snap floating-point noise at a loop boundary so frame times remain monotonic within a loop.
  return (time + 1e-7) % duration < 2e-7 ? 0 : time % duration
}

function beatPulse(beat: Beat | undefined, time: number, attack: number, release: number) {
  if (!beat) return 0
  const delta = time - beat.time
  const level = delta < 0 ? clamp(1 + delta / attack) : clamp(1 - delta / release)
  return (0.4 + 0.6 * clamp(beat.strength)) * level ** 2
}

class BackdropImage {
  picture?: Picture
  readonly ready: Promise<void>

  constructor(readonly src: string) {
    this.ready = readBackdrop(src).then(
      (picture) => {
        this.picture = picture
      },
      () => undefined,
    )
  }
}

async function readBackdrop(src: string): Promise<Picture> {
  if (typeof Image === 'undefined') {
    // Workers have no image elements, and the desktop app does not allow fetching data addresses.
    const bytes = Uint8Array.from(atob(src.slice(src.indexOf(',') + 1)), (char) => char.charCodeAt(0))
    return createImageBitmap(new Blob([bytes]), { premultiplyAlpha: 'premultiply' })
  }
  const image = new Image()
  image.src = src
  await image.decode()
  return image
}

export class Composition {
  readonly shots: Shot[]
  private readonly known: Map<string, Composition>
  readonly overlays: Shot[]
  private readonly texts: Frame['texts']
  readonly backdrop?: BackdropImage
  private readonly beats: Beat[]

  /** `known` has the compounds that were resolved before, so that each is prepared once. */
  constructor(private readonly scene: Scene, previousBackdrop?: BackdropImage, known = new Map<string, Composition>()) {
    this.known = known
    const src = scene.canvasFill?.mode === 'image' ? scene.canvasFill.src : undefined
    if (src && src.length <= canvasImageLimit && /^data:image\/(jpeg|png);base64,/.test(src)) {
      this.backdrop = previousBackdrop?.src === src ? previousBackdrop : new BackdropImage(src)
    }
    const clips = new Map(scene.clips.map((clip) => [clip.id, clip]))
    const resolve = (segments: Segment[]) =>
      segments.flatMap((segment) => {
        const clip = clips.get(segment.clipId)
        return clip && segment.end > segment.start ? [{ clip, segment, inside: this.insideOf(clip, segment.angle) }] : []
      })
    const { segments, overlays, texts } = shown(scene)
    this.shots = resolve(segments).sort((a, b) => a.segment.start - b.segment.start)
    this.overlays = resolve(byTrack(overlays, scene.tracks))
    this.texts = byTrack(texts, scene.tracks)
    this.beats = [...scene.beats].sort((a, b) => a.time - b.time)
  }

  private insideOf({ sequence }: Clip, angle?: string) {
    const { scene, known } = this
    const timeline = sequence && scene.otherSequences?.find(({ id }) => id === sequence)?.timeline
    if (!timeline) return
    return () => {
      const key = JSON.stringify([sequence, angle])
      let composition = known.get(key)
      if (!composition) {
        // The background and the beats belong to the timeline that is watched.
        const inner = { clips: scene.clips, otherSequences: scene.otherSequences, ...timeline, background: undefined, canvasFill: undefined, beats: [], zoom: false }
        composition = new Composition(angle ? angleScene(inner, angle) : inner, undefined, known)
        known.set(key, composition)
      }
      return composition
    }
  }

  /** All angles of a multicamera shot side by side, with the same readers as the shot itself. */
  grid(segment: Segment, angles: string[], columns: number, time: number): Frame {
    const clip = this.scene.clips.find(({ id }) => id === segment.clipId), rows = Math.ceil(angles.length / columns)
    // Every camera runs on where the program changes over to another one.
    const row = segment.track ? this.overlays.filter((shot) => shot.segment.track === segment.track).sort((a, b) => a.segment.start - b.segment.start) : this.shots
    const [first, last] = runOf(row, row.findIndex((shot) => shot.segment.id === segment.id), true).map((index) => row[index]?.segment ?? segment)
    const range = { from: first.start, until: last.end }
    const overlays = !clip ? [] : angles.map((angle, i): Layer => {
      const cell = layer({ clip, segment: { ...segment, angle }, inside: this.insideOf(clip, angle) }, Math.min(time, segment.end - 1e-7), outside, range)
      const x = ((i % columns) + 0.5) / columns - 0.5, y = (Math.floor(i / columns) + 0.5) / rows - 0.5
      const scale = 1 / Math.min(columns, rows)
      return { ...cell, visual: { ...visualDefaults, fit: 'fit', x, y, scale, scaleX: scale, scaleY: scale } }
    })
    return { current: undefined, previous: undefined, next: undefined, overlays, transition: 'cut', mix: 1, zoom: 1, flash: 0, background: BACKGROUND, texts: [], time }
  }

  /** The frame for a compound clip. A clip that goes out runs on past the end, as its last main shot would without the compound. */
  inside(time: number, place: Place): Frame | undefined {
    const { duration } = this.scene
    const within = { ...place, outgoing: false }
    if (time < duration + tolerance) return this.frame(time, within)
    if (!place.outgoing) return
    const held = this.frame(duration, within), last = this.shots.at(-1)
    if (!last || Math.abs(last.segment.end - duration) >= tolerance) return held
    return { ...held, current: layer(last, time, place, this.range(this.shots.length - 1, place)), previous: undefined, overlays: [], texts: [], mix: 1, flash: 0 }
  }

  /** The length of a shot for its transitions: of a compound clip, the length of the shot inside at that end. */
  private lengthAt({ segment, inside }: Shot, end: 'first' | 'last'): number {
    const { start, offset } = segment, length = segment.end - start, speed = speedOf(segment)
    const inner = inside?.(), edge = end === 'first' ? offset + tolerance : offset + length * speed - tolerance
    const shot = inner?.shots.find(({ segment }) => segment.start <= edge && segment.end >= edge)
    return shot ? Math.min(length, inner!.lengthAt(shot, end) / speed) : length
  }

  /** How long the transition into a main shot shows the one before it too. */
  private mixInto(index: number): number {
    const shot = this.shots[index], before = this.shots[index - 1]
    // A shot after a gap starts without a transition.
    if (!shot || !before || Math.abs(before.segment.end - shot.segment.start) >= tolerance) return 0
    const { transition = this.scene.transition, transitionDuration } = shot.segment
    if (transition === 'cut' || transition === 'flash') return 0
    const length = this.lengthAt(shot, 'first')
    return transitionDuration === undefined ? Math.min(0.21, this.lengthAt(before, 'last') * 0.4, length * 0.4) : between(transitionDuration, 0, length)
  }

  /** What may be seen of a main shot, together with those beside it that go on with the same reader. */
  private range(index: number, place: Place): Range {
    const { shots } = this, [first, last] = runOf(shots, index)
    const from = shots[first].segment.start, { end } = shots[last].segment, mix = this.mixInto(last + 1)
    if (last === shots.length - 1 && place.runsOn && Math.abs(end - this.scene.duration) < tolerance) return { from, until: place.until, runsOn: true }
    return { from, until: end + mix, runsOn: mix > 0, ...(mix > 0 && { cut: end }) }
  }

  /** The nearest times around this one where a shot begins or ends, also inside compounds. */
  edges(time: number, { from, until }: Range = outside): Range {
    const at = time + hair
    for (const [index, { segment, inside }] of [...this.shots, ...this.overlays].entries()) {
      const { start, end, offset } = segment
      for (const edge of [start, end])
        if (edge <= at) from = Math.max(from, edge)
        else until = Math.min(until, edge)
      if (!inside || at < start || at >= end + (index < this.shots.length ? this.mixInto(index + 1) : 0)) continue
      const speed = speedOf(segment), inSource = (time: number) => offset + (time - start) * speed, inTime = (source: number) => start + (source - offset) / speed
      // Held at the start, as in layer(): before it lies nothing of the compound, and at a high speed one hair does not reach back.
      const inner = inside().edges(inSource(Math.max(time, start)), { from: inSource(from), until: inSource(until) })
      from = Math.max(from, inTime(inner.from))
      until = Math.min(until, inTime(inner.until))
    }
    return { from, until }
  }

  frame(requestedTime: number, place = outside): Frame {
    // The end shows the last frame. Any closer to it, a shot that ends with its video would begin again.
    const time = Math.max(0, Math.min(requestedTime, this.scene.duration - hair))
    // Only what is on screen is looked up a hair later. Every value comes from the requested time.
    const at = Math.max(0, Math.min(requestedTime + hair, this.scene.duration - hair))
    const index = floorIndex(this.shots, at, (shot) => shot.segment.start)
    const shot = this.shots[index]
    const next = this.shots[index + 1]
    const mainLayer = (index: number, time: number, place: Place) => layer(this.shots[index], time, place, this.range(index, place))
    const current = shot && at < shot.segment.end ? mainLayer(index, time, place) : undefined
    const neighbor = this.shots[index - 1]
    const previousShot = shot && neighbor && Math.abs(neighbor.segment.end - shot.segment.start) < tolerance ? neighbor : undefined
    const transition = current?.segment.transition ?? this.scene.transition
    let previous: Layer | undefined
    let mix = 1

    const length = current ? this.lengthAt(shot, 'first') : 0
    const span = current ? this.mixInto(index) : 0
    if (current && span > 0) {
      const progress = Math.max(0, time - current.segment.start) / span
      if ((at - current.segment.start) / span < 1 - 1e-7) {
        previous = mainLayer(index - 1, time, { ...place, outgoing: true })
        mix = progress * progress * (3 - 2 * progress)
      }
    }

    const beatIndex = floorIndex(this.beats, at, (beat) => beat.time)
    const latestBeat = this.beats[beatIndex]
    const upcomingBeat = this.beats[beatIndex + 1]
    const pulse = Math.max(beatPulse(latestBeat, time, 0.05, 0.25), beatPulse(upcomingBeat, time, 0.05, 0.25))
    let flash = 0
    if (current && transition === 'flash') {
      const { start, transitionDuration, transition: override } = current.segment
      const span = transitionDuration === undefined ? 0.14 : between(transitionDuration, 0, length)
      const cutFlash = previousShot && span > 0 ? clamp(1 - Math.max(0, time - start) / span) ** 2 * 0.44 : 0
      const musicFlash =
        override === undefined
          ? Math.max(beatPulse(latestBeat, time, 0.035, 0.115), beatPulse(upcomingBeat, time, 0.035, 0.115))
          : 0
      flash = Math.max(cutFlash, musicFlash * 0.32)
    }

    return {
      current,
      previous,
      next: next ? mainLayer(index + 1, next.segment.start, place) : undefined,
      overlays: this.overlays.flatMap((shot) =>
        at >= shot.segment.start && at < shot.segment.end ? [layer(shot, time, place, { from: shot.segment.start, until: shot.segment.end })] : [],
      ),
      transition,
      mix,
      zoom: this.scene.zoom ? 1 + pulse * 0.095 : 1,
      flash,
      background: this.scene.background || BACKGROUND,
      canvasFill: this.scene.canvasFill,
      backgroundPicture: this.backdrop?.picture,
      texts: this.texts,
      // Titles only ask it which of them are on screen.
      time: at,
      ratio: this.scene.ratio,
    }
  }
}

/** The picture of a video that is kept while the video itself goes on. */
export type HeldPicture = { videoWidth: number; videoHeight: number; frame: VideoFrame | undefined }
export type Picture = HTMLImageElement | HTMLVideoElement | HeldPicture | HTMLCanvasElement | OffscreenCanvas | ImageBitmap

export function visualGeometry(
  sourceWidth: number,
  sourceHeight: number,
  width: number,
  height: number,
  visual: VisualSettings,
) {
  const left = between(visual.cropLeft, 0, 0.9)
  const top = between(visual.cropTop, 0, 0.9)
  let sourceX = sourceWidth * left
  let sourceY = sourceHeight * top
  let cropWidth = sourceWidth * (1 - left - between(visual.cropRight, 0, 0.9 - left))
  let cropHeight = sourceHeight * (1 - top - between(visual.cropBottom, 0, 0.9 - top))
  const fit = visual.fit === 'fit' ? Math.min : Math.max
  const ratio = fit(width / cropWidth, height / cropHeight)
  if (visual.fit === 'fill') {
    sourceX += (cropWidth - width / ratio) / 2
    sourceY += (cropHeight - height / ratio) / 2
    cropWidth = width / ratio
    cropHeight = height / ratio
  }
  return {
    sourceX,
    sourceY,
    cropWidth,
    cropHeight,
    width: cropWidth * ratio * (visual.scaleX ?? visual.scale),
    height: cropHeight * ratio * (visual.scaleY ?? visual.scale),
  }
}

export function dimensions(picture: Picture): [width: number, height: number] {
  if ('videoWidth' in picture) return [picture.videoWidth, picture.videoHeight]
  if ('naturalWidth' in picture) return [picture.naturalWidth, picture.naturalHeight]
  return [picture.width, picture.height]
}

export function videoElement(): HTMLVideoElement {
  const video = document.createElement('video')
  video.preload = 'auto'
  video.muted = true
  video.defaultMuted = true
  video.playsInline = true
  video.crossOrigin = 'anonymous'
  return video
}

export function disposeVideo(video: HTMLVideoElement): void {
  video.pause()
  video.removeAttribute('src')
  video.load()
}
