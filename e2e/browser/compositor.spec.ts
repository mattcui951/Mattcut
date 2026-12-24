import { test as base, expect, type Page } from '@playwright/test'
import { devServer } from '../dev-server'

const test = base.extend<object, { source: string }>({
  source: [async ({}, use) => {
    const server = await devServer()
    await use(server.url)
    await server.close()
  }, { scope: 'worker' }],
})

/** Opens the source server and puts drawing helpers on the page. */
async function open(page: Page, source: string) {
  await page.goto(source + 'mark.svg')
  await page.evaluate(async (base) => {
    const { Compositor } = await import(base + 'src/compositor.ts')
    const { resolveVisual } = await import(base + 'src/render-composition.ts')
    const frame = (visual: object, more = {}) => ({
      current: { visual: resolveVisual(visual) }, overlays: [], transition: 'cut', mix: 1, zoom: 1, flash: 0,
      background: '#111111', texts: [], time: 0, ...more,
    })
    const canvas = (width: number, height: number) => new OffscreenCanvas(width, height)
    const image = async (width: number, height: number, draw: (brush: OffscreenCanvasRenderingContext2D) => void) => {
      const surface = canvas(width, height)
      draw(surface.getContext('2d')!)
      const picture = new Image()
      picture.src = URL.createObjectURL(await surface.convertToBlob())
      await picture.decode()
      return picture
    }
    const pixels = (surface: OffscreenCanvas) => {
      const copy = canvas(surface.width, surface.height).getContext('2d')!
      copy.drawImage(surface, 0, 0)
      return copy.getImageData(0, 0, surface.width, surface.height).data
    }
    // Red, green / blue, yellow.
    const quadrants = (width: number, height: number) => image(width, height, (brush) => {
      const x = Math.ceil(width / 2), y = Math.ceil(height / 2)
      for (const [color, left, top] of [['#f00', 0, 0], ['#0f0', x, 0], ['#00f', 0, y], ['#ff0', x, y]] as const) {
        brush.fillStyle = color
        brush.fillRect(left, top, width, height)
      }
    })
    const corners = (surface: OffscreenCanvas) => {
      const data = pixels(surface), { width, height } = surface
      return [[0, 0], [width - 1, 0], [0, height - 1], [width - 1, height - 1]]
        .map(([x, y]) => Array.from(data.slice((y * width + x) * 4, (y * width + x) * 4 + 3)))
    }
    Object.assign(window, { t: { Compositor, frame, canvas, image, pixels, quadrants, corners } })
  }, source)
}
// Helpers live in the page, so they have no types here.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
declare const t: any
const quadrants = [[255, 0, 0], [0, 255, 0], [0, 0, 255], [255, 255, 0]]

test('a transparent PNG has no dark or light fringe', async ({ page, source }) => {
  await open(page, source)
  const spread = await page.evaluate(async () => {
    const surface = t.canvas(640, 360), compositor = new t.Compositor(surface), results: number[] = []
    for (const color of ['#ffffff', '#000000', '#d04020']) {
      const disc = await t.image(300, 300, (brush: OffscreenCanvasRenderingContext2D) => {
        brush.fillStyle = color
        brush.arc(150, 150, 120, 0, Math.PI * 2)
        brush.fill()
      })
      for (const visual of [{}, { rotation: 17, scale: 0.7 }, { scale: 0.2 }, { scale: 2.3, x: 0.1 }, { filter: 'none', opacity: 0.5 }]) {
        compositor.paint(t.frame({ fit: 'fit', ...visual }, { background: color }), disc)
        const data = t.pixels(surface)
        let worst = 0
        for (let i = 0; i < data.length; i++) worst = Math.max(worst, Math.abs(data[i] - data[i % 4]))
        results.push(worst)
      }
    }
    return results
  })
  expect(Math.max(...spread)).toBeLessThanOrEqual(1)
})

test('pictures with odd sizes and pictures above the texture limit are drawn whole', async ({ page, source }) => {
  await open(page, source)
  const result = await page.evaluate(async () => {
    const surface = t.canvas(640, 360)
    const compositor = new t.Compositor(surface)
    const stretch = (width: number, height: number) => ({ fit: 'fit', scaleX: 640 / (width * Math.min(640 / width, 360 / height)), scaleY: 360 / (height * Math.min(640 / width, 360 / height)) })
    const odd = []
    for (const [width, height] of [[641, 359], [3, 3], [1, 401]]) {
      compositor.paint(t.frame(stretch(width, height)), await t.quadrants(width, height))
      odd.push(t.corners(surface))
    }
    const real = surface.getContext('webgl2').getParameter(0x0d33)
    compositor.paint(t.frame(stretch(real + 101, 2001)), await t.quadrants(real + 101, 2001))
    const wide = t.corners(surface)
    const getParameter = WebGL2RenderingContext.prototype.getParameter
    WebGL2RenderingContext.prototype.getParameter = function (name) { return name === 0x0d33 ? 700 : getParameter.call(this, name) }
    compositor.paint(t.frame({ cropLeft: 0.51 }), await t.quadrants(1601, 901))
    return { odd, wide, cropped: t.corners(surface), error: surface.getContext('webgl2').getError() }
  })
  expect(result.odd.slice(0, 2)).toEqual([quadrants, quadrants])
  expect(result.odd[2].map((color) => color.join())).toEqual(['255,0,0', '255,0,0', '0,0,255', '0,0,255'])
  expect(result.wide).toEqual(quadrants)
  expect(result.cropped).toEqual([[0, 255, 0], [0, 255, 0], [255, 255, 0], [255, 255, 0]])
  expect(result.error).toBe(0)
})

