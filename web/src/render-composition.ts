import {
  canvasImageLimit,
  visualChannels,
  type Beat,
  type CanvasFillSettings,
  type CanvasPatternName,
  type Clip,
  type Scene,
  type Segment,
  type Visual,
  type VisualChannel,
  type VisualKeyframe,
} from './model'
import { drawTitles } from './titles'

export type Layer = { clip: Clip; segment: Segment; time: number; visual: Required<Visual> }
type Shot = Pick<Layer, 'clip' | 'segment'>
type Frame = {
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
  backgroundPicture?: HTMLImageElement
  texts: NonNullable<Scene['texts']>
  time: number
}

const BACKGROUND = '#111111'
const clamp = (value: number) => Math.max(0, Math.min(1, value))
const between = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value))

type VisualSettings = Required<Omit<Visual, 'scaleX' | 'scaleY'>> & Pick<Visual, 'scaleX' | 'scaleY'>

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
  contrast: 1,
  saturation: 1,
  filter: 'none',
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
  readonly image = new Image()
  readonly ready: Promise<void>

  constructor(readonly src: string) {
    this.image.src = src
    this.ready = this.image.decode().catch(() => undefined)
  }
}

export class Composition {
  readonly shots: Shot[]
  readonly overlays: Shot[]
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
    this.shots = resolve(scene.segments).sort((a, b) => a.segment.start - b.segment.start)
    this.overlays = resolve(scene.overlays ?? [])
    this.beats = [...scene.beats].sort((a, b) => a.time - b.time)
  }

  frame(requestedTime: number): Frame {
    const time = Math.max(0, Math.min(requestedTime, this.scene.duration - 1e-7))
    const index = floorIndex(this.shots, time, (shot) => shot.segment.start)
    const shot = this.shots[index]
    const next = this.shots[index + 1]
    const current = shot && time < shot.segment.end ? layer(shot, time) : undefined
    const previousShot = this.shots[index - 1]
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
      if (Math.abs(from.end - to.start) < 1e-4 && progress < 1 - 1e-7) {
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
      const cutFlash = index > 0 && span > 0 ? clamp(1 - (time - start) / span) ** 2 * 0.44 : 0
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
      backgroundPicture:
        this.backdrop?.image.complete && this.backdrop.image.naturalWidth ? this.backdrop.image : undefined,
      texts: this.scene.texts ?? [],
      time,
    }
  }
}

export type Picture = HTMLImageElement | HTMLVideoElement | HTMLCanvasElement | OffscreenCanvas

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

const presets = {
  none: { brightness: 1, contrast: 1, saturation: 1, sepia: 0 },
  vivid: { brightness: 1.04, contrast: 1.16, saturation: 1.4, sepia: 0 },
  warm: { brightness: 1.04, contrast: 1, saturation: 1, sepia: 0.35 },
  mono: { brightness: 1, contrast: 1.15, saturation: 0, sepia: 0 },
}

type Filter = typeof presets.none
const dissolveCanvases = new WeakMap<CanvasRenderingContext2D, CanvasRenderingContext2D>()
const filterCanvases = new WeakMap<CanvasRenderingContext2D, CanvasRenderingContext2D>()
const blurCanvases = new WeakMap<CanvasRenderingContext2D, CanvasRenderingContext2D>()
const blurSamples = new WeakMap<CanvasRenderingContext2D, CanvasRenderingContext2D>()
const patternTiles = new WeakMap<CanvasRenderingContext2D, { key: string; pattern: CanvasPattern }>()

function scratch(
  context: CanvasRenderingContext2D,
  cache: WeakMap<CanvasRenderingContext2D, CanvasRenderingContext2D>,
  width: number,
  height: number,
) {
  let buffer = cache.get(context)
  if (!buffer) {
    buffer = document
      .createElement('canvas')
      .getContext('2d', { willReadFrequently: cache === filterCanvases })!
    cache.set(context, buffer)
  }
  if (buffer.canvas.width !== width) buffer.canvas.width = width
  if (buffer.canvas.height !== height) buffer.canvas.height = height
  return buffer
}

