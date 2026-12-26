import { readFileSync } from 'node:fs'
import type { Page } from '@playwright/test'
import { test, expect, patchWorker, probe, privateExports, Studio } from '../studio'

const panel = (s: Studio) => s.dialog('Export video')
const link = (s: Studio) => panel(s).getByRole('link', { name: /^Download / })
const close = (s: Studio) => panel(s).getByTitle('Close').click()
async function render(s: Studio) {
  await s.click('Export')
  await s.click('Export video')
  await expect(link(s)).toBeVisible({ timeout: 50_000 })
}
/** Position of a top-level box in an MP4 or MOV file. */
function box(bytes: Buffer, type: string) {
  for (let at = 0; at < bytes.length; ) {
    if (bytes.toString('latin1', at + 4, at + 8) === type) return at
    const size = bytes.readUInt32BE(at)
    at += size === 1 ? Number(bytes.readBigUInt64BE(at + 8)) : size || bytes.length
  }
  return -1
}
const plays = (page: Page) =>
  page.evaluate(async () => {
    const video = document.createElement('video')
    video.muted = true
    video.src = document.querySelector<HTMLAnchorElement>('.export-actions a[download]')!.href
    await video.play()
    await new Promise((later) => setTimeout(later, 500))
    return video.currentTime
  })

for (const [format, video, audio] of [['mp4', 'h264', 'aac'], ['mov', 'h264', 'aac'], ['webm', 'vp9', 'opus']])
  test(`a ${format} export is written to private storage, plays, and is removed with the panel`, async ({ studio: s, page }) => {
    await s.start('clip.mp4')
    await s.click('Export')
    await panel(s).getByLabel('Format').selectOption(format)
    await s.click('Export video')
    await expect(link(s)).toBeVisible({ timeout: 50_000 })
    const [stored, ...others] = await privateExports(page)
    expect(others).toEqual([])
    expect(stored.name).toMatch(new RegExp(`^[0-9a-f-]{36}\\.${format}$`))
    expect(await plays(page)).toBeGreaterThan(0.1)
    const file = await s.download(() => link(s).click())
    const bytes = readFileSync(file.path)
    expect(bytes.length).toBe(stored.size)
    const info = probe(file.path)
    expect(info).toMatchObject({ width: 1280, height: 720, video, audio })
    expect(Math.abs(info.duration - 3)).toBeLessThan(0.1)
    if (format !== 'webm') {
      expect(box(bytes, 'moov')).toBeGreaterThan(0)
      expect(box(bytes, 'moov')).toBeLessThan(box(bytes, 'mdat'))
    }
    await close(s)
    await expect.poll(() => privateExports(page), afterDownload).toEqual([])
  })

/** The file stays 10 seconds after a click on Download, so that the browser can open it. */
const afterDownload = { timeout: 15_000 }

test('closing the panel right after Download still saves the whole file', async ({ studio: s, page }) => {
  await s.start('long.mp4')
  await render(s)
  const [{ size }] = await privateExports(page)
  const file = await s.download(() =>
    page.evaluate(() => {
      document.querySelector<HTMLAnchorElement>('.export-actions a[download]')!.click()
      document.querySelector<HTMLButtonElement>('dialog[open] [title="Close"], [role=dialog] [title="Close"]')!.click()
    }))
  await expect.poll(() => privateExports(page), afterDownload).toEqual([])
  expect(readFileSync(file.path).length).toBe(size)
  expect(Math.abs(probe(file.path).duration - 10)).toBeLessThan(0.1)
})

test('closing the panel during Save as still saves the whole file', async ({ studio: s, page }) => {
  await page.addInitScript(() => {
    Object.assign(window, {
      showSaveFilePicker: async () => {
        const handle = await (await navigator.storage.getDirectory()).getFileHandle('saved.mp4', { create: true })
        const open = handle.createWritable.bind(handle)
        // A slow disk, so that the panel is gone before the copy starts.
        handle.createWritable = async () => { await new Promise((later) => setTimeout(later, 1000)); return open() }
        return handle
      },
    })
  })
  await s.start('clip.mp4')
  await render(s)
  const [{ size }] = await privateExports(page)
  await s.click('Save as…')
  await close(s)
  await expect.poll(() => privateExports(page)).toEqual([])
  expect(await page.evaluate(async () => (await (await (await navigator.storage.getDirectory()).getFileHandle('saved.mp4')).getFile()).size)).toBe(size)
})

test('a canceled export leaves no file', async ({ studio: s, page }) => {
  await s.start('long.mp4')
  await s.click('Export')
  await s.click('Export video')
  await expect.poll(async () => (await privateExports(page)).length, { timeout: 30_000 }).toBe(1)
  await s.click('Cancel')
  await expect(panel(s).getByText('Export canceled.')).toBeVisible()
  await expect.poll(() => privateExports(page)).toEqual([])
})

