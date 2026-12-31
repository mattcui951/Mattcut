import { execFileSync } from 'node:child_process'
import type { TestInfo } from '@playwright/test'
import { shortPictures } from '../paths'
import { openProject, project, shot } from '../project'
import { test, expect, type Studio } from '../studio'

// The export through the video element reader of web/src/media-elements.ts, which is used where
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

for (const name of ['half25', 'half30'] as const) {
  test(`export of short ${name}.mp4 through the video element reader`, async ({ studio: s }, info) => {
    test.setTimeout(120_000)
    const one = short(name)
    await fallback(s)
    await open(s, info, one.data)
    await noDecoder(s)
    await exported(s, one)
  })
}
