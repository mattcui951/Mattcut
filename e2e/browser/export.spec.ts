import { readFileSync, statSync } from 'node:fs'
import { test, expect, framePixel, patchWorker, probe, type Studio } from '../studio'

const panel = (s: Studio) => s.dialog('Export video')
async function render(s: Studio) {
  await s.click('Export video')
  const link = panel(s).getByRole('link', { name: /^Download / })
  await expect(link).toBeVisible({ timeout: 50_000 })
  return s.download(() => link.click())
}
const isRed = ([r, g, b]: number[]) => r > 200 && g < 60 && b < 60

for (const [format, extension, video, audio] of [
  ['auto', 'mp4', 'h264', 'aac'], ['mp4', 'mp4', 'h264', 'aac'], ['mov', 'mov', 'h264', 'aac'], ['webm', 'webm', 'vp9', 'opus'],
] as const)
  test(`[EXP-05][EXP-09][EXP-11] ${format} export downloads a playable ${extension}`, async ({ studio: s, page }) => {
    await s.start('clip.mp4')
    await s.click('Export')
    await page.getByLabel('Format').selectOption(format)
    const file = await render(s)
    expect(file.name).toBe('Untitled edit.' + extension)
    const info = probe(file.path)
    expect(info).toMatchObject({ width: 1280, height: 720, fps: 30, video, audio })
    expect(Math.abs(info.duration - 3)).toBeLessThan(0.2)
    expect(isRed(framePixel(file.path, 1, 0.25, 0.25))).toBe(true)
  })

test('[EXP-02] File name is used for the download, with unsafe characters replaced', async ({ studio: s, page }) => {
  await s.start('quad.png')
  await s.click('Export')
  await page.getByLabel('File name').fill('假期 a/b:c?.mp4')
  expect((await render(s)).name).toBe('假期 a_b_c_.mp4')
})

test('[EXP-03] Resolution exports 1080p', async ({ studio: s, page }) => {
  await s.start('clip.mp4')
  await s.click('Export')
  await page.getByLabel('Resolution').selectOption('1080')
  expect(probe((await render(s)).path)).toMatchObject({ width: 1920, height: 1080 })
})

for (const fps of [24, 25, 60])
  test(`[EXP-04] Frame rate exports ${fps} fps`, async ({ studio: s, page }) => {
    await s.start('clip.mp4')
    await s.click('Export')
    await page.getByLabel('Frame rate').selectOption(String(fps))
    const info = probe((await render(s)).path)
    expect(info.fps).toBeCloseTo(fps, 1)
    expect(Math.abs(info.duration - 3)).toBeLessThan(0.2)
  })

test('[EXP-06][EXP-07] Quality and custom bitrate set the encoder target', async ({ studio: s, page }) => {
  await page.addInitScript(() => {
    new BroadcastChannel('rates').onmessage = ({ data }) => (window as unknown as { rates: number[] }).rates.push(data)
  })
  await patchWorker(page, `const configure = VideoEncoder.prototype.configure
    VideoEncoder.prototype.configure = function (config) {
      new BroadcastChannel('rates').postMessage(config.bitrate)
      return configure.call(this, config)
    }`)
  await s.start('clip.mp4')
  await s.click('Export')
  const encoded = async () => {
    await page.evaluate(() => { (window as unknown as { rates: number[] }).rates = [] })
    await s.click('Export video')
    await expect(panel(s).getByRole('link', { name: /^Download / })).toBeVisible({ timeout: 50_000 })
    const rates = await page.evaluate(() => (window as unknown as { rates: number[] }).rates)
    await panel(s).getByTitle('Close').click()
    await s.click('Export')
    return rates.at(-1)
  }
  for (const [quality, rate] of [['auto', 4000], ['small', 2000], ['high', 6000]] as const) {
    await panel(s).getByLabel('Quality').selectOption(quality)
    await expect(panel(s)).toContainText(`Video target ${rate} kbps`)
    expect(await encoded()).toBe(rate * 1000)
  }
  await panel(s).getByLabel('Quality').selectOption('custom')
  const bitrate = page.getByLabel('Video bitrate (kbps)')
  await expect(bitrate).toHaveValue('4000')
  for (const invalid of ['99', '100001', '250.5', '']) {
    await bitrate.fill(invalid)
    await expect(panel(s)).toContainText('Enter a whole number from 100 to 100,000 kbps.')
    await expect(s.button('Export video', panel(s))).toBeDisabled()
  }
  await bitrate.fill('100000')
  await expect(s.button('Export video', panel(s))).toBeEnabled()
  await bitrate.fill('100')
  expect(await encoded()).toBe(100_000)
})

