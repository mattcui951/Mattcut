import { readFileSync } from 'node:fs'
import type { Page } from '@playwright/test'
import { test, expect, fixture, type Studio } from '../studio'

declare global { interface Window { unreadable: number; saves: number } }

/** Lets the search for projects fail so many times in every new page, and counts what is saved. Projects can be saved only when just the `list` fails. */
const breakSearch = (page: Page, times: number, what: 'storage' | 'list' = 'storage') => page.addInitScript(([times, what]) => {
  Object.assign(window, { unreadable: times, saves: 0 })
  const open = indexedDB.open.bind(indexedDB), put = IDBObjectStore.prototype.put
  indexedDB.open = (name, version) => {
    if (what === 'storage' && name === 'mattcut-studio' && window.unreadable-- > 0) throw new DOMException('Unreadable', 'UnknownError')
    return open(name, version)
  }
  const { openCursor } = IDBObjectStore.prototype
  IDBObjectStore.prototype.openCursor = function (...values) {
    if (what === 'list' && this.name === 'projects' && window.unreadable-- > 0) throw new DOMException('Unreadable', 'UnknownError')
    return openCursor.apply(this, values)
  }
  IDBObjectStore.prototype.put = function (...values) {
    if (this.name === 'projects') window.saves++
    return put.apply(this, values)
  }
}, [times, what] as const)
const message = (s: Studio) => s.dialog('Your projects could not be read')
const saves = (page: Page) => page.evaluate(() => window.saves)
const names = (page: Page) => page.evaluate(async () => {
  if (!(await indexedDB.databases()).some(({ name }) => name === 'mattcut-studio')) return []
  window.unreadable = 0
  const db = await new Promise<IDBDatabase>((ok, bad) => { const r = indexedDB.open('mattcut-studio'); r.onsuccess = () => ok(r.result); r.onerror = () => bad(r.error) })
  const all = await new Promise<{ name: string }[]>((ok, bad) => { const r = db.transaction('projects').objectStore('projects').getAll(); r.onsuccess = () => ok(r.result); r.onerror = () => bad(r.error) })
  db.close()
  return all.map(({ name }) => name).sort()
})
async function told(s: Studio) {
  await expect(message(s)).toBeVisible({ timeout: 30_000 })
  await expect(message(s)).toContainText('MattCut could not read the projects saved here. It has not changed or deleted anything.')
  await expect(message(s).getByRole('button')).toHaveText(['Try again', 'Continue without saved projects'])
  await s.idle()
  await expect(s.shots).toHaveCount(0)
  expect(await saves(s.page)).toBe(0)
}

/** The sample was deleted, and with the clock ahead so long ago that a start removes it for good. */
const deleteSample = (page: Page) => page.evaluate(async () => {
  const db = await new Promise<IDBDatabase>((ok) => { const r = indexedDB.open('mattcut-studio'); r.onsuccess = () => ok(r.result) })
  const trash = await new Promise<IDBDatabase>((ok) => { const r = indexedDB.open('mattcut-trash'); r.onsuccess = () => ok(r.result) })
  const sample = await new Promise<{ id: string }>((ok) => {
    const r = db.transaction('projects').objectStore('projects').getAll()
    r.onsuccess = () => ok(r.result.find(({ name }: { name: string }) => name === 'Teton Sunrise'))
  })
  await new Promise<void>((ok) => { const tx = trash.transaction('deleted', 'readwrite'); tx.objectStore('deleted').put(Date.now() + 1, sample.id); tx.oncomplete = () => ok() })
  db.close()
  trash.close()
})

test('[START-01] a search for projects that fails once says so, and Try again opens the last project', async ({ studio: s, page }) => {
  await s.start('quad.png')
  await expect.poll(() => names(page)).toEqual(['Teton Sunrise', 'Untitled edit'])
  await breakSearch(page, 1)
  await page.reload()
  await told(s)
  await s.click('Try again')
  await expect(message(s)).toHaveCount(0)
  await expect(s.shots).toHaveCount(1)
  await expect(page.locator('.projectname')).toHaveText('Untitled edit')
  await s.saved()
  expect(await names(page)).toEqual(['Teton Sunrise', 'Untitled edit'])
})

test('[START-02] while every search fails the message stays, and nothing is opened, saved or removed', async ({ studio: s, page }) => {
  await s.start('quad.png')
  await deleteSample(page)
  await page.clock.setFixedTime(Date.now() + 31 * 24 * 60 * 60 * 1000)
  await breakSearch(page, 1000)
  await page.reload()
  await told(s)
  for (let i = 0; i < 2; i++) {
    const left = await page.evaluate(() => window.unreadable)
    await s.click('Try again')
    await expect.poll(() => page.evaluate(() => window.unreadable)).toBeLessThan(left)
    await told(s)
  }
  await test.step('no key, click or file gets past it', async () => {
    await page.keyboard.press('Escape')
    await page.keyboard.press('Escape')
    await page.mouse.click(5, 5)
    await page.keyboard.press('Shift+M')
    await page.locator('.app').dispatchEvent('drop', {
      dataTransfer: await page.evaluateHandle(() => {
        const data = new DataTransfer()
        data.items.add(new File(['1\n00:00:00,000 --> 00:00:01,000\nHello'], 'words.srt'))
        return data
      }),
    })
    await told(s)
    await expect(s.lane('texts')).toHaveCount(0)
  })
  expect(await names(page)).toEqual(['Teton Sunrise', 'Untitled edit'])
})

