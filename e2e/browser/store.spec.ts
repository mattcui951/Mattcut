import type { Page } from '@playwright/test'
import { copyButton, makeCopy, store, stored } from '../cache'
import { test, expect, Studio } from '../studio'

const names = async (page: Page) => Object.keys((await stored(page)).files).sort()
const share = (s: Studio, file: string) => s.page.getByRole('progressbar', { name: 'Preview copy · ' + file }).getAttribute('aria-valuenow').then(Number)
/** Opens the app in a page without the sample in the way, after the store was filled. */
async function fill(page: Page, list: Parameters<typeof store>[1]) {
  await page.goto('/mattcut/demo/1.jpg')
  await store(page, list)
}

test('[STO-01] the start removes files without a record and records without a file, and keeps the rest', async ({ studio: s, page }) => {
  await fill(page, [{ name: 'copy-left', record: false }, { name: 'render-left', record: false }, { name: 'copy-good' }])
  await page.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((ok) => { const request = indexedDB.open('mattcut-cache', 1); request.onsuccess = () => ok(request.result) })
    await new Promise((ok) => {
      const transaction = db.transaction('files', 'readwrite')
      transaction.objectStore('files').put({ name: 'copy-gone', kind: 'copy', size: 5, used: 1 })
      transaction.oncomplete = ok
    })
    db.close()
  })
  await s.open()
  await expect.poll(async () => await stored(page)).toEqual({ files: { 'copy-good': 1 }, records: [{ name: 'copy-good', kind: 'copy', size: 1, used: 1 }] })
})

test('[STO-02] closing the page while a copy is made leaves nothing behind after the next start', async ({ studio: s, page, context }) => {
  await s.start('4k.mp4')
  await copyButton(s, '4k.mp4', 'Make').click()
  await expect.poll(() => share(s, '4k.mp4'), { timeout: 20_000 }).toBeGreaterThan(5)
  expect((await stored(page)).records).toEqual([])
  expect(await names(page)).toHaveLength(1)
  await page.close()
  const next = await context.newPage()
  await next.goto(s.url)
  await expect.poll(async () => await stored(next), { timeout: 15_000 }).toEqual({ files: {}, records: [] })
})

test('[STO-03] two tabs that ask for the same copy make it once', async ({ studio: s, page, context }) => {
  test.setTimeout(90_000)
  await s.start('4k.mp4')
  const other = await context.newPage(), t = new Studio(other)
  await other.goto(s.url)
  await expect(t.shots.first()).toBeVisible()
  let made = 0
  for (const one of [page, other]) one.on('worker', (worker) => { if (worker.url().includes('cache-worker')) made++ })
  await Promise.all([s, t].map((one) => copyButton(one, '4k.mp4', 'Make').click()))
  for (const one of [s, t]) await expect(copyButton(one, '4k.mp4', 'Remove')).toBeVisible({ timeout: 45_000 })
  expect(made).toBe(1)
  expect(await names(page)).toHaveLength(1)
})

test('[STO-04] the size limit removes the files used longest ago, and never one in use', async ({ studio: s, page }) => {
  await s.start('numbers.mp4', 'numbers phone.mp4')
  await makeCopy(s, 'numbers.mp4')
  const [mine] = await names(page)
  // The limit is 10 GB. The file on screen counts as the oldest and largest. The name of the next one is the beginning of its name.
  await store(page, [{ name: mine.slice(0, 9), size: 1e9, used: 2 }, { name: 'copy-c', size: 0.5e9, used: 3 }, { name: 'render-d', kind: 'render', size: 0.5e9, used: 4 }])
  await page.evaluate(async (name) => {
    const db = await new Promise<IDBDatabase>((ok) => { const request = indexedDB.open('mattcut-cache', 1); request.onsuccess = () => ok(request.result) })
    await new Promise((ok) => {
      const transaction = db.transaction('files', 'readwrite')
      transaction.objectStore('files').put({ name, kind: 'copy', size: 8.5e9, used: 1 })
      transaction.oncomplete = ok
    })
    db.close()
  }, mine)
  await makeCopy(s, 'numbers phone.mp4')
  const left = await names(page)
  expect(left).toHaveLength(4)
  expect(left).toEqual(expect.arrayContaining([mine, 'copy-c', 'render-d']))
})