test('sizes the graphics card cannot draw and a missing WebGL 2 are explained', async ({ page, source }) => {
  await open(page, source)
  const messages = await page.evaluate(() => {
    const read = (act: () => void) => { try { act() } catch (error) { return (error as Error).message } }
    const { getParameter } = WebGL2RenderingContext.prototype
    WebGL2RenderingContext.prototype.getParameter = function (name) { return name === 0x0d33 ? 1024 : getParameter.call(this, name) }
    const size = read(() => new t.Compositor(t.canvas(1280, 720)).paint(t.frame({})))
    OffscreenCanvas.prototype.getContext = () => null
    return [size, read(() => new t.Compositor(t.canvas(16, 16)))]
  })
  expect(messages).toEqual([
    "This computer's graphics card cannot draw video at this size. Choose a lower resolution.",
    'MattCut needs WebGL 2 to draw video. Turn on graphics acceleration in your browser settings, or update your browser.',
  ])
})

test('a lost graphics context comes back with the same picture', async ({ page, source }) => {
  await open(page, source)
  const result = await page.evaluate(async () => {
    const surface = t.canvas(320, 180), picture = await t.quadrants(320, 180)
    let restored!: () => void
    const ready = new Promise<void>((done) => { restored = done })
    const compositor = new t.Compositor(surface, restored)
    const frame = t.frame({ rotation: 12 }, { canvasFill: { mode: 'blur', strength: 50 }, texts: [{ id: 'a', kind: 'title', text: 'Hello', start: 0, end: 1 }] })
    compositor.paint(frame, picture)
    const before = t.pixels(surface).join()
    const lose = surface.getContext('webgl2').getExtension('WEBGL_lose_context')
    lose.loseContext()
    const lost = compositor.lost
    compositor.paint(frame, picture)
    await new Promise((done) => setTimeout(done, 50))
    lose.restoreContext()
    await ready
    compositor.paint(frame, picture)
    return { lost, after: compositor.lost, same: t.pixels(surface).join() === before }
  })
  expect(result).toEqual({ lost: true, after: false, same: true })
})

test('titles are drawn again only when the cues, the size or the fonts change', async ({ page, source }) => {
  await open(page, source)
  const counts = await page.evaluate(() => {
    const { prototype } = OffscreenCanvasRenderingContext2D, { fillText } = prototype
    let count = 0
    prototype.fillText = function (...input) { count++; return fillText.apply(this, input) }
    const surface = t.canvas(320, 180), compositor = new t.Compositor(surface)
    const cue = { id: 'a', kind: 'title', text: 'Hello', start: 0, end: 1 }
    const draws = (texts: object[], time: number) => { count = 0; compositor.paint(t.frame({}, { texts, time })); return count }
    const later = { ...cue, id: 'b', start: 0.5 }
    const counts = [draws([cue], 0), draws([cue], 0.2), draws([cue, later], 0.3), draws([cue, later], 0.6), draws([{ ...cue }], 0.2)]
    surface.width = 640
    counts.push(draws([cue], 0.2), draws([cue], 0.2))
    document.fonts.dispatchEvent(new Event('loadingdone'))
    counts.push(draws([cue], 0.2), draws([cue], 2))
    return counts
  })
  expect(counts).toEqual([1, 0, 0, 2, 1, 1, 0, 1, 0])
})

test('dispose releases every texture, framebuffer and program, and pictures no longer used are dropped', async ({ page, source }) => {
  await open(page, source)
  const result = await page.evaluate(async () => {
    const live = { Texture: 0, Framebuffer: 0, Program: 0 }
    const prototype = WebGL2RenderingContext.prototype as unknown as Record<string, (...input: unknown[]) => unknown>
    for (const kind of Object.keys(live) as (keyof typeof live)[]) {
      const create = prototype['create' + kind], remove = prototype['delete' + kind]
      prototype['create' + kind] = function (...input) { live[kind]++; return create.apply(this, input) }
      prototype['delete' + kind] = function (...input) { live[kind]--; return remove.apply(this, input) }
    }
    const surface = t.canvas(320, 180), compositor = new t.Compositor(surface)
    const one = await t.quadrants(64, 64), two = await t.quadrants(65, 65)
    const texts = [{ id: 'a', kind: 'title', text: 'Hello', start: 0, end: 1 }]
    const visual = { current: { visual: t.frame({}).current.visual }, previous: { visual: t.frame({}).current.visual } }
    compositor.paint(t.frame({}, { ...visual, mix: 0.4, transition: 'dip', texts, flash: 0.2, canvasFill: { mode: 'blur', strength: 20 } }), one, two)
    compositor.paint(t.frame({}, { canvasFill: { mode: 'pattern', pattern: 'dots' }, overlays: [{ visual: { ...t.frame({}).current.visual, blendMode: 'screen' } }] }), one, undefined, [two])
    const settled = live.Texture
    for (let i = 0; i < 5; i++) compositor.paint(t.frame({}), await t.quadrants(20 + i, 20))
    const grown = live.Texture - settled
    compositor.dispose()
    return { ...live, grown, error: surface.getContext('webgl2').getError() }
  })
  expect(result).toEqual({ Texture: 0, Framebuffer: 0, Program: 0, grown: -1, error: 0 })
})
