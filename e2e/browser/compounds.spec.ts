import { execFileSync } from 'node:child_process'
import { test, expect, frameBytes, type RGB } from '../studio'
import { cue, openProject, project, shot, small, tone } from '../project'

/** Two compounds inside each other. The outer one lasts 4 s, and 660 Hz sound from 0 to 2 s. */
const nested = [
  {
    id: 'Outer', duration: 4,
    scene: {
      tracks: [{ id: 'o', kind: 'overlay' }, { id: 't', kind: 'title' }, { id: 'a', kind: 'audio' }],
      segments: [shot('in quad', 'quad', 0, 1), shot('in inner', 'Inner', 1, 3, { transition: 'dissolve', transitionDuration: 0.5 }), shot('in brown', 'brown', 3, 4)],
      overlays: [shot('in small', 'quad', 0.5, 2.5, { track: 'o', ...small(0.3, 0.3) })], texts: [cue('Inside', 'title', 0, 4, { track: 't' })],
    },
    audio: [tone('in tone', 0, 2, { track: 'a' })],
  },
  { id: 'Inner', duration: 2, scene: { segments: [shot('in clip', 'clip', 0, 2, { offset: 0.5, mix: { mute: true } })] } },
]
const look = { cropLeft: 0.1, cropTop: 0.2, rotation: 5, saturation: 0.6, fit: 'fit' }

test('[CMP-05][CMP-06] speed, offset, crop, keyframes, transition and fades of a compound agree in preview, export and sound', async ({ studio: s, page }, info) => {
  test.setTimeout(120_000)
  await s.open()
  await openProject(s, info, project({
    compounds: nested, tracks: [{ id: 'o1', kind: 'overlay' }],
    segments: [
      shot('start', 'brown', 0, 1),
      shot('main', 'Outer', 1, 2.5, {
        offset: 0.5, speed: 2, visual: look, transition: 'wipe-left', transitionDuration: 0.4, mix: { volume: 0.5, fadeIn: 0.2 },
        visualKeyframes: [{ time: 0, x: -0.1 }, { time: 1.5, x: 0.1 }],
      }),
      shot('end', 'quad', 2.5, 4, { transition: 'dissolve', transitionDuration: 0.6 }),
    ],
    overlays: [shot('over', 'Outer', 2.6, 4, { track: 'o1', offset: 1, visual: { fit: 'fit', scale: 0.4, x: 0.25, y: 0.25, opacity: 0.8 }, mix: { mute: true } })],
  }))
  const inWorker = await s.exportVideo()
  await page.getByRole('button', { name: 'Close' }).first().click()
  // Without its worker the export runs on the page.
  await page.route('**/export-worker-*.js', (route) => route.abort())
  s.allow(/export-worker|ERR_FAILED/)
  const onPage = await s.exportVideo()
  await page.getByRole('button', { name: 'Close' }).first().click()

  const points = Array.from({ length: 60 }, (_, i) => [((i % 10) + 0.55) / 10, (Math.floor(i / 10) + 0.55) / 6])
  for (const frame of [15, 35, 45, 60, 70, 85, 105]) {
    const time = frame / 30
    const [a, b] = [inWorker, onPage].map(({ path }) => // The first frame that begins after this time.
      frameBytes(path, time - 0.01))
    let apart = 0
    for (let i = 0; i < a.length; i++) if (Math.abs(a[i] - b[i]) > 16) apart++
    expect(apart / a.length, `worker and page at ${time} s`).toBeLessThan(0.005)
    await s.toFrame(frame)
    await expect.poll(async () => {
      const shown = await s.canvas.evaluate((canvas: HTMLCanvasElement, points) => {
        const copy = new OffscreenCanvas(canvas.width, canvas.height).getContext('2d')!
        copy.drawImage(canvas, 0, 0)
        return points.map(([x, y]) => [...copy.getImageData(Math.floor(x * canvas.width), Math.floor(y * canvas.height), 1, 1).data.slice(0, 3)])
      }, points) as RGB[]
      return points.filter(([x, y], i) => {
        const at = (Math.floor(y * 720) * 1280 + Math.floor(x * 1280)) * 3
        return shown[i].some((value, channel) => Math.abs(value - a[at + channel]) > 24)
      }).length
      // A point can lie on an edge, which the encoder softens.
    }, { message: `preview and file at ${time} s` }).toBeLessThanOrEqual(3)
  }

  const raw = execFileSync('ffmpeg', ['-v', 'error', '-i', inWorker.path, '-ac', '1', '-ar', '48000', '-f', 'f32le', 'pipe:1'], { maxBuffer: 1e8 })
  const samples = new Float32Array(raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.length))
  const part = (from: number, to: number) => samples.subarray(from * 48000, to * 48000)
  const loud = (from: number, to: number) => Math.sqrt(part(from, to).reduce((sum, one) => sum + one * one, 0) / part(from, to).length)
  const crossings = part(1.3, 1.6).reduce((count, one, i, all) => count + (i && one > 0 !== all[i - 1] > 0 ? 1 : 0), 0)
  expect(crossings / 0.6).toBeGreaterThan(1300)
  expect(crossings / 0.6).toBeLessThan(1340)
  // 0.5 s to 2 s of the tone, twice as fast, ends 0.75 s after the start of the shot.
  expect([loud(0, 0.95), loud(1.85, 4)].every((one) => one < 0.001)).toBe(true)
  expect(loud(1, 1.05) / loud(1.3, 1.6)).toBeLessThan(0.3)
  expect(loud(1.3, 1.6)).toBeGreaterThan(0.02)
})
