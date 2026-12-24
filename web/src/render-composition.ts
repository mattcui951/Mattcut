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

export type Layer = { clip: Clip; segment: Segment; time: number; visual: Required<Visual> }
type Shot = Pick<Layer, 'clip' | 'segment'>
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

function layer(shot: Shot, time: number): Layer {
  const { clip, segment } = shot
  const localTime = time - segment.start
  return {
    clip,
    segment,
    time: Math.max(0, segment.offset + localTime * speedOf(segment)),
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
  readonly overlays: Shot[]
  private readonly texts: Frame['texts']
  readonly backdrop?: BackdropImage
  private readonly beats: Beat[]

  constructor(private readonly scene: Scene, previousBackdrop?: BackdropImage) {
    const src = scene.canvasFill?.mode === 'image' ? scene.canvasFill.src : undefined
    if (src && src.length <= canvasImageLimit && /^data:image\/(jpeg|png);base64,/.test(src)) {
      this.backdrop = previousBackdrop?.src === src ? previousBackdrop : new BackdropImage(src)
    }
    const clips = new Map(scene.clips.map((clip) => [clip.id, clip]))
    const resolve = (segments: Segment[]) =>
      segments.flatMap((segment) => {
        const clip = clips.get(segment.clipId)
        return clip && segment.end > segment.start ? [{ clip, segment }] : []
      })
    const { segments, overlays, texts } = shown(scene)
    this.shots = resolve(segments).sort((a, b) => a.segment.start - b.segment.start)
    this.overlays = resolve(byTrack(overlays, scene.tracks))
    this.texts = byTrack(texts, scene.tracks)
    this.beats = [...scene.beats].sort((a, b) => a.time - b.time)
  }

  frame(requestedTime: number): Frame {
    const time = Math.max(0, Math.min(requestedTime, this.scene.duration - 1e-7))
    const index = floorIndex(this.shots, time, (shot) => shot.segment.start)
    const shot = this.shots[index]
    const next = this.shots[index + 1]
    const current = shot && time < shot.segment.end ? layer(shot, time) : undefined
    const neighbor = this.shots[index - 1]
    // A shot after a gap starts without a transition.
    const previousShot = shot && neighbor && Math.abs(neighbor.segment.end - shot.segment.start) < tolerance ? neighbor : undefined
    const transition = current?.segment.transition ?? this.scene.transition
    let previous: Layer | undefined
    let mix = 1

    if (current && previousShot && transition !== 'cut' && transition !== 'flash') {
      const from = previousShot.segment
      const to = current.segment
      const span =
        to.transitionDuration === undefined
          ? Math.min(0.21, (from.end - from.start) * 0.4, (to.end - to.start) * 0.4)
          : between(to.transitionDuration, 0, to.end - to.start)
      const progress = span > 0 ? (time - to.start) / span : 1
      if (progress < 1 - 1e-7) {
        previous = layer(previousShot, time)
        mix = progress * progress * (3 - 2 * progress)
      }
    }

    const beatIndex = floorIndex(this.beats, time, (beat) => beat.time)
    const latestBeat = this.beats[beatIndex]
    const upcomingBeat = this.beats[beatIndex + 1]
    const pulse = Math.max(beatPulse(latestBeat, time, 0.05, 0.25), beatPulse(upcomingBeat, time, 0.05, 0.25))
    let flash = 0
    if (current && transition === 'flash') {
      const { start, end, transitionDuration, transition: override } = current.segment
      const span = transitionDuration === undefined ? 0.14 : between(transitionDuration, 0, end - start)
      const cutFlash = previousShot && span > 0 ? clamp(1 - (time - start) / span) ** 2 * 0.44 : 0
      const musicFlash =
        override === undefined
          ? Math.max(beatPulse(latestBeat, time, 0.035, 0.115), beatPulse(upcomingBeat, time, 0.035, 0.115))
          : 0
      flash = Math.max(cutFlash, musicFlash * 0.32)
    }

    return {
      current,
      previous,
      next: next ? layer(next, next.segment.start) : undefined,
      overlays: this.overlays.flatMap((shot) =>
        time >= shot.segment.start && time < shot.segment.end ? [layer(shot, time)] : [],
      ),
      transition,
      mix,
      zoom: this.scene.zoom ? 1 + pulse * 0.095 : 1,
      flash,
      background: this.scene.background || BACKGROUND,
      canvasFill: this.scene.canvasFill,
      backgroundPicture: this.backdrop?.picture,
      texts: this.texts,
      time,
    }
  }
}

export type Picture = HTMLImageElement | HTMLVideoElement | HTMLCanvasElement | OffscreenCanvas | ImageBitmap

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
