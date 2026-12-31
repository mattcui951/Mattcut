import { execFileSync } from 'node:child_process'
import { join } from 'node:path'
import type { Route, TestInfo } from '@playwright/test'
import { test, expect, type RGB, type Studio } from '../studio'
import { openProject, project, shot } from '../project'
import { renderAll, renderedLines, stored, watchVideos } from '../cache'
import { versionOneApp } from '../paths'

const red: RGB = [255, 0, 0], blue: RGB = [0, 0, 255], yellow: RGB = [255, 255, 0], green: RGB = [0, 128, 0]
const near = (color: number[], wanted: RGB) => color.every((value, i) => Math.abs(value - wanted[i]) <= 60)

/** One pixel of every frame of a video. */
function pixels(path: string) {
  const raw = execFileSync('ffmpeg', ['-v', 'error', '-i', path, '-vf', 'format=rgb24,crop=2:2:160:90', '-fps_mode', 'passthrough', '-f', 'rawvideo', 'pipe:1'])
  return Array.from({ length: raw.length / 12 }, (_, i) => [...raw.subarray(i * 12, i * 12 + 3)])
}
async function open(s: Studio, info: TestInfo, data: Buffer) {
  await s.open()
  await openProject(s, info, data)
}
const shows = (s: Studio, color: RGB) => s.expectPixel(0.25, 0.25, color, 60)

/** Twenty whole files of 0.9 s in a row. Their starts are added up, so that many lie a hair after their frame. */
const twenty = () => {
  let end = 0
  return Array.from({ length: 20 }, (_, i) => shot('s' + i, i % 2 ? 'other' : 'clip', end, (end += 0.9)))
}

test('twenty whole clips in a row: every frame and the sound at each cut belong to the right clip, in the export and by stepping', async ({ studio: s, page }, info) => {
  test.setTimeout(120_000)
  const segments = twenty()
  expect(segments.filter(({ start }) => start > Math.round(start * 30) / 30).length, 'cuts a hair late').toBeGreaterThan(5)
  await open(s, info, project({ segments }, 'begins tone.mov', 'begins silent.mp4'))

  for (let cut = 1; cut < 20; cut++) {
    const [first, body, before] = cut % 2 ? [yellow, green, blue] : [red, blue, green]
    await page.keyboard.press('Shift+ArrowRight')
    await shows(s, first)
    await page.keyboard.press('ArrowLeft')
    await shows(s, before)
    await page.keyboard.press('ArrowRight')
    await shows(s, first)
    await page.keyboard.press('ArrowRight')
    await shows(s, body)
    await page.keyboard.press('ArrowLeft')
  }

  const { path } = await s.exportVideo()
  const frames = pixels(path)
  expect(frames.length).toBe(20 * 27)
  const wrong = frames.flatMap((color, i) => {
    const [first, rest] = Math.floor(i / 27) % 2 ? [yellow, green] : [red, blue]
    return near(color, i % 27 ? rest : first) ? [] : [`${i}: ${color}`]
  })
  expect(wrong, 'frames that do not belong to their clip').toEqual([])

  // Every other clip has a tone, so the sound changes at each cut together with the picture.
  const raw = execFileSync('ffmpeg', ['-v', 'error', '-i', path, '-ac', '1', '-ar', '48000', '-f', 'f32le', 'pipe:1'], { maxBuffer: 64 * 1024 * 1024 })
  const samples = new Float32Array(raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.length))
  const loud = (from: number, to: number) => {
    const part = samples.subarray(Math.round(from * 48000), Math.round(to * 48000))
    return Math.sqrt(part.reduce((sum, one) => sum + one * one, 0) / part.length) > 0.03
  }
  for (let cut = 1; cut < 20; cut++) {
    const at = cut * 0.9, toneAfter = cut % 2 === 0
    expect([loud(at - 0.04, at - 0.01), loud(at + 0.01, at + 0.04)], `the sound at the cut at ${at} s`).toEqual([!toneAfter, toneAfter])
  }
})

test('a project stored with a cut a hair after frame 60, where the file ends, shows the next clip there', async ({ studio: s, page }, info) => {
  const cut = 2.0000000000000027
  await open(s, info, project({ segments: [shot('old', 'clip', 0, cut), shot('new', 'other', cut, cut + 0.9)] }, 'begins 2s.mp4', 'begins silent.mp4'))
  await page.keyboard.press('Shift+ArrowRight')
  await shows(s, yellow)
  const { path } = await s.exportVideo()
  const frames = pixels(path)
  for (const [frame, color] of [[0, red], [59, blue], [60, yellow], [61, green]] as const)
    expect(near(frames[frame], color), `frame ${frame} is ${frames[frame]}`).toBe(true)

  // The playhead put on frame 60 rests on the stored cut, and Freeze frame takes the new clip.
  await page.keyboard.press('Escape')
  await page.keyboard.press('Home')
  for (let i = 0; i < 60; i++) await page.keyboard.press('ArrowRight')
  await page.keyboard.press('Shift+F')
  await s.idle()
  await s.expectDraft((d) => d.segments.length, 3)
  await s.expectDraft((d) => d.clips.at(-1).name, 'begins silent frame 0-02-00.png')
  await shows(s, yellow)
})

