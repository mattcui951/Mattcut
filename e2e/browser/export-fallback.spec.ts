import { execFileSync } from 'node:child_process'
import type { TestInfo } from '@playwright/test'
import { gateVideos } from '../cache'
import { shortPictures } from '../paths'
import { openProject, project, shot } from '../project'
import { test, expect, type Studio } from '../studio'

// The export and the freeze frame through the video element reader of web/src/media-elements.ts, which is used where
// MattCut's own decoder cannot read a video.

/** Makes MattCut's own decoder say that it cannot read, in the export worker, and counts the frames the reader is asked for. */
async function fallback(s: Studio) {
  await s.page.route('**/export-worker-*.js', async (route) => {
    const answer = await route.fetch()
    await route.fulfill({ response: answer, body: 'VideoDecoder.isConfigSupported = async () => ({ supported: false });' + (await answer.text()) })
  })
  await s.page.route('**/media-elements-*.js', async (route) => {
    const answer = await route.fetch(), text = await answer.text()
    const counted = text.replace(/async frame\((\w+)\)\{/, 'async frame($1){globalThis.__reader=(globalThis.__reader??0)+1;')
    expect(counted, 'the counter went into the reader').not.toBe(text)
    await route.fulfill({ response: answer, body: counted })
  })
}
const calls = (s: Studio) => s.page.evaluate(() => (window as unknown as { __reader?: number }).__reader ?? 0)
/** The page too. After the import, which asks the decoder as well. */
const noDecoder = (s: Studio) => s.page.evaluate(() => (VideoDecoder.isConfigSupported = async () => ({ supported: false }) as VideoDecoderSupport))

/** Two clips as in the step tests: the first one ends after its last picture. */
function short(name: 'half25' | 'half30') {
  const [fps, sound] = shortPictures[name], length = sound / 48000
  const data = project({ fps, segments: [shot('a', 'clip', 0, length), shot('b', 'other', length, length + 2)] }, `short ${name}.mp4`, `short next${fps}.mp4`)
  const pictures = fps * 2
  /** 5 places in the middle, then every frame from the last picture up to the cut. */
  const places = [
    ...[0.2, 0.35, 0.5, 0.65, 0.8].map((part) => Math.round(pictures * part)),
    ...Array.from({ length: pictures }, (_, i) => pictures - 1 + i).filter((frame) => frame / fps < length - 1e-6),
  ]
  return { fps, data, places, want: (frame: number) => Math.min(frame, pictures - 1) }
}

/** The number of the picture of the first clip that stands in the green channel of a 16 by 9 picture, or what stands there instead. */
function number(seen: number[]) {
  if (seen.every((value) => value < 30)) return 'empty'
  const flat = [60, 160, 70, 128, 200, 20, 235, 90]
  const first = seen.slice(8).every((value, i) => Math.abs(value - flat[i]) <= 30)
  return first ? seen.slice(0, 8).reduce((sum, value, i) => sum + (value > 128 ? 2 ** i : 0), 0) : 'other'
}

async function open(s: Studio, info: TestInfo, data: Buffer) {
  // Every PNG that the app makes a file of.
  await s.page.addInitScript(() => {
    const stills: File[] = ((window as unknown as { __stills: File[] }).__stills = [])
    window.File = new Proxy(File, {
      construct(target, args, self) {
        const file = Reflect.construct(target, args, self) as File
        if (file.type === 'image/png') stills.push(file)
        return file
      },
    })
  })
  await s.open()
  await openProject(s, info, data)
}

async function exported(s: Studio, one: ReturnType<typeof short>) {
  const { path } = await s.exportVideo()
  expect(await calls(s), 'calls of the reader').toBeGreaterThan(0)
  const raw = execFileSync('ffmpeg', ['-v', 'error', '-i', path, '-vf', 'scale=16:9:flags=neighbor', '-pix_fmt', 'rgb24', '-f', 'rawvideo', '-'], { maxBuffer: 1e9 })
  const size = 16 * 9 * 3
  const seen = one.places.map((frame) => [frame, number([1, 6].flatMap((y) => Array.from({ length: 8 }, (_, i) => raw[frame * size + (y * 16 + i * 2) * 3 + 1])))])
  expect(seen, 'frame and picture of the export').toEqual(one.places.map((frame) => [frame, one.want(frame)]))
}

async function frozen(s: Studio, one: ReturnType<typeof short>, places = one.places) {
  const at = async () => Math.round((await s.time()) * one.fps)
  const seen: unknown[] = []
  for (const frame of places) {
    await s.page.keyboard.press('Home')
    await s.seek((frame - 4) / one.fps)
    for (let now = await at(); now !== frame; now = await at()) {
      await s.page.keyboard.press(now < frame ? 'ArrowRight' : 'ArrowLeft')
      await expect.poll(at).not.toBe(now)
    }
    const before = await calls(s)
    await s.page.evaluate(() => ((window as unknown as { __stills: File[] }).__stills.length = 0))
    await s.page.keyboard.press('Shift+F')
    await expect.poll(() => s.page.evaluate(() => (window as unknown as { __stills: File[] }).__stills.length), { timeout: 30_000 }).toBeGreaterThan(0)
    seen.push([frame, number(await s.page.evaluate(async () => {
      const image = await createImageBitmap((window as unknown as { __stills: File[] }).__stills[0])
      const small = new OffscreenCanvas(16, 9).getContext('2d', { willReadFrequently: true })!
      small.imageSmoothingEnabled = false
      small.drawImage(image, 0, 0, 16, 9)
      const { data } = small.getImageData(0, 0, 16, 9)
      return [1, 6].flatMap((y) => Array.from({ length: 8 }, (_, i) => data[(y * 16 + i * 2) * 4 + 1]))
    }))])
    expect(await calls(s), 'calls of the reader').toBeGreaterThan(before)
    await s.idle()
    await s.page.keyboard.press('Control+z')
    await s.saved()
  }
  expect(seen, 'frame and picture of the freeze frame').toEqual(places.map((frame) => [frame, one.want(frame)]))
}

for (const name of ['half25', 'half30'] as const) {
  test(`export of short ${name}.mp4 through the video element reader`, async ({ studio: s }, info) => {
    test.setTimeout(120_000)
    const one = short(name)
    await fallback(s)
    await open(s, info, one.data)
    await noDecoder(s)
    await exported(s, one)
  })
  test(`freeze frames of short ${name}.mp4 through the video element reader`, async ({ studio: s }, info) => {
    test.setTimeout(300_000)
    const one = short(name)
    await fallback(s)
    await open(s, info, one.data)
    await noDecoder(s)
    await frozen(s, one)
  })
}

/** Opens the project again as a browser that gives the first picture of a video late, see gateVideos. */
async function late(s: Studio, info: TestInfo, data: Buffer, gate: 'seek' | 'never' | number) {
  await gateVideos(s.page)
  await fallback(s)
  await open(s, info, data)
  await s.page.evaluate((gate) => sessionStorage.setItem('gate', String(gate)), gate)
  await s.page.reload()
  await s.idle()
  await noDecoder(s)
}
const preview = (s: Studio) =>
  s.canvas.evaluate((canvas: HTMLCanvasElement) => {
    const small = new OffscreenCanvas(16, 9).getContext('2d', { willReadFrequently: true })!
    small.imageSmoothingEnabled = false
    small.drawImage(canvas, 0, 0, 16, 9)
    const { data } = small.getImageData(0, 0, 16, 9)
    return [1, 6].flatMap((y) => Array.from({ length: 8 }, (_, i) => data[(y * 16 + i * 2) * 4 + 1]))
  }).then(number)

test('the export goes on with a video that gives its first picture only after a seek', async ({ studio: s }, info) => {
  test.setTimeout(150_000)
  const one = short('half30')
  await late(s, info, one.data, 'seek')
  await exported(s, one)
})

test('a first picture that comes after 3 seconds is shown without an input and is in the export and the freeze frame', async ({ studio: s }, info) => {
  test.setTimeout(150_000)
  const one = short('half30')
  await late(s, info, one.data, 3000)
  await expect.poll(() => preview(s), { timeout: 15_000 }).toBe(0)
  await exported(s, one)
  await s.click('Close')
  await frozen(s, one, [30])
})

test('a first picture that never comes stops neither the preview nor the export', async ({ studio: s, page }, info) => {
  test.setTimeout(120_000)
  await late(s, info, project({ segments: [shot('a', 'clip', 0, 2), shot('q', 'quad', 2, 4)] }, 'short half30.mp4'), 'never')
  await s.seek(3)
  await expect.poll(() => preview(s), { message: 'the other clip' }).not.toBe('empty')
  await s.button('Export').click()
  await s.click('Export video')
  const started = Date.now(), dialog = s.dialog('Export video')
  await expect(dialog.getByText('Could not read “short half30.mp4”.')).toBeVisible({ timeout: 40_000 })
  expect(Date.now() - started, 'until the error').toBeLessThan(10_000 + 12_000 + 3000)
  await expect(dialog.getByRole('link', { name: /^Download / })).toHaveCount(0)
  expect(await calls(s), 'calls of the reader').toBeGreaterThan(0)
  await page.keyboard.press('Escape')
  await s.seek(1)
  await s.seek(3)
  await expect.poll(() => preview(s), { message: 'the other clip after the export' }).not.toBe('empty')
})