test('a failed export leaves no file', async ({ studio: s, page }) => {
  await patchWorker(page, 'const get = OffscreenCanvas.prototype.getContext; OffscreenCanvas.prototype.getContext = function (type, ...rest) { const gl = get.call(this, type, ...rest); if (type === "webgl2" && !self.found) { self.found = true; setTimeout(() => gl.getExtension("WEBGL_lose_context").loseContext(), 400) } return gl }')
  await s.start('long.mp4')
  await s.click('Export')
  await s.click('Export video')
  await expect(panel(s).getByRole('alert')).toBeVisible({ timeout: 20_000 })
  await expect.poll(() => privateExports(page)).toEqual([])
})

test('a file left by a closed page is removed at the next start', async ({ studio: s, page }) => {
  await s.start('clip.mp4')
  await render(s)
  // A page of the same site that does not start the app.
  const other = await page.context().newPage()
  await other.goto(s.url + 'mark.svg')
  await page.close()
  expect(await privateExports(other)).toHaveLength(1)
  await other.goto(s.url)
  await expect.poll(() => privateExports(other)).toEqual([])
})

test('two tabs do not remove each other\'s result', async ({ studio: s, page }) => {
  await s.start('clip.mp4')
  await render(s)
  const [mine] = await privateExports(page)
  const second = new Studio(await page.context().newPage())
  await second.open()
  await render(second)
  expect(await privateExports(page)).toHaveLength(2)
  await close(second)
  await expect.poll(() => privateExports(page)).toEqual([mine])
  await second.page.reload()
  await expect(second.shots.first()).toBeVisible()
  expect(await privateExports(page)).toEqual([mine])
  expect(readFileSync((await s.download(() => link(s).click())).path).length).toBe(mine.size)
})

// 3 seconds at the 720p target plus 160 kbps of sound, times 1.1.
const fullDisk = 'FileSystemSyncAccessHandle.prototype.write = () => { throw new DOMException("full", "QuotaExceededError") }'
for (const [what, code, cause] of [
  ['too little space is noticed before the export starts', 'StorageManager.prototype.estimate = async () => ({ quota: 4_000_000, usage: 3_000_000 })', /^MattCut can still use 1 MB\.$/],
  ['a disk that fills up ends the export', fullDisk, /^The storage was full after 0 MB\.$/],
  ['a write that stores less than it should ends the export', 'FileSystemSyncAccessHandle.prototype.write = () => 0', /^A write stored only 0 MB of \d+ MB\.$/],
  ['the failure of an encoder before that is told too', `${fullDisk}; const { encode } = VideoEncoder.prototype; VideoEncoder.prototype.encode = function (...args) { if (!self.failed) { self.failed = true; throw Error("Made up.") } return encode.apply(this, args) }`,
    /^The storage was full after 0 MB\. Before that: .*Made up\.$/],
] as const)
  test('[STATE-11] ' + what, async ({ studio: s, page }) => {
    await patchWorker(page, code)
    await s.start('clip.mp4')
    await s.click('Export')
    const tip = await panel(s).getByText(/^MP4 with WebM fallback/).innerText()
    const size = Math.round(((Number(/target (\d+) kbps/.exec(tip)![1]) + 160) * 3 * 1.1) / 8000)
    await s.click('Export video')
    await expect(panel(s).getByRole('alert')).toHaveText(`Not enough free space for this export. It needs about ${size} MB.`)
    await expect(panel(s).locator('.export-message').nth(1)).toHaveText(cause)
    await expect.poll(() => privateExports(page)).toEqual([])
  })

test('[STATE-11] the space message gives gigabytes for a long export', async ({ studio: s, page }) => {
  await patchWorker(page, 'StorageManager.prototype.estimate = async () => ({ quota: 0, usage: 0 })')
  await s.start('clip.mp4')
  await page.getByLabel('Length (s)').fill('120')
  await page.getByLabel('Length (s)').press('Enter')
  await s.saved()
  const seconds = await s.duration()
  await s.click('Export')
  await panel(s).getByLabel('Quality').selectOption('custom')
  await panel(s).getByLabel('Video bitrate (kbps)').fill('100000')
  await s.click('Export video')
  const size = ((100_160_000 * seconds * 1.1) / 8e9).toFixed(1)
  await expect(panel(s).getByRole('alert')).toHaveText(`Not enough free space for this export. It needs about ${size} GB.`)
})

test('a mov export without AAC keeps uncompressed sound', async ({ studio: s }) => {
  await patchWorker(s.page, 'self.AudioEncoder = undefined')
  await s.start('clip.mp4')
  await s.click('Export')
  await panel(s).getByLabel('Format').selectOption('mov')
  await s.click('Export video')
  await expect(link(s)).toBeVisible({ timeout: 50_000 })
  const info = probe((await s.download(() => link(s).click())).path)
  expect(info).toMatchObject({ video: 'h264', audio: 'pcm_s16le' })
  expect(Math.abs(info.duration - 3)).toBeLessThan(0.1)
})

test('without private storage the export stays in memory', async ({ studio: s, page }) => {
  await patchWorker(page, 'StorageManager.prototype.getDirectory = async () => { throw new DOMException("no", "SecurityError") }')
  await s.start('clip.mp4')
  const file = await s.exportVideo()
  expect(await privateExports(page)).toEqual([])
  expect(Math.abs(probe(file.path).duration - 3)).toBeLessThan(0.1)
})
