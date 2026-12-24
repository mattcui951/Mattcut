import { test, expect, fixture, type Draft, type Studio } from '../studio'
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import type { Page, TestInfo } from '@playwright/test'
import { openProject, pack, project, shot } from '../project'
import { copyButton, expectVideos, makeCopy, numbered, playing, store, stored, watchVideos } from '../cache'

const quality = (s: Studio, name: 'Automatic' | 'Full') => s.page.getByLabel('Preview quality').selectOption(name)

for (const [name, file, edge] of [
  ['a constant frame rate', 'numbers.mp4', 720], ['an uneven frame rate', 'numbers uneven.mp4', 720], ['a phone held upright', 'numbers phone.mp4', 720],
  ['a first frame after the start', 'numbers late.mp4', 720], ['sound that is longer than the picture', 'numbers long sound.mp4', 720], ['a small video without color tags', 'numbers untagged.mp4', 544],
] as const)
  test(`a preview copy shows the same frames in the same colors: ${name}`, async ({ studio: s, page }) => {
    await watchVideos(page)
    const sideways = file.includes('phone')
    await s.start(file)
    if (sideways) await page.getByLabel('Canvas aspect ratio').selectOption('9:16')
    await makeCopy(s, file)
    await page.keyboard.press('Home')
    const seen = new Set<number>()
    for (let i = 0; i < 20; i++) {
      await s.expectTime((i * 6) / 30, 0.001)
      await expectVideos(page, 540)
      const copy = await numbered(s, sideways)
      await quality(s, 'Full')
      await expectVideos(page, edge)
      const source = await numbered(s, sideways)
      // After the end Chrome jumps to the picture before the last one of the original. Its playback stays on the last one.
      if (file === 'numbers long sound.mp4' && i > 9) source.frame = 59
      expect(copy.frame, `frame at ${i * 6}/30`).toBe(source.frame)
      const away = Math.max(...source.colors.flatMap((color, n) => color.map((value, c) => Math.abs(value - copy.colors[n][c]))))
      expect(away, `colors at ${i * 6}/30: ${JSON.stringify([source.colors, copy.colors])}`).toBeLessThanOrEqual(3)
      seen.add(source.frame)
      await quality(s, 'Automatic')
      await page.getByLabel('Preview quality').blur()
      await page.keyboard.press('Alt+ArrowRight')
      await page.keyboard.press('ArrowRight')
    }
    expect(seen.size).toBeGreaterThan(9)
  })

const until = (s: Studio, time: number) => expect.poll(() => s.time(), { intervals: [50] }).toBeGreaterThan(time)

/** A page of the app's own origin without the app. */
const elsewhere = (page: Page) => page.goto('/mattcut/demo/1.jpg')
/** Opens the page again with other content in the copies that it made. */
async function falsify(s: Studio, file?: string) {
  const { records } = await stored(s.page)
  await elsewhere(s.page)
  const bytes = file ? [...readFileSync(fixture(file))] : [1, 2, 3]
  await store(s.page, records.map(({ name }) => ({ name, bytes })))
  await s.page.goto(s.url)
  await s.idle()
}
const frames = (path: string) => execFileSync('ffmpeg', ['-v', 'error', '-i', path, '-map', '0:v', '-f', 'framemd5', '-'], { maxBuffer: 1e8 }).toString()

test('export, freeze frame, scene detection and saving read the original, whatever a copy shows', async ({ studio: s, page }) => {
  test.setTimeout(120_000)
  await s.start('large scenes.mp4')
  const before = frames((await s.exportVideo()).path)
  await page.keyboard.press('Escape')
  const save = async () => readFileSync((await s.download(() => page.keyboard.press('Control+s'))).path)
  const saved = await save()
  await makeCopy(s, 'large scenes.mp4')
  expect(await save()).toEqual(saved)
  await falsify(s, 'wrong.mp4')
  await s.expectPixel(0.5, 0.5, [0, 255, 0])
  expect(frames((await s.exportVideo()).path)).toBe(before)
  await page.keyboard.press('Escape')
  await s.expectPixel(0.5, 0.5, [0, 255, 0])

  await page.locator('.right').getByTitle('Split at scene changes').click()
  const dialog = s.dialog('Split at scene changes')
  await s.button('Find scene changes', dialog).click()
  await expect(dialog.getByRole('status')).toHaveText(/^([6-9]|\d\d) scene changes found/, { timeout: 30_000 })
  await page.keyboard.press('Escape')

  await page.keyboard.press('Shift+F')
  await s.expectDraft((d) => d.clips.length, 2)
  const still = await page.locator('.asset img').last().evaluate((image: HTMLImageElement) => {
    const one = new OffscreenCanvas(1, 1).getContext('2d')!
    one.drawImage(image, 0, 0, 1, 1)
    return Array.from(one.getImageData(0, 0, 1, 1).data)
  })
  expect(still[1] - still[0]).toBeLessThan(200)
  await page.keyboard.press('Control+z')
  await s.expectDraft((d) => d.clips.length, 1)
  const again = await save()
  // The playhead moved since.
  expect(again.length).toBe(saved.length)
  expect(again.subarray(-1_000_000)).toEqual(saved.subarray(-1_000_000))
})

