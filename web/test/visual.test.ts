import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Clip, Scene, Segment } from '../src/model'
import { paint } from './reference-2d'
import { Composition, resolveVisual, visualDefaults, visualGeometry } from '../src/render-composition'

const video: Clip = {
  id: 'v', name: 'Video', kind: 'video', duration: 10, width: 1920, height: 1080, url: '', thumb: '',
}
const image: Clip = {
  id: 'i', name: 'Image', kind: 'image', duration: 5, width: 720, height: 720, url: '', thumb: '',
}
function segment(id: string, start: number, end: number, patch?: Partial<Segment>): Segment {
  return { id, start, end, clipId: video.id, offset: 0, locked: false, ...patch }
}
function scene(patch: Partial<Scene>): Scene {
  return { beats: [], clips: [video, image], segments: [], duration: 8, transition: 'cut', ratio: '16:9', zoom: false, ...patch }
}

test('overlapping layers use their own in/out, offset, and speed through a main-track gap', () => {
  const composition = new Composition(scene({
    segments: [segment('main', 0, 2, { speed: 0.5, offset: 2 })],
    overlays: [segment('still', 1, 5, { clipId: image.id }), segment('pip', 0, 4, { speed: 2, offset: 1 })],
    background: '#325846',
  }))
  const editing = composition.frame(1.75)
  assert.equal(editing.current?.time, 2.875)
  assert.deepEqual(editing.overlays.map(layer => [layer.segment.id, layer.time]), [['still', 0.75], ['pip', 4.5]])
  const gap = composition.frame(4)
  assert.equal(gap.current, undefined)
  assert.equal(gap.background, '#325846')
  assert.deepEqual(gap.overlays.map(layer => layer.segment.id), ['still'])
  assert.equal(composition.frame(5).overlays.length, 0)
})

test('per-cut transition duration overrides the project effect', () => {
  const composition = new Composition(scene({
    transition: 'flash',
    segments: [
      segment('first', 0, 2),
      segment('second', 2, 4, { transition: 'dissolve', transitionDuration: 1 }),
      segment('third', 4, 6, { transition: 'cut' }),
    ],
  }))
  const dissolve = composition.frame(2.5)
  assert.equal(dissolve.previous?.segment.id, 'first')
  assert.equal(dissolve.current?.segment.id, 'second')
  assert.equal(dissolve.mix, 0.5)
  assert.equal(dissolve.flash, 0)
  assert.equal(composition.frame(3).previous, undefined)
  assert.equal(composition.frame(4).flash, 0)
})

test('fit geometry tracks the cropped aspect ratio and fill matches the canvas', () => {
  const crop = { ...visualDefaults, cropLeft: 0.25, cropBottom: 0.5, scale: 0.5, fit: 'fit' as const }
  assert.deepEqual(visualGeometry(400, 200, 300, 300, crop), {
    sourceX: 100, sourceY: 0, cropWidth: 300, cropHeight: 100, width: 150, height: 50,
  })
  assert.deepEqual(visualGeometry(400, 200, 300, 300, { ...crop, fit: 'fill' }), {
    sourceX: 200, sourceY: 0, cropWidth: 100, cropHeight: 100, width: 150, height: 150,
  })
})

test('uniform and independent scale preserve legacy dimensions and a stretched shape', () => {
  const geometry = (visual: Segment['visual']) => visualGeometry(400, 200, 300, 300, resolveVisual(visual))
  assert.deepEqual([geometry({ scale: 0.5 }).width, geometry({ scale: 0.5 }).height], [150, 150])
  const stretched = { scale: 0.5, scaleY: 0.25, linkScale: false }
  assert.deepEqual([geometry(stretched).width, geometry(stretched).height], [150, 75])
  assert.deepEqual(geometry({ ...stretched, linkScale: true }), geometry(stretched))
})

test('the same compositor paints interpolated transforms for the main track and overlay', () => {
  const composition = new Composition(scene({
    segments: [segment('main', 1, 5, {
      speed: 2,
      offset: 4,
      visualKeyframes: [{ time: 0, x: 0, y: 0, scaleX: 1, scaleY: 1, rotation: 0 }, { time: 2, x: 0.5, y: 0.25, scaleX: 2, scaleY: 0.5, rotation: 90 }],
    })],
    overlays: [segment('overlay', 1, 5, {
      clipId: image.id,
      visual: { scale: 0.5 },
      visualKeyframes: [{ time: 0, opacity: 0 }, { time: 2, opacity: 1 }],
    })],
  }))
  const frame = composition.frame(2)
  assert.equal(frame.current?.time, 6)
  assert.equal(frame.current?.visual.rotation, 45)
  assert.equal(frame.overlays[0].visual.opacity, 0.5)
  assert.equal(composition.frame(4).current?.visual.scaleY, 0.5)
  const commands: [string, ...number[]][] = []
  const context = {
    canvas: { width: 400, height: 200 },
    globalAlpha: 1,
    fillRect() {},
    translate(...coordinates: number[]) { commands.push(['translate', ...coordinates]) },
    rotate(angle: number) { commands.push(['rotate', angle]) },
    scale() {},
    save() {},
    restore() {},
    drawImage(_picture: unknown, ...coordinates: number[]) {
      commands.push(['draw', this.globalAlpha, ...coordinates.slice(-4)])
    },
  }
  const picture = { width: 400, height: 200 } as HTMLImageElement
  paint(context as unknown as CanvasRenderingContext2D, frame, picture, undefined, [picture])
  assert.deepEqual(commands, [
    ['translate', 300, 125],
    ['rotate', Math.PI / 4],
    ['draw', 1, -300, -75, 600, 150],
    ['translate', 200, 100],
    ['rotate', 0],
    ['draw', 0.5, -100, -50, 200, 100],
  ])
})

test('sparse keyframes hold endpoints and interpolate each channel independently', () => {
  const keys = [{ time: 1, x: 0.2 }, { time: 2, opacity: 0 }, { time: 3, x: 0.6 }, { time: 4, opacity: 1 }]
  const at = (time: number) => resolveVisual({ y: 0.3, opacity: 0.75 }, keys, time)
  assert.equal(at(0).x, 0.2)
  assert.equal(at(0).opacity, 0)
  assert.equal(at(2).x, 0.4)
  assert.equal(at(3).opacity, 0.5)
  assert.equal(at(5).x, 0.6)
  assert.equal(at(5).opacity, 1)
  assert.equal(at(5).y, 0.3)
})