function colorize(
  context: CanvasRenderingContext2D,
  picture: Picture,
  geometry: ReturnType<typeof visualGeometry>,
  filter: Filter,
) {
  const { sourceX, sourceY, cropWidth, cropHeight } = geometry
  const scale = Math.min(1, context.canvas.width / geometry.width, context.canvas.height / geometry.height)
  const width = Math.max(1, Math.ceil(geometry.width * scale))
  const height = Math.max(1, Math.ceil(geometry.height * scale))
  const buffer = scratch(context, filterCanvases, width, height)
  buffer.clearRect(0, 0, width, height)
  buffer.drawImage(picture, sourceX, sourceY, cropWidth, cropHeight, 0, 0, width, height)
  const pixels = buffer.getImageData(0, 0, width, height)
  const data = pixels.data
  const { brightness, contrast, saturation, sepia } = filter
  for (let index = 0; index < data.length; index += 4) {
    const gray = 0.213 * data[index] + 0.715 * data[index + 1] + 0.072 * data[index + 2]
    const red = between(gray + (data[index] - gray) * saturation, 0, 255)
    const green = between(gray + (data[index + 1] - gray) * saturation, 0, 255)
    const blue = between(gray + (data[index + 2] - gray) * saturation, 0, 255)
    data[index] =
      brightness *
      between(
        contrast * (red + sepia * (0.393 * red + 0.769 * green + 0.189 * blue - red) - 127.5) + 127.5,
        0,
        255,
      )
    data[index + 1] =
      brightness *
      between(
        contrast * (green + sepia * (0.349 * red + 0.686 * green + 0.168 * blue - green) - 127.5) + 127.5,
        0,
        255,
      )
    data[index + 2] =
      brightness *
      between(
        contrast * (blue + sepia * (0.272 * red + 0.534 * green + 0.131 * blue - blue) - 127.5) + 127.5,
        0,
        255,
      )
  }
  buffer.putImageData(pixels, 0, 0)
  return buffer.canvas
}

function dimensions(picture: Picture): [width: number, height: number] {
  if ('videoWidth' in picture) return [picture.videoWidth, picture.videoHeight]
  if ('naturalWidth' in picture) return [picture.naturalWidth, picture.naturalHeight]
  return [picture.width, picture.height]
}

function drawLayer(
  context: CanvasRenderingContext2D,
  picture: Picture,
  visual = visualDefaults,
  zoom = 1,
  overlay = false,
) {
  const [width, height] = dimensions(picture)
  if (!width || !height || visual.opacity <= 0) return
  const { width: targetWidth, height: targetHeight } = context.canvas
  const geometry = visualGeometry(width, height, targetWidth, targetHeight, visual)
  const drawWidth = geometry.width * zoom
  const drawHeight = geometry.height * zoom
  const preset = presets[visual.filter] ?? presets.none
  const filter = {
    brightness: preset.brightness * 2 ** visual.exposure,
    contrast: preset.contrast * visual.contrast,
    saturation: preset.saturation * visual.saturation,
    sepia: preset.sepia,
  }
  const filtered =
    filter.brightness !== 1 || filter.contrast !== 1 || filter.saturation !== 1 || filter.sepia > 0
  context.save()
  if (overlay && visual.blendMode !== 'normal') context.globalCompositeOperation = visual.blendMode
  context.globalAlpha *= clamp(visual.opacity)
  context.translate((0.5 + visual.x) * targetWidth, (0.5 + visual.y) * targetHeight)
  context.rotate((visual.rotation * Math.PI) / 180)
  context.scale(visual.mirrorX ? -1 : 1, visual.mirrorY ? -1 : 1)
  if (filtered && typeof context.filter !== 'string') {
    const tinted = colorize(context, picture, geometry, filter)
    context.drawImage(tinted, -drawWidth / 2, -drawHeight / 2, drawWidth, drawHeight)
  } else {
    if (filtered) {
      context.filter = `saturate(${filter.saturation}) sepia(${filter.sepia}) contrast(${filter.contrast}) brightness(${filter.brightness})`
    }
    const { sourceX, sourceY, cropWidth, cropHeight } = geometry
    context.drawImage(
      picture,
      sourceX,
      sourceY,
      cropWidth,
      cropHeight,
      -drawWidth / 2,
      -drawHeight / 2,
      drawWidth,
      drawHeight,
    )
  }
  context.restore()
}

function drawCover(context: CanvasRenderingContext2D, picture: Picture, margin = 0) {
  const [sourceWidth, sourceHeight] = dimensions(picture)
  if (!sourceWidth || !sourceHeight) return
  const { width, height } = context.canvas
  const scale = Math.max((width + margin * 2) / sourceWidth, (height + margin * 2) / sourceHeight)
  const w = sourceWidth * scale
  const h = sourceHeight * scale
  context.drawImage(picture, (width - w) / 2, (height - h) / 2, w, h)
}

