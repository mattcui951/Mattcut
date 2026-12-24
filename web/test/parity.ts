// Draws the same frames with the old Canvas 2D renderer and the compositor. Used by e2e/browser/parity.spec.ts.
import { colorFilterIds } from '../src/color'
import { Compositor } from '../src/compositor'
import { blendModes, canvasPatterns, type Visual } from '../src/model'
import { resolveVisual, type Frame, type Layer, type Picture } from '../src/render-composition'
import type { TextCue } from '../src/titles'
import { paint } from './reference-2d'

type Case = {
  group: string
  name: string
  visual?: Visual
  frame?: Partial<Frame>
  current?: Picture
  previous?: Picture
  overlay?: { picture: Picture; visual: Visual }
}

async function load(src: string) {
  const image = new Image()
  image.src = src
  await image.decode()
  return image
}
async function png(width: number, height: number, draw: (brush: CanvasRenderingContext2D) => void) {
  const canvas = Object.assign(document.createElement('canvas'), { width, height })
  draw(canvas.getContext('2d')!)
  return load(canvas.toDataURL())
}
const photo = await load('/mattcut/demo/1.jpg')
const other = await load('/mattcut/demo/3.jpg')
const disc = await png(400, 300, (brush) => {
  const fade = brush.createLinearGradient(0, 0, 400, 0)
  fade.addColorStop(0, '#ff3020')
  fade.addColorStop(1, 'rgba(32, 80, 255, 0.2)')
  brush.fillStyle = fade
  brush.beginPath()
  brush.arc(200, 150, 130, 0, Math.PI * 2)
  brush.fill()
})

const layer = (visual?: Visual) => ({ visual: resolveVisual(visual) }) as Layer
const inset = { fit: 'fit', scale: 0.6 } as const
const cue = (id: string, text: string, style: Partial<TextCue>): TextCue => ({ id, text, start: 0, end: 2, kind: 'title', ...style })

const cases: Case[] = [
  { group: 'framing', name: 'fill' },
  { group: 'framing', name: 'fit', visual: { fit: 'fit' } },
  { group: 'framing', name: 'crop', visual: { cropLeft: 0.2, cropTop: 0.1, cropRight: 0.15, cropBottom: 0.3, fit: 'fit' } },
  { group: 'framing', name: 'crop fill', visual: { cropLeft: 0.2, cropTop: 0.1, cropRight: 0.15, cropBottom: 0.3 } },
  { group: 'framing', name: 'mirror x', visual: { mirrorX: true } },
  { group: 'framing', name: 'mirror y', visual: { mirrorY: true } },
  ...[0, 17, 90].map((rotation) => ({ group: 'framing', name: `rotation ${rotation}`, visual: { ...inset, rotation } })),
  { group: 'framing', name: 'unequal scale', visual: { ...inset, scaleX: 0.8, scaleY: 0.45, linkScale: false, rotation: 17 } },
  { group: 'framing', name: 'moved', visual: { ...inset, x: 0.213, y: -0.157 } },
  { group: 'framing', name: 'small', visual: { ...inset, scale: 0.2 } },
  { group: 'framing', name: 'opacity', visual: { opacity: 0.5 } },
  ...blendModes.map((blendMode) => ({
    group: 'blend', name: blendMode, overlay: { picture: other, visual: { ...inset, blendMode, opacity: 0.8 } },
  })),
  ...blendModes.map((blendMode) => ({
    group: 'blend', name: blendMode + ' transparent', overlay: { picture: disc, visual: { ...inset, blendMode } },
  })),
  ...colorFilterIds.flatMap((filter) =>
    [0.5, 1].map((filterStrength) => ({ group: 'filter', name: `${filter} ${filterStrength}`, visual: { filter, filterStrength } }))),
  { group: 'adjust', name: 'exposure', visual: { exposure: 0.6 } },
  { group: 'adjust', name: 'brightness', visual: { brightness: 0.7 } },
  { group: 'adjust', name: 'contrast', visual: { contrast: 1.5 } },
  { group: 'adjust', name: 'saturation', visual: { saturation: 1.8 } },
  { group: 'adjust', name: 'hue', visual: { hue: 75 } },
  { group: 'adjust', name: 'all with a filter', visual: { exposure: -0.3, brightness: 1.2, contrast: 1.2, saturation: 0.6, hue: -40, filter: 'warm', filterStrength: 0.4 } },
  { group: 'transparent', name: 'png', current: disc, visual: { fit: 'fit' } },
  { group: 'transparent', name: 'png rotated and graded', current: disc, visual: { ...inset, rotation: 17, filter: 'vivid', filterStrength: 0.5 } },
  ...(['dissolve', 'dip', 'wipe-left', 'wipe-right'] as const).flatMap((transition) =>
    [0.25, 0.5, 0.75].map((mix) => ({ group: 'transition', name: `${transition} ${mix}`, previous: other, frame: { transition, mix } }))),
  { group: 'flash', name: 'flash', frame: { flash: 0.44 } },
  { group: 'zoom', name: 'beat zoom', frame: { zoom: 1.095 }, visual: inset },
  { group: 'background', name: 'color', visual: inset, frame: { background: '#205880' } },
  { group: 'background', name: 'invalid color', visual: inset, frame: { background: 'no color' } },
  { group: 'background', name: 'image', visual: inset, frame: { canvasFill: { mode: 'image' }, backgroundPicture: other } },
  ...canvasPatterns.map((pattern) => ({
    group: 'background', name: pattern, visual: inset, frame: { canvasFill: { mode: 'pattern' as const, pattern } },
  })),
  ...[1, 40, 100].map((strength) => ({
    group: 'blur', name: `blur ${strength}`, visual: inset, frame: { canvasFill: { mode: 'blur' as const, strength } },
  })),
  {
    group: 'titles', name: 'Chinese and English',
    frame: {
      texts: [
        cue('a', 'Day one at the summit 山顶的第一天', { effect: 'shadow', rotation: 5 }),
        cue('b', '第二天 Hello', { kind: 'caption', speaker: 'Mia' }),
        cue('c', 'Outline 描边', { position: 'top', outlineEnabled: true, color: '#ffd34d', letterSpacing: 10 }),
        cue('d', 'Glow 发光', { position: 'top', align: 'left', effect: 'glow', opacity: 70 }),
      ],
    },
  },
]

