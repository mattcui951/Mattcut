import { execFileSync } from 'node:child_process'
import type { Page } from '@playwright/test'
import { cue, openProject, project, shot, small, tone } from '../project'
import { test, expect, frameBytes, type Studio } from '../studio'

/** Loudness of a file in steps of a tenth of a second. */
function sounding(path: string, count: number) {
  const raw = execFileSync('ffmpeg', ['-v', 'error', '-i', path, '-ac', '1', '-ar', '48000', '-f', 'f32le', 'pipe:1'], { maxBuffer: 64 * 1024 * 1024 })
  const samples = new Float32Array(raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength - (raw.byteLength % 4)))
  return Array.from({ length: count }, (_, i) => {
    // The middle of each step, so that encoder padding at a cut does not count.
    const part = samples.slice(i * 4800 + 1600, i * 4800 + 3200)
    return Math.sqrt(part.reduce((sum, v) => sum + v * v, 0) / Math.max(1, part.length)) > 0.005
  })
}
const steps = (count: number, ...spans: [number, number][]) =>
  Array.from({ length: count }, (_, i) => spans.some(([from, to]) => i / 10 >= from - 0.01 && i / 10 < to - 0.01))
const canvasBytes = async (s: Studio) =>
  Buffer.from(await s.canvas.evaluate((canvas: HTMLCanvasElement) => {
    const copy = new OffscreenCanvas(canvas.width, canvas.height).getContext('2d', { willReadFrequently: true })!
    copy.drawImage(canvas, 0, 0)
    const { data } = copy.getImageData(0, 0, canvas.width, canvas.height)
    let text = ''
    for (let i = 0; i < data.length; i += 8192) text += String.fromCharCode(...data.subarray(i, i + 8192))
    return btoa(text)
  }), 'base64')

/** Every sound the preview starts, as [start, end] on the timeline. */
async function recordPreviewSound(page: Page) {
  await page.addInitScript(() => {
    const played: [number, number][] = []
    Object.assign(window, { played })
    const create = AudioContext.prototype.createBufferSource
    AudioContext.prototype.createBufferSource = function () {
      const node = create.call(this)
      const { start, stop } = node
      let from = 0
      node.start = (when = 0, ...rest) => { from = when; start.call(node, when, ...rest) }
      node.stop = (when) => { if (when) played.push([from, when]); stop.call(node, when) }
      return node
    }
  })
  return async () => {
    await page.evaluate(() => { (window as unknown as { played: unknown[] }).played.length = 0 })
    await page.keyboard.press('Home')
    await page.keyboard.press('Space')
    await expect(page.getByTitle('Pause (Space)')).toBeVisible()
    const read = () => page.evaluate(() => (window as unknown as { played: [number, number][] }).played)
    await expect.poll(async () => (await read()).length).toBeGreaterThan(0)
    await page.keyboard.press('Space')
    return read()
  }
}

/** Compares the preview with exported frames at some times, and all three ways to hear the project. */
async function agrees(s: Studio, times: number[], sound: [number, number][], playing: () => Promise<[number, number][]>) {
  const length = Math.round((await s.duration()) * 10)
  const played = await playing()
  const zero = Math.min(...played.map(([start]) => start)) - Math.min(...sound.map(([start]) => start))
  const round = (spans: [number, number][]) => spans.map((span) => span.map((v) => Math.round(v * 100) / 100)).sort((a, b) => a[0] - b[0] || a[1] - b[1])
  expect(round(played.map(([start, end]) => [start - zero, end - zero]))).toEqual(round(sound))
  const video = await s.exportVideo()
  await s.page.keyboard.press('Escape')
  await s.click('Export')
  const wav = await s.download(() => s.click('Save audio as WAV'))
  await s.page.keyboard.press('Escape')
  expect(sounding(wav.path, length), 'sound of the WAV').toEqual(steps(length, ...sound))
  expect(sounding(video.path, length), 'sound of the video').toEqual(steps(length, ...sound))
  for (const time of times) {
    await s.seek(time)
    await s.picture()
    // The frame the preview shows, not the exact time asked for.
    const [preview, exported] = [await canvasBytes(s), frameBytes(video.path, (await s.time()) + 0.01)]
    let sum = 0
    for (let i = 0, j = 0; i < preview.length; i += 4, j += 3)
      for (let channel = 0; channel < 3; channel++) sum += Math.abs(preview[i + channel] - exported[j + channel])
    expect(sum / (preview.length / 4) / 3, `preview and exported frame at ${time}s`).toBeLessThan(4)
  }
}