function drawBlur(context: CanvasRenderingContext2D, picture: Picture, strength: number) {
  const { width, height } = context.canvas
  const scale = Math.min(1, 384 / Math.max(width, height))
  const w = Math.max(1, Math.round(width * scale))
  const h = Math.max(1, Math.round(height * scale))
  const buffer = scratch(context, blurCanvases, w, h)
  const radius = Math.min(w, h) * (0.002 + 0.048 * (between(strength, 1, 100) / 100) ** 1.5)
  buffer.clearRect(0, 0, w, h)
  if (typeof buffer.filter === 'string') {
    buffer.save()
    buffer.filter = `blur(${radius}px)`
    drawCover(buffer, picture, Math.ceil(3 * radius))
    buffer.restore()
  } else {
    // Smooth resampling supplies the backdrop on browsers without Canvas 2D filters.
    const divisor = Math.max(1, radius * 2)
    const sample = scratch(
      context,
      blurSamples,
      Math.max(1, Math.round(w / divisor)),
      Math.max(1, Math.round(h / divisor)),
    )
    sample.clearRect(0, 0, sample.canvas.width, sample.canvas.height)
    sample.imageSmoothingQuality = 'high'
    drawCover(sample, picture)
    buffer.drawImage(sample.canvas, 0, 0, w, h)
  }
  context.drawImage(buffer.canvas, 0, 0, width, height)
}

function drawPattern(context: CanvasRenderingContext2D, name: CanvasPatternName) {
  const { width, height } = context.canvas
  const size = Math.max(8, Math.round(Math.min(width, height) / 18 / 2) * 2)
  const key = `${name}:${size}`
  let tile = patternTiles.get(context)
  if (tile?.key !== key) {
    const canvas = document.createElement('canvas')
    canvas.width = canvas.height = size
    const brush = canvas.getContext('2d')!
    brush.fillStyle = '#292a2d'
    brush.fillRect(0, 0, size, size)
    brush.fillStyle = brush.strokeStyle = '#43454a'
    if (name === 'checker') {
      const half = size / 2
      brush.fillRect(0, 0, half, half)
      brush.fillRect(half, half, half, half)
    } else if (name === 'stripes') {
      brush.lineWidth = size / 5
      brush.beginPath()
      for (let offset = -size; offset <= size; offset += size) {
        brush.moveTo(offset, 0)
        brush.lineTo(offset + size, size)
      }
      brush.stroke()
    } else {
      brush.beginPath()
      brush.arc(size / 2, size / 2, size * 0.12, 0, Math.PI * 2)
      brush.fill()
    }
    const pattern = context.createPattern(canvas, 'repeat')
    if (!pattern) return
    tile = { key, pattern }
    patternTiles.set(context, tile)
  }
  context.fillStyle = tile.pattern
  context.fillRect(0, 0, width, height)
}

function drawBackground(context: CanvasRenderingContext2D, frame: Frame, picture?: Picture) {
  const { width, height } = context.canvas
  context.fillStyle = BACKGROUND
  context.fillStyle = frame.background
  context.fillRect(0, 0, width, height)
  const fill = frame.canvasFill
  if (fill?.mode === 'blur' && picture) drawBlur(context, picture, fill.strength)
  if (fill?.mode === 'image' && frame.backgroundPicture) drawCover(context, frame.backgroundPicture)
  if (fill?.mode === 'pattern') drawPattern(context, fill.pattern)
}

export function paint(
  context: CanvasRenderingContext2D,
  frame: Frame,
  current?: Picture,
  previous?: Picture,
  overlays: (Picture | undefined)[] = [],
): void {
  const { width, height } = context.canvas
  context.globalAlpha = 1
  drawBackground(context, frame, previous ?? current)
  if (previous) drawLayer(context, previous, frame.previous?.visual, frame.zoom)
  if (current && previous && frame.mix < 1) {
    const incoming = scratch(context, dissolveCanvases, width, height)
    drawBackground(incoming, frame, current)
    drawLayer(incoming, current, frame.current?.visual, frame.zoom)
    context.save()
    if (frame.transition === 'wipe-left' || frame.transition === 'wipe-right') {
      const reveal = Math.round(width * frame.mix)
      context.beginPath()
      context.rect(frame.transition === 'wipe-left' ? width - reveal : 0, 0, reveal, height)
      context.clip()
    } else if (frame.transition === 'dip') {
      context.fillStyle = '#000'
      context.globalAlpha = Math.min(1, frame.mix * 2)
      context.fillRect(0, 0, width, height)
      context.globalAlpha = Math.max(0, frame.mix * 2 - 1)
    } else {
      context.globalAlpha = frame.mix
    }
    context.drawImage(incoming.canvas, 0, 0)
    context.restore()
  } else if (current) {
    drawLayer(context, current, frame.current?.visual, frame.zoom)
  }
  if (frame.flash > 0) {
    context.globalAlpha = frame.flash
    context.fillStyle = '#fff'
    context.fillRect(0, 0, width, height)
  }
  context.globalAlpha = 1
  overlays.forEach((picture, index) => {
    if (picture) drawLayer(context, picture, frame.overlays[index].visual, 1, true)
  })
  if (frame.texts.length) drawTitles(context, frame.texts, frame.time)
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