test('sync by sound listens to the originals, because a copy has no sound', async ({ studio: s }, info) => {
  await s.open()
  const names = ['large one.mp4', 'large two.mp4']
  await openProject(s, info, pack({
    formatVersion: 3, song: null, audio: [], clips: names.map((name, index) => ({ id: 'c' + index, index, name })),
    scene: {
      name: 'Cameras', ratio: '16:9', transition: 'cut', zoom: false, emphasis: 'all', beats: [], duration: 0, magnet: true, texts: [],
      follow: { text: false, audio: false, overlay: false }, options: { every: 4, strongOnly: false, minDuration: 0.2, maxDuration: 8, seed: 0 },
      tracks: [{ id: 'main', kind: 'main' }, { id: 'o1', kind: 'overlay' }],
      segments: [shot('one', 'c0', 0, 25)], overlays: [shot('two', 'c1', 0, 20, { track: 'o1' })],
    },
  }, names))
  for (const name of names) await makeCopy(s, name)
  await falsify(s, 'wrong.mp4')
  await s.expectPixel(0.5, 0.5, [0, 255, 0])
  for (const [i, id] of ['one', 'two'].entries()) await s.item(id).click({ position: { x: 30, y: 9 }, modifiers: i ? ['Control'] : [] })
  await s.page.getByRole('region', { name: 'Selected items' }).getByRole('button', { name: 'Sync by sound' }).click()
  await expect(s.notice).toHaveText('Synced 1 item.', { timeout: 30_000 })
  await s.expectDraft((d) => Math.abs(d.overlays[0].start - d.overlays[0].offset - d.segments[0].start + d.segments[0].offset - 7.345) < 0.005, true)
})

test('the preview changes between copy and original during playback without an empty picture', async ({ studio: s, page }) => {
  await watchVideos(page)
  await s.start('numbers.mp4')
  await makeCopy(s, 'numbers.mp4')
  await quality(s, 'Full')
  await page.getByLabel('Preview quality').blur()
  await page.keyboard.press('Home')
  await expectVideos(page, 720)
  const seen = await playing(s, async () => {
    await page.keyboard.press('p')
    await until(s, 1)
    await quality(s, 'Automatic')
    await expectVideos(page, 540)
    await quality(s, 'Full')
    await expectVideos(page, 720)
    await expect(page.getByTitle('Play (Space)')).toBeVisible()
  })
  const list = seen.map(({ frame }) => frame)
  expect(list).not.toContain(-1)
  // The end stands still at the last picture of the timeline.
  expect(list.filter((frame, i) => frame < list[i - 1])).toEqual([])
  expect(Math.max(...list)).toBeGreaterThan(115)
})

test('a copy that ends before its clip holds its last picture, and a longer shot begins again', async ({ studio: s, page }, info) => {
  await watchVideos(page)
  await s.open()
  await openProject(s, info, project({ segments: [shot('a', 'clip', 0, 6)] }, 'numbers long sound.mp4'))
  await makeCopy(s, 'numbers long sound.mp4')
  await expectVideos(page, 540)
  const seen = await playing(s, async () => {
    await page.keyboard.press('p')
    await until(s, 5.2)
    await page.keyboard.press('k')
  })
  const list = seen.map(({ frame }) => frame)
  expect(list).not.toContain(-1)
  // From 2 to 4.2 seconds the last picture stays.
  const held = seen.filter(({ frame }) => frame === 59)
  expect(held.at(-1)!.at - held[0].at).toBeGreaterThan(1900)
  expect(list.filter((frame, i) => frame < list[i - 1])).toHaveLength(1)
  expect(list.at(-1)).toBeGreaterThan(20)
})