const compared = document.createElement('canvas')
const compositor = new Compositor(compared)
const reference = document.createElement('canvas')
const context = reference.getContext('2d', { alpha: false })!

function pixels(canvas: HTMLCanvasElement) {
  // Read a copy, so that reading does not move the canvas off the graphics card.
  const copy = new OffscreenCanvas(canvas.width, canvas.height).getContext('2d', { willReadFrequently: true })!
  copy.drawImage(canvas, 0, 0)
  return copy.getImageData(0, 0, canvas.width, canvas.height).data
}

function compare(index: number, width: number, height: number, images = false) {
  const { name, group, visual, frame, current = photo, previous, overlay } = cases[index]
  for (const canvas of [compared, reference]) Object.assign(canvas, { width, height })
  const full: Frame = {
    current: layer(visual), previous: previous && layer(), next: undefined,
    overlays: overlay ? [layer(overlay.visual)] : [],
    transition: 'cut', mix: 1, zoom: 1, flash: 0, background: '#111111', texts: [], time: 1, ...frame,
  }
  const pictures = [current, previous, overlay ? [overlay.picture] : []] as const
  paint(context, full, ...pictures)
  compositor.paint(full, ...pictures)
  const a = pixels(reference), b = pixels(compared)
  const sums = [0, 0, 0]
  let far = 0
  for (let i = 0; i < a.length; i += 4) {
    let worst = 0
    for (let channel = 0; channel < 3; channel++) {
      const difference = Math.abs(a[i + channel] - b[i + channel])
      sums[channel] += difference
      worst = Math.max(worst, difference)
    }
    if (worst > 16) far++
  }
  return {
    group, name,
    mean: Math.max(...sums) / (width * height),
    far: far / (width * height),
    images: images ? [reference.toDataURL(), compared.toDataURL()] : undefined,
  }
}

const gl = compared.getContext('webgl2')!
const info = gl.getExtension('WEBGL_debug_renderer_info')
Object.assign(window, { parity: { count: cases.length, compare, renderer: info && gl.getParameter(info.UNMASKED_RENDERER_WEBGL) } })