test('[TRK-01] gaps before the first shot and in the middle show the background, and preview, export and sound agree', async ({ studio: s, page }, info) => {
  test.slow()
  const playing = await recordPreviewSound(page)
  await s.open()
  await openProject(s, info, project({
    magnet: false, background: '#205880', transition: 'dissolve',
    tracks: [{ id: 'o', kind: 'overlay' }, { id: 't', kind: 'title' }],
    segments: [shot('m1', 'clip', 1, 2.5), shot('m2', 'quad', 3.5, 5), shot('m3', 'clip', 5, 6)],
    overlays: [shot('o1', 'brown', 0, 3, { track: 'o', ...small(-0.3, -0.3) })],
    texts: [cue('Title', 'title', 2, 4, { track: 't' })],
  }))
  for (const time of [0.5, 3.2]) {
    await s.seek(time)
    await s.expectPixel(0.9, 0.9, [32, 88, 128])
  }
  await s.expectPixel(0.2, 0.2, [32, 88, 128])
  await s.seek(0.5)
  await s.expectPixel(0.2, 0.2, [128, 64, 32])
  // The shot after the gap starts at once, without the project's dissolve.
  await s.seek(3.53)
  await s.expectPixel(0.1, 0.1, [254, 0, 0])
  await agrees(s, [0.5, 1.5, 2.8, 3.2, 3.6, 4.5, 5.5], [[1, 2.5], [5, 6]], playing)
})

test('[TRK-02] hidden, muted and disabled tracks and items: preview, export and sound agree', async ({ studio: s, page }, info) => {
  test.slow()
  const playing = await recordPreviewSound(page)
  await s.open()
  await openProject(s, info, project({
    background: '#205880',
    tracks: [
      { id: 'hidden', kind: 'overlay', hidden: true }, { id: 'muted', kind: 'overlay', muted: true },
      { id: 'text', kind: 'title' }, { id: 'quiet', kind: 'title', hidden: true },
      { id: 'sound', kind: 'audio' }, { id: 'silent', kind: 'audio', muted: true },
    ],
    segments: [shot('m1', 'quad', 0, 1), shot('m2', 'clip', 1, 2, { disabled: true }), shot('m3', 'quad', 2, 5)],
    overlays: [
      shot('unseen', 'clip', 2, 3, { track: 'hidden', ...small(-0.3, -0.3) }), shot('unheard', 'clip', 3, 4, { track: 'muted', ...small(0.3, -0.3) }),
      shot('off', 'clip', 4.2, 5, { track: 'muted', disabled: true, ...small(-0.3, 0.3) }),
    ],
    texts: [cue('Shown', 'title', 0, 2, { track: 'text' }), cue('Off', 'title', 2, 5, { track: 'text', disabled: true }), cue('Hidden', 'title', 0, 5, { track: 'quiet', position: 'top' })],
    audio: [
      tone('a', 0, 0.8, { track: 'sound' }), tone('b', 3.5, 4.5, { track: 'sound', disabled: true }), tone('c', 0, 2, { track: 'silent' }),
      tone('d', 4.5, 4.9, { track: 'sound' }),
    ],
  }))
  expect(await s.duration()).toBe(5)
  await s.seek(1.5)
  await s.expectPixel(0.1, 0.1, [32, 88, 128])
  await agrees(s, [0.5, 1.5, 2.5, 3.5, 4.6], [[0, 0.8], [2, 3], [4.5, 4.9]], playing)
})
