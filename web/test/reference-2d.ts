// The Canvas 2D renderer MattCut used before the WebGL compositor. Tests compare the two.
import { colorGrade, hueMatrix, type Grade } from '../src/color'
import type { CanvasPatternName } from '../src/model'
import {
  BACKGROUND,
  between,
  clamp,
  dimensions,
  visualDefaults,
  visualGeometry,
  type Frame,
  type Picture,
} from '../src/render-composition'
import { drawTitles } from '../src/titles'

export function cssGrade({ brightness, contrast, saturation, sepia, hue }: Grade): string {
  if (brightness === 1 && contrast === 1 && saturation === 1 && sepia === 0 && hue === 0) return 'none'
  return `saturate(${saturation}) sepia(${sepia}) hue-rotate(${hue}deg) contrast(${contrast}) brightness(${brightness})`
}

const limit = (value: number, maximum = 255) => Math.min(Math.max(value, 0), maximum)

function gradePixel({ brightness, contrast, saturation, sepia, hue }: Grade) {
  const matrix = hueMatrix(hue)
  const tone = (value: number) => limit(brightness * limit(contrast * (value - 127.5) + 127.5))
  return (red: number, green: number, blue: number, output: number[]) => {
    const gray = 0.213 * red + 0.715 * green + 0.072 * blue
    const r = limit(gray + (red - gray) * saturation)
    const g = limit(gray + (green - gray) * saturation)
    const b = limit(gray + (blue - gray) * saturation)
    const sr = limit(r + sepia * (0.393 * r + 0.769 * g + 0.189 * b - r))
    const sg = limit(g + sepia * (0.349 * r + 0.686 * g + 0.168 * b - g))
    const sb = limit(b + sepia * (0.272 * r + 0.534 * g + 0.131 * b - b))
    for (let channel = 0; channel < 3; channel++) {
      const [mr, mg, mb] = matrix[channel]
      output[channel] = tone(limit(mr * sr + mg * sg + mb * sb))
    }
  }
}

export function gradePixels(pixels: Uint8ClampedArray, { baseline, graded, amount }: ReturnType<typeof colorGrade>) {
  const first = gradePixel(amount === 1 ? graded : baseline)
  const second = amount > 0 && amount < 1 ? gradePixel(graded) : undefined
  const original = [0, 0, 0]
  const filtered = [0, 0, 0]
  for (let index = 0; index < pixels.length; index += 4) {
    const red = pixels[index], green = pixels[index + 1], blue = pixels[index + 2]
    first(red, green, blue, original)
    if (second) second(red, green, blue, filtered)
    for (let channel = 0; channel < 3; channel++) {
      pixels[index + channel] = second
        ? original[channel] + amount * (filtered[channel] - original[channel])
        : original[channel]
    }
  }
}

const dissolveCanvases = new WeakMap<CanvasRenderingContext2D, CanvasRenderingContext2D>()
const filterCanvases = new WeakMap<CanvasRenderingContext2D, CanvasRenderingContext2D>()
const filterBlendCanvases = new WeakMap<CanvasRenderingContext2D, CanvasRenderingContext2D>()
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
  grade: ReturnType<typeof colorGrade>,
  native: boolean,
) {
  const { sourceX, sourceY, cropWidth, cropHeight } = geometry
  const scale = Math.min(1, context.canvas.width / geometry.width, context.canvas.height / geometry.height)
  const width = Math.max(1, Math.ceil(geometry.width * scale))
  const height = Math.max(1, Math.ceil(geometry.height * scale))
  const buffer = scratch(context, native ? filterBlendCanvases : filterCanvases, width, height)
  buffer.clearRect(0, 0, width, height)
  if (native) {
    // Mix the isolated layer in premultiplied color, keeping source transparency intact.
    buffer.save()
    buffer.filter = cssGrade(grade.baseline)
    buffer.globalAlpha = 1 - grade.amount
    buffer.drawImage(picture, sourceX, sourceY, cropWidth, cropHeight, 0, 0, width, height)
    buffer.globalCompositeOperation = 'lighter'
    buffer.filter = cssGrade(grade.graded)
    buffer.globalAlpha = grade.amount
    buffer.drawImage(picture, sourceX, sourceY, cropWidth, cropHeight, 0, 0, width, height)
    buffer.restore()
    return buffer.canvas
  }
  buffer.drawImage(picture, sourceX, sourceY, cropWidth, cropHeight, 0, 0, width, height)
  const pixels = buffer.getImageData(0, 0, width, height)
  gradePixels(pixels.data, grade)
  buffer.putImageData(pixels, 0, 0)
  return buffer.canvas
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
  const grade = colorGrade(visual)
  const filter = cssGrade(grade.amount === 0 ? grade.baseline : grade.graded)
  const blended = grade.amount > 0 && grade.amount < 1
  const native = typeof context.filter === 'string'
  context.save()
  if (overlay && visual.blendMode !== 'normal') context.globalCompositeOperation = visual.blendMode
  context.globalAlpha *= clamp(visual.opacity)
  context.translate((0.5 + visual.x) * targetWidth, (0.5 + visual.y) * targetHeight)
  context.rotate((visual.rotation * Math.PI) / 180)
  context.scale(visual.mirrorX ? -1 : 1, visual.mirrorY ? -1 : 1)
  if (blended || (!native && filter !== 'none')) {
    const tinted = colorize(context, picture, geometry, grade, native)
    context.drawImage(tinted, -drawWidth / 2, -drawHeight / 2, drawWidth, drawHeight)
  } else {
    if (filter !== 'none') context.filter = filter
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