test('[EXP-10] Cancel stops rendering and allows another export', async ({ studio: s }) => {
  await s.start('quad.png')
  await s.page.getByLabel('Length (s)').fill('120')
  await s.page.getByLabel('Length (s)').press('Enter')
  await s.saved()
  await s.click('Export')
  await s.click('Export video')
  await expect(panel(s).getByRole('progressbar')).toBeVisible()
  await expect(panel(s).getByLabel('File name')).toBeDisabled()
  await s.click('Cancel')
  await expect(panel(s).getByRole('status').filter({ hasText: 'Export canceled.' })).toBeVisible()
  await expect(s.button('Export video', panel(s))).toBeEnabled()
})

test('[EXP-12] Save as writes the same file, and reports a failed write', async ({ studio: s, page }) => {
  // The native save dialog is replaced by the browser's private file system.
  await page.addInitScript(() => {
    const w = window as unknown as Record<string, unknown>
    w.mode = 'cancel'
    w.showSaveFilePicker = async (options: { suggestedName: string }) => {
      if (w.mode === 'cancel') throw new DOMException('cancelled', 'AbortError')
      const handle = await (await navigator.storage.getDirectory()).getFileHandle(options.suggestedName, { create: true })
      if (w.mode === 'fail') handle.createWritable = async () => { throw Error('read only') }
      return handle
    }
  })
  await s.start('clip.mp4')
  await s.click('Export')
  const file = await render(s)
  await s.click('Save as…')
  await expect(s.button('Save as…')).toBeEnabled()
  await expect(panel(s).locator('.export-message')).toHaveCount(0)
  await page.evaluate(() => { (window as unknown as { mode: string }).mode = 'fail' })
  await s.click('Save as…')
  await expect(panel(s).getByRole('alert')).toContainText('could not write to that destination')
  await page.evaluate(() => { (window as unknown as { mode: string }).mode = 'save' })
  await s.click('Save as…')
  await expect(panel(s)).toContainText('Saved Untitled edit.mp4')
  const size = await page.evaluate(async () => (await (await (await navigator.storage.getDirectory()).getFileHandle('Untitled edit.mp4')).getFile()).size)
  expect(size).toBe(statSync(file.path).size)
})

test('[STATE-06] export refuses a project whose video is only a still preview', async ({ studio: s, page }) => {
  await s.start('clip.mp4')
  await s.click('Projects')
  const file = await s.download(() => s.click('Save file'))
  // Damage the video bytes inside the project file, as if the codec were unsupported here.
  const bytes = readFileSync(file.path)
  const video = bytes.indexOf('ftyp')
  bytes.fill(0, video - 4, video + 30_000)
  await page.getByLabel('Open MattCut project').setInputFiles({ name: 'offline.mattcut', mimeType: 'application/octet-stream', buffer: bytes })
  await expect(page.getByText('Still preview · relink video')).toBeVisible()
  await expect(s.notice).toContainText('Relink it in Media')
  // Freezing a frame needs the video as well.
  await expect(s.notice).toHaveCount(0, { timeout: 8000 })
  await page.keyboard.press('Shift+F')
  await expect(s.notice).toContainText('Relink it in Media')
  await expect(s.shots).toHaveCount(1)
  await s.click('Export')
  await s.click('Export video')
  await expect(panel(s).getByRole('alert')).toHaveText('Relink unavailable videos in Media before exporting.')
})
