import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Clip, Scene, Segment } from '../src/model'
import { visibleTitles } from '../src/titles'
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

/** A cut a hair late, as sums of lengths give it, one a hair early, and an exact one. All lie on frame 60. */
const onFrame60 = [2.0000000000000027, 2 - 1e-15, 2]

test('a cut a hair off a frame changes the picture on that frame: shots, overlays, texts, gaps, transitions and compounds', () => {
  for (const cut of onFrame60) {
    const composition = new Composition(scene({
      duration: 6,
      segments: [segment('first', 0, cut), segment('second', cut, 4), segment('third', 5, 6)],
      overlays: [segment('leaves', 0, cut), segment('comes', cut, 4)],
      texts: [{ id: 'old', kind: 'title', text: 'old', start: 0, end: cut }, { id: 'new', kind: 'title', text: 'new', start: cut, end: 4 }],
    }))
    const at = (time: number) => {
      const frame = composition.frame(time)
      return [frame.current?.segment.id, frame.overlays.map(({ segment }) => segment.id), visibleTitles(frame.texts, frame.time).map(({ id }) => id)]
    }
    assert.deepEqual(at(59 / 30), ['first', ['leaves'], ['old']], `frame 59, cut ${cut}`)
    assert.deepEqual(at(60 / 30), ['second', ['comes'], ['new']], `frame 60, cut ${cut}`)
    // What bounds the pictures of a rendered part names the same shot.
    assert.deepEqual(composition.edges(60 / 30), { from: cut, until: 4 }, `edges on frame 60, cut ${cut}`)

    const gap = new Composition(scene({ duration: 6, segments: [segment('first', 0, cut), segment('later', 3, 6)] }))
    assert.equal(gap.frame(59 / 30).current?.segment.id, 'first')
    assert.equal(gap.frame(60 / 30).current, undefined, `the gap begins on frame 60, cut ${cut}`)

    const dissolve = new Composition(scene({ duration: 4, segments: [segment('first', 0, cut), segment('second', cut, 4, { transition: 'dissolve', transitionDuration: 1 })] }))
    assert.equal(dissolve.frame(59 / 30).previous, undefined)
    const begins = dissolve.frame(60 / 30)
    assert.deepEqual([begins.current?.segment.id, begins.previous?.segment.id], ['second', 'first'])
    assert.ok(begins.mix < 1e-6, 'the transition begins here')

    const compound: Clip = { id: 'c', name: 'Compound', kind: 'compound', sequence: 'inside', duration: 4, width: 1280, height: 720, url: '', thumb: '' }
    const inner = { segments: [segment('in first', 0, cut), segment('in second', cut, 4)], duration: 4, transition: 'cut' as const, ratio: '16:9' as const, zoom: false }
    const nested = new Composition(scene({
      duration: 4, clips: [video, compound], segments: [segment('shot', 0, 4, { clipId: 'c' })],
      otherSequences: [{ id: 'inside', name: 'Inside', playhead: 0, compound: true, timeline: inner as never }],
    }))
    assert.equal(nested.frame(59 / 30).current?.inner?.current?.segment.id, 'in first')
    assert.equal(nested.frame(60 / 30).current?.inner?.current?.segment.id, 'in second', `inside a compound, cut ${cut}`)
  }
})

test('a shot found a hair before its stored start has the values of its first picture', () => {
  const cut = 2.0000000000000027
  for (const speed of [1, 2]) {
    const more = { offset: 1, speed }
    const composition = new Composition(scene({
      duration: 4,
      segments: [segment('first', 0, cut), segment('second', cut, 4, {
        ...more, transition: 'dissolve', transitionDuration: 1, visualKeyframes: [{ time: 0, x: -0.4 }, { time: 1, x: 0.4 }],
      })],
      overlays: [segment('over', cut, 4, more)],
    }))
    const frame = composition.frame(2)
    assert.deepEqual([frame.current?.segment.id, frame.current?.time, frame.current?.visual.x], ['second', 1, -0.4], `speed ${speed}`)
    assert.deepEqual([frame.previous?.segment.id, frame.mix], ['first', 0])
    assert.deepEqual(frame.overlays.map(({ time }) => time), [1], `overlay at speed ${speed}`)
  }
})

test('every export frame of 20 shots in a row belongs to the shot that a count in whole frames gives', () => {
  let seed = 1
  const random = () => (seed = (seed * 48271) % 2147483647) / 2147483647
  for (const fps of [24, 25, 30, 60]) for (let project = 0; project < 200; project++) {
    const lengths = Array.from({ length: 20 }, () => 1 + Math.floor(random() * 90))
    let end = 0
    const segments = lengths.map((frames, i) => segment(String(i), end, (end += frames / fps)))
    const composition = new Composition(scene({ duration: end, segments }))
    const wanted = lengths.flatMap((frames, i) => Array<string>(frames).fill(String(i)))
    for (const [index, id] of wanted.entries()) {
      const shown = composition.frame(index / fps).current?.segment.id
      if (shown !== id) assert.fail(`${fps} fps, project ${project}, frame ${index}: shot ${shown} instead of ${id}`)
    }
  }
})

test('edges of a compound that starts a hair after the asked time name its first inner shot, at any speed', () => {
  const compound: Clip = { id: 'c', name: 'Compound', kind: 'compound', sequence: 'inside', duration: 4, width: 1280, height: 720, url: '', thumb: '' }
  const inner = { segments: [segment('in first', 0, 2), segment('in second', 2, 4)], duration: 4, transition: 'cut' as const, ratio: '16:9' as const, zoom: false }
  for (const speed of [8, 0.25]) {
    const start = 1 + 9e-7, end = start + 4 / speed
    const composition = new Composition(scene({
      duration: end, clips: [video, compound], segments: [segment('before', 0, start), segment('shot', start, end, { clipId: 'c', speed })],
      otherSequences: [{ id: 'inside', name: 'Inside', playhead: 0, compound: true, timeline: inner as never }],
    }))
    assert.deepEqual(composition.edges(1), { from: start, until: start + 2 / speed }, `speed ${speed}`)
  }
})