test('a copy that cannot be played gives way to the original, and nothing is reported', async ({ studio: s, page }) => {
  await watchVideos(page)
  await s.start('numbers.mp4')
  await makeCopy(s, 'numbers.mp4')
  await falsify(s)
  await expectVideos(page, 720)
  await s.expectPixel(0.06, 0.7, [200, 60, 40])
  await expect(copyButton(s, 'numbers.mp4', 'Make')).toBeEnabled()
  await expect.poll(async () => (await stored(page)).files).toEqual({})
  await expect(s.notice).toHaveCount(0)
  await makeCopy(s, 'numbers.mp4')
  await expectVideos(page, 540)
})

test('a transparent video has no preview copy, and small videos, pictures and the sample have no button', async ({ studio: s, page }) => {
  await s.open()
  await expect(page.locator('.copybutton')).toHaveCount(0)
  await s.start('clear.webm', 'clip.mp4', 'quad.png')
  await expect(page.locator('.copybutton')).toHaveCount(1)
  await copyButton(s, 'clear.webm', 'Make').click()
  await expect(s.notice).toHaveText('A preview copy cannot be made for clear.webm.')
  await expect.poll(async () => (await stored(page)).files).toEqual({})
  await expect(copyButton(s, 'clear.webm', 'Make')).toBeEnabled()
})

test('the button makes, cancels and removes a copy with the keyboard, and stays in view on a large video', async ({ studio: s, page }) => {
  await s.start('4k.mp4', 'numbers.mp4')
  const large = copyButton(s, '4k.mp4', 'Make'), other = copyButton(s, 'numbers.mp4', 'Make')
  await page.mouse.move(700, 5)
  await expect(large).toHaveCSS('opacity', '1')
  await expect(large).toHaveAttribute('title', 'Make preview copy · 4k.mp4')
  await expect(other).toHaveCSS('opacity', '0')
  await other.focus()
  await expect(other).toHaveCSS('opacity', '1')
  await large.focus()
  await page.keyboard.press('Enter')
  const cancel = copyButton(s, '4k.mp4', 'Cancel')
  await expect(cancel).toBeFocused()
  const ring = page.getByRole('progressbar', { name: 'Preview copy · 4k.mp4' })
  await expect.poll(async () => Number(await ring.getAttribute('aria-valuenow')), { timeout: 20_000 }).toBeGreaterThan(5)
  await page.keyboard.press('Enter')
  await expect(large).toBeFocused()
  await expect(ring).toHaveCount(0)
  await expect.poll(async () => (await stored(page)).files).toEqual({})
  await page.keyboard.press('Enter')
  const remove = copyButton(s, '4k.mp4', 'Remove')
  await expect(remove).toBeFocused({ timeout: 45_000 })
  await expect(remove).toHaveCSS('color', 'rgb(255, 145, 109)')
  await page.keyboard.press('Enter')
  await expect(large).toBeFocused()
  await expect.poll(async () => await stored(page)).toEqual({ files: {}, records: [] })
})

test('large videos get their copies by themselves after an import and when a project opens', async ({ studio: s, page }) => {
  test.setTimeout(120_000)
  const choose = (value: string) => page.evaluate((value) => localStorage.setItem('mattcut-preview-copies', value), value)
  await s.start('4k.mp4', 'numbers.mp4')
  await choose('auto')
  await page.reload()
  await s.idle()
  await expect(copyButton(s, '4k.mp4', 'Remove')).toBeVisible({ timeout: 45_000 })
  await expect(copyButton(s, 'numbers.mp4', 'Make')).toBeAttached()
  await copyButton(s, '4k.mp4', 'Remove').click()
  await expect(copyButton(s, '4k.mp4', 'Make')).toBeVisible()
  // A copy that someone removed is not made again by an edit.
  await page.keyboard.press('b')
  await page.waitForTimeout(500)
  await expect(copyButton(s, '4k.mp4', 'Make')).toBeVisible()
  await s.click('Projects')
  await s.click('New project')
  await s.import('4k.mp4')
  await expect(copyButton(s, '4k.mp4', 'Remove')).toBeVisible({ timeout: 45_000 })
})

test('a project shares a copy with another project that uses the same video', async ({ studio: s, page }) => {
  await s.start('numbers.mp4')
  await makeCopy(s, 'numbers.mp4')
  await s.click('Projects')
  await s.click('New project')
  await s.import('numbers.mp4')
  await expect(copyButton(s, 'numbers.mp4', 'Remove')).toBeAttached()
  expect(Object.keys((await stored(page)).files)).toHaveLength(1)
})