const late = 2.0000000000000027
/** A clip that begins a hair after frame 60, one second into its file. */
for (const [what, scene] of Object.entries({
  'at normal speed': { segments: [shot('old', 'other', 0, late), shot('new', 'clip', late, 2.9, { offset: 1 })] },
  'at twice the speed': { segments: [shot('old', 'other', 0, late), shot('new', 'clip', late, 2.9, { offset: 1, speed: 2 })] },
  'as an overlay': {
    tracks: [{ id: 'o1', kind: 'overlay' }], segments: [shot('old', 'other', 0, 2.9)],
    overlays: [shot('new', 'clip', late, 2.9, { offset: 1, track: 'o1' })],
  },
}))
  test(`a clip that starts a hair late with an offset on a picture gives that picture, not the one before, ${what}`, async ({ studio: s }, info) => {
    await open(s, info, project(scene, 'turns at 1s.mp4', 'begins silent.mp4'))
    const { path } = await s.exportVideo()
    const color = pixels(path)[60]
    expect(near(color, blue), `frame 60 is ${color}`).toBe(true)
  })

test('a part rendered before, with version 1, is not used again and is rendered anew', async ({ studio: s, page }, info) => {
  test.setTimeout(120_000)
  const address = /\/mattcut\/(assets\/.*)?$/
  const before = (route: Route) => route.fulfill({ path: join(versionOneApp, new URL(route.request().url()).pathname.replace(/^\/mattcut\//, '') || 'index.html') })
  await page.route(address, before)
  await open(s, info, project({ segments: [shot('old', 'clip', 0, 2.0000000000000027), shot('new', 'other', 2.0000000000000027, 2.9)] }, 'begins 2s.mp4', 'begins silent.mp4'))
  await renderAll(s, 1)
  const old = Object.keys((await stored(page)).files)
  expect(old).toHaveLength(1)

  await page.unroute(address, before)
  await s.open()
  await expect(renderedLines(s)).toHaveCount(0)
  await renderAll(s, 1)
  expect(Object.keys((await stored(page)).files).filter((name) => !old.includes(name)), 'rendered anew').toHaveLength(1)
})

test('a video whose footage ends in a transition stands on its last picture, in the export, by stepping and while it plays', async ({ studio: s, page }, info) => {
  // Red for one second, then blue to the end of the file. Beginning again would show red.
  await watchVideos(page)
  const segments = [shot('old', 'clip', 0, 4), shot('new', 'other', 4, 8, { transition: 'wipe-left', transitionDuration: 3 })]
  await open(s, info, project({ segments }, 'turns at 1s.mp4', 'begins silent.mp4'))
  // The wipe comes from the right, so the left of the picture still shows the first video.
  const { path } = await s.exportVideo()
  const frames = pixels(path)
  for (let frame = 118; frame <= 128; frame++) expect(near(frames[frame], blue), `frame ${frame} is ${frames[frame]}`).toBe(true)
  await page.keyboard.press('Escape')

  await page.keyboard.press('Shift+ArrowRight')
  for (let frame = 120; frame <= 128; frame++) {
    await s.expectTime(frame / 30, 0.001)
    await shows(s, blue)
    await page.keyboard.press('ArrowRight')
  }

  await page.keyboard.press('Home')
  await page.keyboard.press('Shift+ArrowRight')
  await page.keyboard.press('Alt+ArrowLeft')
  await page.keyboard.press('Alt+ArrowLeft')
  await s.expectTime(110 / 30, 0.001)
  await shows(s, blue)
  await page.evaluate(() => {
    const all = window as unknown as { __videos: HTMLVideoElement[]; __seeks: number }
    all.__seeks = 0
    for (const video of all.__videos) video.addEventListener('seeking', () => all.__seeks++)
  })
  const seen = page.evaluate(() => new Promise<number[][]>((done) => {
    const canvas = document.querySelector<HTMLCanvasElement>('.preview canvas')!, out: number[][] = []
    const copy = new OffscreenCanvas(1, 1).getContext('2d', { willReadFrequently: true })!
    const began = performance.now()
    const step = () => {
      const [, seconds, pictures] = document.querySelector<HTMLElement>('.times')!.innerText.split('/')[0].split(':').map(Number)
      copy.drawImage(canvas, -Math.round(canvas.width * 0.05), -Math.round(canvas.height * 0.25))
      out.push([seconds * 30 + pictures, ...copy.getImageData(0, 0, 1, 1).data.slice(0, 3)])
      if (seconds * 30 + pictures >= 190 || performance.now() - began > 10_000) done(out)
      else requestAnimationFrame(step)
    }
    step()
  }))
  await page.keyboard.press('Space')
  const played = await seen
  await page.keyboard.press('Space')
  expect(played.at(-1)![0]).toBeGreaterThanOrEqual(190)
  expect(played.filter(([, ...color]) => !near(color, blue)), 'pictures that are not the blue end of the first video').toEqual([])
  // A video that stands is paused. Left running, it would be sent back with nearly every picture.
  expect(await page.evaluate(() => (window as unknown as { __seeks: number }).__seeks), 'jumps of the videos').toBeLessThan(20)
})
