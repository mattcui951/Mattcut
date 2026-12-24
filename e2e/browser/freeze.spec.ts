import { test, expect, probe, frameBytes, type Draft, type Studio } from '../studio'
import { openProject, project, shot, small } from '../project'

const near = (value: number) => Math.round(value * 1000) / 1000
const times = (list: Draft[] = []) => list.map((one) => [near(one.start), near(one.end)])
/** The pixels of the preview, once they stand still. */
async function pixels(s: Studio) {
  await s.picture()
  const text = await s.canvas.evaluate((canvas: HTMLCanvasElement) => {
    const copy = new OffscreenCanvas(canvas.width, canvas.height).getContext('2d')!
    copy.drawImage(canvas, 0, 0)
    const { data } = copy.getImageData(0, 0, canvas.width, canvas.height)
    let text = ''
    for (let i = 0; i < data.length; i += 4) text += String.fromCharCode(data[i], data[i + 1], data[i + 2])
    return btoa(text)
  })
  return Buffer.from(text, 'base64')
}
/** The limits of the parity tests: the mean difference, and the share of values that are far off. */
function expectSame(a: Buffer, b: Buffer, what: string) {
  expect(a.length, what).toBe(b.length)
  let sum = 0, far = 0
  for (let i = 0; i < a.length; i++) {
    const by = Math.abs(a[i] - b[i])
    sum += by
    if (by > 16) far++
  }
  const mean = sum / a.length, share = far / a.length
  console.log(`${what}: mean ${mean.toFixed(3)}, ${(share * 100).toFixed(3)}% far`)
  expect(mean, what + ', mean').toBeLessThanOrEqual(2)
  expect(share, what + ', far').toBeLessThanOrEqual(0.01)
}

test('[FRZ-01] Freeze frame puts a still of 3 seconds at the playhead, by key, menu and panel', async ({ studio: s, page }) => {
  await s.start('clip.mp4', 'quad.png')
  await s.seek(1.5)
  const ways = {
    key: () => page.keyboard.press('Shift+F'),
    menu: async () => { await page.getByTitle('More').click(); await page.getByRole('menuitem', { name: /^Freeze frame/ }).click() },
    panel: () => page.locator('.right').getByTitle('Freeze frame (Shift+F)').click(),
  }
  for (const [way, act] of Object.entries(ways)) await test.step(way, async () => {
    await s.edits((d) => times(d.segments), async () => { await act(); await s.idle() }, [[0, 1.5], [1.5, 4.5], [4.5, 6], [6, 11]])
    const d = await s.draft(), still = d.clips.at(-1)
    expect([still.name, still.kind, still.width, still.height]).toEqual([expect.stringMatching(/^clip frame 0-01-1[45]\.png$/), 'image', 640, 360])
    expect(d.segments[1].clipId).toBe(still.id)
    expect(d.segments[2].offset).toBeCloseTo(1.5, 3)
    await expect(s.shots.nth(1)).toHaveClass(/selected/)
    await page.keyboard.press('Control+z')
    await s.expectDraft((d) => d.clips.length, 2)
  })
})

test('[FRZ-02] the still is the frame of the video, in the preview and in the export, with speed, an offset, a crop, keyframes and a loop', async ({ studio: s, page }, info) => {
  test.slow()
  await s.open()
  const visual = { cropLeft: 0.1, scale: 0.8, rotation: 10, hue: 60, fit: 'fit' }
  await openProject(s, info, project({
    tracks: [{ id: 'o1', kind: 'overlay' }],
    segments: [shot('looped', 'clip', 0, 4, { offset: 1, speed: 2, visual, visualKeyframes: [{ time: 0, x: -0.2 }, { time: 4, x: 0.2 }] })],
    overlays: [shot('over', 'clip', 1, 4, { track: 'o1', offset: 0.4, ...small(0.3, -0.3) })],
  }))
  // In the second pass of the loop.
  await s.seek(2.5)
  const time = await s.time(), before = await pixels(s)
  await page.keyboard.press('Shift+F')
  await s.idle()
  await s.expectDraft((d) => times(d.segments).length, 3)
  await expect(s.canvas).toBeVisible()
  // The overlay goes on as a video, so the still of the main track is compared without it.
  await page.keyboard.press('Control+z')
  await s.track('Overlay').getByRole('button', { name: 'Hide track' }).click()
  const video = await pixels(s)
  expect(video.equals(before)).toBe(false)
  await page.keyboard.press('Shift+F')
  await s.idle()
  await s.saved()
  expectSame(await pixels(s), video, 'preview')
  const cut = (await s.draft()).segments[1].start
  expect(Math.abs(cut - time)).toBeLessThan(0.034)
  const { path } = await s.exportVideo()
  const size = probe(path)
  expect(size.duration).toBeCloseTo(7, 1)
  // The last frame of the video before the cut is one frame earlier, so compare with the video after the still.
  expectSame(frameBytes(path, cut + 1.5), frameBytes(path, cut + 3 + 0.001), 'export')
})

test('[FRZ-03] an overlay is frozen on its own track, and close to an edge nothing is cut', async ({ studio: s, page }, info) => {
  await s.open()
  await openProject(s, info, project({
    magnet: false, tracks: [{ id: 'o1', kind: 'overlay' }], segments: [shot('m', 'clip', 0, 3), shot('n', 'quad', 4, 6)],
    overlays: [shot('over', 'clip', 1, 3, { track: 'o1', ...small(0.3, -0.3) }), shot('last', 'quad', 3, 5, { track: 'o1', ...small(0.3, -0.3) })],
  }))
  await s.item('over').click()
  await s.seek(2)
  await s.edits((d) => [times(d.segments), times(d.overlays).sort((a, b) => a[0] - b[0]), new Set(d.overlays.map((o: Draft) => o.track)).size],
    async () => { await page.keyboard.press('Shift+F'); await s.idle() }, [[[0, 3], [4, 6]], [[1, 2], [2, 5], [5, 6], [6, 8]], 1])
  await page.keyboard.press('Control+z')
  await page.keyboard.press('Escape')
  await page.keyboard.press('Home')
  await page.keyboard.press('ArrowRight')
  await s.edits((d) => times(d.segments), async () => { await page.keyboard.press('Shift+F'); await s.idle() }, [[0, 3], [3, 6], [7, 9]])
})

test('[FRZ-04] pictures, gaps and missing media say why nothing happens', async ({ studio: s, page }, info) => {
  await s.open()
  await openProject(s, info, project({ magnet: false, segments: [shot('m', 'quad', 0, 3), shot('n', 'clip', 4, 6)] }))
  for (const time of [1, 3.5]) {
    await s.seek(time)
    await page.keyboard.press('Shift+F')
    await expect(s.notice).toHaveText('Move the playhead over a video shot to freeze a frame.')
  }
  await s.saved()
  expect((await s.draft()).segments).toHaveLength(2)
})

test('[FRZ-05] without the worker the page reads the frame itself, and a turned video stays upright', async ({ studio: s, page }) => {
  await page.route(/export-worker/, (route) => route.abort())
  s.allow(/export-worker|ERR_FAILED|Failed to load/)
  await s.start('phone.mp4')
  await s.seek(1)
  const before = await pixels(s)
  await page.keyboard.press('Shift+F')
  await s.idle()
  await s.saved()
  const still = (await s.draft()).clips.at(-1)
  expect([still.width, still.height]).toEqual([360, 640])
  expectSame(await pixels(s), before, 'preview, read by the page')
})