test('[START-03] with no projects the sample opens, also after a search that failed first', async ({ studio: s, page }) => {
  await breakSearch(page, 1)
  await page.goto(s.url)
  await told(s)
  expect(await names(page)).toEqual([])
  await s.click('Try again')
  await expect(page.locator('.projectname')).toHaveText('Teton Sunrise', { timeout: 30_000 })
  await expect(message(s)).toHaveCount(0)
  await s.saved()
  expect(await names(page)).toEqual(['Teton Sunrise'])
})

test('[START-05] without the saved projects an empty one opens that can be used and saved, and nothing old is touched', async ({ studio: s, page }) => {
  test.slow()
  await s.start('quad.png')
  await deleteSample(page)
  const now = Date.now()
  await page.clock.setFixedTime(now + 31 * 24 * 60 * 60 * 1000)
  await breakSearch(page, 1000, 'list')
  await page.reload()
  await told(s)
  await s.click('Continue without saved projects')
  await expect(message(s)).toHaveCount(0)
  await expect(page.locator('.projectname')).toHaveText('Untitled edit')
  await expect(s.shots).toHaveCount(0)
  await s.import('quad.png', 'brown.png')
  await expect(s.shots).toHaveCount(2)
  await s.exportVideo()
  await page.keyboard.press('Escape')
  await s.saved()
  const all = ['Teton Sunrise', 'Untitled edit', 'Untitled edit']
  expect(await names(page)).toEqual(all)
  const list = page.locator('.recent:not(details) .draft'), unread = s.dialog('Projects').getByText('Your projects could not be read')
  await test.step('Projects says that they cannot be read, and lists them once they can', async () => {
    await page.evaluate(() => { window.unreadable = 1 })
    await s.click('Projects')
    await expect(unread).toBeVisible()
    await expect(list).toHaveCount(0)
    await page.keyboard.press('Escape')
    await s.click('Projects')
    await expect(list).toHaveCount(2)
    await expect(unread).toHaveCount(0)
    expect(await names(page)).toEqual(all)
  })
  await test.step('after a restart all of them are there', async () => {
    // Before the day on which the deleted one goes.
    await page.clock.setFixedTime(now + 24 * 60 * 60 * 1000)
    await page.addInitScript(() => { window.unreadable = 0 })
    await page.reload()
    await s.idle()
    await expect(s.shots).toHaveCount(2)
    await s.click('Projects')
    await expect(list).toHaveCount(2)
    await expect(page.locator('details.deleted .draft')).toContainText(['Teton Sunrise'])
    expect(await names(page)).toEqual(all)
  })
})

test('[START-06] without the saved projects MattCut can be used also when nothing can be saved', async ({ studio: s, page }) => {
  await breakSearch(page, 1e6)
  await page.goto(s.url)
  await told(s)
  await s.click('Continue without saved projects')
  await expect(page.locator('.saved')).toHaveText('Not saved')
  await s.import('quad.png')
  await expect(s.shots).toHaveCount(1)
  await s.exportVideo()
  await expect(page.locator('.saved')).toHaveText('Not saved')
  expect(await saves(page)).toBe(0)
})

test('[START-07] without the saved projects a project file can be opened', async ({ studio: s, page }) => {
  await s.start('quad.png', 'brown.png')
  await s.click('Projects')
  const { path } = await s.download(() => s.click('Save file'))
  await breakSearch(page, 1000, 'list')
  await page.reload()
  await told(s)
  await s.click('Continue without saved projects')
  await s.click('Projects')
  await page.getByLabel('Open MattCut project').setInputFiles({ name: 'mine.mattcut', mimeType: '', buffer: readFileSync(path) })
  await s.idle()
  await expect(s.shots).toHaveCount(2)
  await s.saved()
})

test('[START-08] the message is used with the keyboard, and on a phone Try again is on top', async ({ studio: s, page }) => {
  await breakSearch(page, 1000)
  await page.goto(s.url)
  await told(s)
  const again = s.button('Try again'), go = s.button('Continue without saved projects')
  await expect(again).toBeFocused()
  await page.keyboard.press('Escape')
  await page.keyboard.press('Escape')
  await expect(message(s)).toBeVisible()
  await expect(again).toBeFocused()
  await page.keyboard.press('Tab')
  await expect(go).toBeFocused()
  await page.keyboard.press('Shift+Tab')
  await expect(again).toBeFocused()
  const boxes = async () => [(await again.boundingBox())!, (await go.boundingBox())!]
  let [first, second] = await boxes()
  expect([first.y, second.x + second.width < first.x]).toEqual([second.y, true])
  await page.setViewportSize({ width: 390, height: 844 });
  [first, second] = await boxes()
  expect([first.y + first.height < second.y, first.x, first.width]).toEqual([true, second.x, second.width])
  await page.keyboard.press('Tab')
  await page.keyboard.press('Enter')
  await expect(message(s)).toHaveCount(0)
  await expect(page.locator('.projectname')).toHaveText('Untitled edit')
})