for (const [why, act] of [
  ['the limit is used up by files on screen', async (page: Page) => {
    await page.evaluate(async () => {
      const db = await new Promise<IDBDatabase>((ok) => { const request = indexedDB.open('mattcut-cache', 1); request.onsuccess = () => ok(request.result) })
      await new Promise((ok) => {
        const transaction = db.transaction('files', 'readwrite'), files = transaction.objectStore('files'), all = files.getAll()
        all.onsuccess = () => { for (const one of all.result) files.put({ ...one, size: 10e9 }) }
        transaction.oncomplete = ok
      })
      db.close()
    })
  }],
  ['the storage of the browser is full', async (page: Page, origin: string) => {
    const { usage } = await page.evaluate(() => navigator.storage.estimate())
    await (await page.context().newCDPSession(page)).send('Storage.overrideQuotaForOrigin', { origin, quotaSize: usage! + 300_000 })
  }],
] as const)
  test('[STO-05] a copy without room gives the message and leaves a working editor: ' + why, async ({ studio: s, page }) => {
    await s.start('numbers.mp4', '4k.mp4')
    await makeCopy(s, 'numbers.mp4')
    const before = await names(page)
    await act(page, new URL(page.url()).origin)
    await copyButton(s, '4k.mp4', 'Make').click()
    await expect(s.notice).toHaveText('Not enough free space for this. It needs about 1 MB.')
    await expect(copyButton(s, '4k.mp4', 'Make')).toBeEnabled()
    expect(await names(page)).toEqual(before)
    await s.seek(1)
    await page.keyboard.press('b')
    await s.expectDraft((d) => d.segments.length, 3)
  })

test('[STO-06] the work stops within half a second of playback, and goes on afterwards', async ({ studio: s, page }) => {
  test.setTimeout(90_000)
  await s.start('4k.mp4', 'long.mp4')
  await copyButton(s, '4k.mp4', 'Make').click()
  await expect.poll(() => share(s, '4k.mp4'), { timeout: 20_000 }).toBeGreaterThan(5)
  await page.keyboard.press('p')
  await expect(page.getByTitle('Pause (Space)')).toBeVisible()
  await page.waitForTimeout(500)
  const held = await share(s, '4k.mp4')
  await page.waitForTimeout(1500)
  expect(await share(s, '4k.mp4')).toBe(held)
  expect(held).toBeLessThan(100)
  await page.keyboard.press('k')
  await expect(copyButton(s, '4k.mp4', 'Remove')).toBeVisible({ timeout: 45_000 })
})

for (const [what, take] of [
  ['Web Locks', () => Object.defineProperty(Navigator.prototype, 'locks', { value: undefined })],
  ['private storage', () => Object.defineProperty(StorageManager.prototype, 'getDirectory', { value: undefined })],
] as const)
  test('[STO-07] without ' + what + ' the button is off and says why', async ({ studio: s, page }) => {
    await page.addInitScript(take)
    await s.start('numbers.mp4')
    const button = copyButton(s, 'numbers.mp4', 'Make')
    await expect(button).toBeDisabled()
    await expect(button).toHaveAttribute('title', 'This browser cannot store working copies.')
  })

for (const what of ['an export', 'a recording'])
  test('[STO-08] the work waits during ' + what, async ({ studio: s, page }) => {
    test.setTimeout(90_000)
    await page.addInitScript(() => Object.defineProperty(navigator.mediaDevices, 'getDisplayMedia', { value: async () => {
      const canvas = Object.assign(document.createElement('canvas'), { width: 480, height: 270 }), paint = canvas.getContext('2d')!
      setInterval(() => paint.fillRect(0, 0, Math.random() * 480, 270), 40)
      return canvas.captureStream(30)
    } }))
    await s.start('long.mp4', '4k long.mp4')
    await copyButton(s, '4k long.mp4', 'Make').click()
    await expect.poll(() => share(s, '4k long.mp4'), { timeout: 20_000 }).toBeGreaterThan(3)
    if (what === 'an export') {
      await s.button('Export').click()
      // Large enough to still run at the second look.
      await page.getByLabel('Resolution').selectOption('2160')
      await page.getByLabel('Frame rate').selectOption('60')
    }
    else await s.click('Record media')
    await s.click(what === 'an export' ? 'Export video' : 'Start recording')
    await page.waitForTimeout(500)
    const before = await share(s, '4k long.mp4')
    await page.waitForTimeout(1500)
    expect(await share(s, '4k long.mp4')).toBe(before)
    expect(before).toBeLessThan(100)
    if (what === 'an export') await expect(page.getByLabel('Video export progress')).toBeVisible()
    // Escape cancels both.
    await page.keyboard.press('Escape')
    await expect(copyButton(s, '4k long.mp4', 'Remove')).toBeVisible({ timeout: 45_000 })
  })
