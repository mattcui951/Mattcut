import type { Page } from '@playwright/test'
import { test, expect, type Studio } from '../studio'

declare global { interface Window { unreadable: number; saves: number } }

/** Lets the search for projects fail so many times in every new page, and counts what is saved. */
const breakSearch = (page: Page, times: number) => page.addInitScript((times) => {
  Object.assign(window, { unreadable: times, saves: 0 })
  const open = indexedDB.open.bind(indexedDB), put = IDBObjectStore.prototype.put
  indexedDB.open = (name, version) => {
    if (name === 'mattcut-studio' && window.unreadable-- > 0) throw new DOMException('Unreadable', 'UnknownError')
    return open(name, version)
  }
  IDBObjectStore.prototype.put = function (...values) {
    if (this.name === 'projects') window.saves++
    return put.apply(this, values)
  }
}, times)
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
  await expect(message(s).getByRole('button')).toHaveText(['Try again'])
  await s.idle()
  await expect(s.shots).toHaveCount(0)
  expect(await saves(s.page)).toBe(0)
}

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
  await page.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((ok) => { const r = indexedDB.open('mattcut-studio'); r.onsuccess = () => ok(r.result) })
    const trash = await new Promise<IDBDatabase>((ok) => { const r = indexedDB.open('mattcut-trash'); r.onsuccess = () => ok(r.result) })
    const sample = await new Promise<{ id: string }>((ok) => {
      const r = db.transaction('projects').objectStore('projects').getAll()
      r.onsuccess = () => ok(r.result.find(({ name }: { name: string }) => name === 'Teton Sunrise'))
    })
    // Deleted, and with the clock ahead so long ago that the next start removes it for good.
    await new Promise<void>((ok) => { const tx = trash.transaction('deleted', 'readwrite'); tx.objectStore('deleted').put(Date.now() + 1, sample.id); tx.oncomplete = () => ok() })
    db.close()
    trash.close()
  })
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
