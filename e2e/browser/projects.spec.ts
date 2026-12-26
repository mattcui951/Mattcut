import type { Page } from '@playwright/test'
import { test, expect, type Draft, type Studio } from '../studio'

const list = (s: Studio) => s.page.locator('.projects > .recent').first()
const originals = (s: Studio) => s.page.locator('details.originals:not(.deleted)')
const trash = (s: Studio) => s.page.locator('details.deleted')
const names = (scope: ReturnType<typeof list>) => scope.locator('.draft > :first-child').evaluateAll((all) => all.map((el) => el.querySelector('span')?.firstChild?.textContent ?? el.firstChild!.textContent))
const note = (s: Studio) => s.page.locator('.projects > [role=status]')

/** The stored records, or the list of deleted projects, without going through the app. */
const stored = (page: Page, base = 'mattcut-studio', store = 'projects') => page.evaluate(async ([base, store]) => {
  const db = await new Promise<IDBDatabase>((ok, bad) => { const r = indexedDB.open(base); r.onsuccess = () => ok(r.result); r.onerror = () => bad(r.error) })
  const read = (what: 'getAll' | 'getAllKeys') => new Promise<unknown[]>((ok) => { const r = db.transaction(store).objectStore(store)[what](); r.onsuccess = () => ok(r.result) })
  const [keys, values] = [await read('getAllKeys'), await read('getAll')]
  const version = db.version
  db.close()
  return { version, rows: keys.map((key, i) => ({ key: key as string, value: JSON.parse(JSON.stringify(values[i], (name, value) => (value instanceof File ? value.name : value))) })) }
}, [base, store] as const)
/** Changes one record or one date of deletion directly. */
const write = (page: Page, base: string, store: string, value: unknown, key?: string) => page.evaluate(async ([base, store, value, key]) => {
  const db = await new Promise<IDBDatabase>((ok) => { const r = indexedDB.open(base as string); r.onsuccess = () => ok(r.result) })
  await new Promise<void>((ok) => { const tx = db.transaction(store as string, 'readwrite'); tx.objectStore(store as string).put(value, key as string | undefined); tx.oncomplete = () => ok() })
  db.close()
}, [base, store, value, key] as const)
const record = async (page: Page, name: string) => (await stored(page)).rows.find(({ value }) => value.name === name)

async function make(s: Studio, name: string, ...files: string[]) {
  await s.click('Projects')
  await s.click('New project')
  await expect(s.shots).toHaveCount(0)
  if (files.length) await s.import(...files)
  await s.click('Projects')
  await s.page.getByLabel('Project name').fill(name)
  await s.saved()
  await s.page.keyboard.press('Escape')
}

test('[PROJ-15] a row shows the last change, and Duplicate saves a copy without opening it', async ({ studio: s, page }) => {
  await s.start('clip.mp4')
  await make(s, 'First', 'quad.png')
  await make(s, 'Second')
  await s.click('Projects')
  const before = await record(page, 'First')
  await expect(list(s).locator('.draft', { hasText: 'First' })).toContainText(/\w{3} \d+, \d{4}, \d+:\d\d/)
  await s.button('Duplicate First').click()
  await expect(s.button('Delete First copy')).toBeVisible()
  await expect(page.getByLabel('Project name')).toHaveValue('Second')
  const copy = (await record(page, 'First copy'))!
  expect(copy.key).not.toBe(before!.key)
  // Addresses of files are new each time a project is opened.
  const plain = ({ value }: Draft) => ({ ...value, id: 0, name: 0, updated: 0, revision: 0, clips: value.clips.map((clip: Draft) => ({ ...clip, url: 0 })) })
  expect(plain(copy)).toEqual(plain(before!))
  expect(await record(page, 'First')).toEqual(before)
  // The open project stays the one that MattCut opens next time.
  await page.reload()
  await s.idle()
  await s.click('Projects')
  await expect(page.getByLabel('Project name')).toHaveValue('Second')
  await list(s).getByRole('button', { name: /^First copy/ }).click()
  await expect(s.shots).toHaveCount(1)
  await expect(s.canvas).toBeVisible()
})

test('[PROJ-15] after Duplicate the open project is opened next time, unless another tab deleted it', async ({ studio: s, page, context }) => {
  await s.start('quad.png')
  await make(s, 'Open one')
  const reopened = async () => {
    await page.reload()
    await s.idle()
    await s.click('Projects')
    return page.getByLabel('Project name').inputValue()
  }
  await s.click('Projects')
  const before = (await record(page, 'Open one'))!
  await s.button('Duplicate Open one').click()
  await expect(s.button('Delete Open one copy')).toBeVisible()
  const { updated, ...rest } = (await record(page, 'Open one'))!.value, { updated: earlier, ...kept } = before.value
  expect(rest).toEqual(kept)
  expect(updated).toBeGreaterThan((await record(page, 'Open one copy'))!.value.updated)
  expect(await reopened()).toBe('Open one')
  const other = await context.newPage()
  await other.goto(page.url())
  await other.locator('.projectname').click()
  await other.getByRole('button', { name: 'Delete Open one', exact: true }).click()
  await expect(other.locator('.projects > [role=status]')).toHaveText('Moved to Recently deleted.')
  await other.close()
  await s.button('Duplicate Open one copy').click()
  await expect(s.button('Delete Open one copy copy')).toBeVisible()
  await expect(trash(s)).toContainText('Open one')
  expect(await reopened()).not.toBe('Open one')
})

test('[PROJ-16][PROJ-17] Delete moves a project to Recently deleted and Restore brings it back, with the keyboard alone', async ({ studio: s, page }) => {
  await s.start('clip.mp4')
  await make(s, 'Keep')
  await make(s, 'Open one')
  await s.click('Projects')
  const before = await record(page, 'Keep')
  await expect(trash(s)).toHaveCount(0)
  await s.button('Delete Keep').focus()
  await page.keyboard.press('Enter')
  await expect(note(s)).toHaveText('Moved to Recently deleted.')
  expect(await names(list(s))).not.toContain('Keep')
  await expect(trash(s)).not.toHaveAttribute('open')
  // The dialog is still where the keyboard is.
  expect(await page.evaluate(() => !!document.activeElement?.closest('.modal'))).toBe(true)
  await trash(s).locator('summary').focus()
  await page.keyboard.press('Enter')
  await expect(trash(s)).toContainText('Projects are removed for good after 30 days.')
  await expect(trash(s)).not.toContainText('draft folder')
  expect(await names(trash(s))).toEqual(['Keep'])
  expect(await record(page, 'Keep')).toEqual(before)
  expect((await stored(page)).version).toBe(1)
  await page.reload()
  await s.idle()
  await s.click('Projects')
  await trash(s).locator('summary').click()
  await s.button('Restore Keep').press('Enter')
  await expect(trash(s)).toHaveCount(0)
  expect(await names(list(s))).toContain('Keep')
  expect(await record(page, 'Keep')).toEqual(before)
})

test('[PROJ-18][PROJ-19] Delete forever and Empty ask once, and free the storage', async ({ studio: s, page }) => {
  await s.start()
  for (const name of ['A', 'B', 'C']) await make(s, name, 'long.mp4')
  await make(s, 'Open one')
  const usage = () => page.evaluate(async () => (await navigator.storage.estimate()).usage!)
  await expect.poll(usage).toBeGreaterThan(5_000_000)
  const before = await usage()
  await s.click('Projects')
  for (const name of ['A', 'B', 'C']) await s.button('Delete ' + name).click()
  await expect(note(s)).toBeVisible()
  await trash(s).locator('summary').click()
  await s.button('Delete A forever').click()
  await expect(trash(s).getByRole('alert')).toContainText('This cannot be undone.')
  await expect(s.button('Cancel', trash(s))).toBeFocused()
  await s.button('Cancel', trash(s)).click()
  expect(await names(trash(s))).toHaveLength(3)
  await s.button('Delete A forever').click()
  await s.button('Delete forever', trash(s).getByRole('alert')).click()
  await expect(s.button('Restore A')).toHaveCount(0)
  expect(await record(page, 'A')).toBeUndefined()
  await s.button('Empty', trash(s)).click()
  await expect(trash(s).getByRole('alert')).toContainText('This cannot be undone.')
  await s.button('Delete forever', trash(s).getByRole('alert')).click()
  await expect(trash(s)).toHaveCount(0)
  expect((await stored(page)).rows.map(({ value }) => value.name).filter((name) => /^[ABC]$/.test(name))).toEqual([])
  expect((await stored(page, 'mattcut-trash', 'deleted')).rows).toEqual([])
  await expect.poll(usage, { timeout: 30_000 }).toBeLessThan(before / 2)
  console.log('storage in MB', (before / 1e6).toFixed(1), 'to', ((await usage()) / 1e6).toFixed(1))
})

/** The list has one row, the new empty project, and that is the open one. */
async function onlyNew(s: Studio) {
  await expect.poll(() => names(list(s))).toEqual(['Untitled edit'])
  await expect(list(s).locator('.draft .lucide-check')).toHaveCount(1)
  await expect(s.page.getByLabel('Project name')).toHaveValue('Untitled edit')
}

test('[PROJ-16] deleting the open project opens the newest other one, or an empty one', async ({ studio: s, page }) => {
  await s.open()
  await make(s, 'Older')
  await make(s, 'Newer', 'quad.png')
  await make(s, 'Open one')
  await s.click('Projects')
  await s.button('Delete Open one').click()
  await expect(page.getByLabel('Project name')).toHaveValue('Newer')
  await expect(note(s)).toHaveText('Moved to Recently deleted.')
  await expect(s.button('Delete Open one', list(s))).toHaveCount(0)
  const rows = await names(list(s))
  expect(new Set([...rows, 'Untitled edit']).size, 'every row has a name of its own').toBe(rows.length + 1)
  for (const name of rows) {
    await s.button('Delete ' + name, list(s)).click()
    await expect(s.button('Delete ' + name, list(s))).toHaveCount(0)
  }
  await onlyNew(s)
  await page.keyboard.press('Escape')
  await expect(s.shots).toHaveCount(0)
})

test('[PROJ-16] the empty project after the last one is in the list, also when its first save takes a while', async ({ studio: s, page }) => {
  await s.open()
  await s.click('Projects')
  await expect(list(s).locator('.draft')).toHaveCount(1)
  await page.evaluate(() => {
    const put = IDBObjectStore.prototype.put
    let first = true
    IDBObjectStore.prototype.put = function (value, key) {
      if (first && this.name === 'projects' && value.name === 'Untitled edit') {
        first = false
        const until = performance.now() + 700, hold = () => { if (performance.now() < until) this.get('none').onsuccess = hold }
        hold()
      }
      return key === undefined ? put.call(this, value) : put.call(this, value, key)
    }
  })
  await list(s).getByTitle('Delete').click()
  await onlyNew(s)
})

test('[PROJ-16] a save that is running or comes late does not bring a deleted project back', async ({ studio: s, page }) => {
  // Every save takes a while.
  await page.addInitScript(() => {
    const put = IDBObjectStore.prototype.put
    IDBObjectStore.prototype.put = function (value, key) {
      if (this.name === 'projects') {
        const until = performance.now() + 700, hold = () => { if (performance.now() < until) this.get('none').onsuccess = hold }
        hold()
      }
      return key === undefined ? put.call(this, value) : put.call(this, value, key)
    }
  })
  await s.open()
  await make(s, 'Busy one', 'quad.png')
  await page.getByLabel('Flip horizontally').click()
  await s.click('Projects')
  await page.getByLabel('Project name').fill('Busy two')
  await page.getByLabel('Project name').fill('Busy three')
  await list(s).getByTitle('Delete').first().click()
  await expect(note(s)).toHaveText('Moved to Recently deleted.', { timeout: 15_000 })
  await page.waitForTimeout(1500)
  await page.reload()
  await s.idle()
  await s.click('Projects')
  expect((await names(list(s))).filter((name) => name!.startsWith('Busy'))).toEqual([])
  await trash(s).locator('summary').click()
  expect((await names(trash(s))).filter((name) => name!.startsWith('Busy'))).toHaveLength(1)
})

test('[PROJ-16] a save from another tab brings a deleted project back, and it is saved here again too', async ({ studio: s, page, context }) => {
  await s.start('quad.png')
  await make(s, 'Shared', 'quad.png')
  const other = await context.newPage()
  await other.goto(page.url())
  await expect(other.locator('.projectname')).toHaveText('Shared')
  await expect(other.locator('.wait')).toHaveCount(0)
  await s.click('Projects')
  await s.button('Delete Shared').click()
  await expect(note(s)).toHaveText('Moved to Recently deleted.')
  await other.getByLabel('Flip horizontally').click()
  await expect(other.locator('.saved')).toHaveText('Saved locally')
  await other.close()
  await page.keyboard.press('Escape')
  await s.click('Projects')
  await list(s).getByRole('button', { name: /^Shared/ }).click()
  await s.idle()
  await page.getByLabel('Flip vertically').click()
  await s.saved()
  await expect.poll(async () => (await s.draft('Shared')).segments[0].visual).toMatchObject({ mirrorX: true, mirrorY: true })
})

test('[PROJ-17][PROJ-18] 30 days after the deletion a project goes for good, and without a list nothing does', async ({ studio: s, page }) => {
  await s.open()
  for (const name of ['Old', 'Young', 'Odd']) await make(s, name)
  await make(s, 'Open one')
  const day = 24 * 60 * 60 * 1000, ids: Record<string, string> = {}
  for (const name of ['Old', 'Young', 'Odd']) {
    const { key, value } = (await record(page, name))!
    ids[name] = key
    await write(page, 'mattcut-studio', 'projects', { ...value, updated: Date.now() - 40 * day })
  }
  await write(page, 'mattcut-trash', 'deleted', Date.now() - 31 * day, ids.Old)
  await write(page, 'mattcut-trash', 'deleted', Date.now() - 29 * day, ids.Young)
  await write(page, 'mattcut-trash', 'deleted', 'yesterday', ids.Odd)
  await page.reload()
  await s.idle()
  await expect.poll(() => record(page, 'Old')).toBeUndefined()
  await s.click('Projects')
  await trash(s).locator('summary').click()
  expect(await names(trash(s))).toEqual(['Young'])
  expect(await names(list(s))).toContain('Odd')
  await write(page, 'mattcut-trash', 'deleted', Date.now() - 31 * day, ids.Young)
  await page.addInitScript(() => {
    const open = indexedDB.open.bind(indexedDB)
    indexedDB.open = (name: string, version?: number) => {
      if (name === 'mattcut-trash') throw new DOMException('Unreadable', 'UnknownError')
      return open(name, version)
    }
  })
  await page.reload()
  await s.idle()
  await s.click('Projects')
  expect(await names(list(s))).toEqual(expect.arrayContaining(['Young', 'Odd']))
  await expect(trash(s)).toHaveCount(0)
  await s.button('Delete Young').click()
  await expect(note(s)).toHaveText('Unreadable')
  expect(await names(list(s))).toContain('Young')
})

test('[PROJ-15][PROJ-16] an old draft, its original and its copy can be duplicated and deleted in every order', async ({ studio: s, page }) => {
  test.slow()
  await s.start('quad.png')
  await make(s, 'Open one')
  const { value } = (await record(page, 'Open one'))!
  const { formatVersion, tracks, magnet, follow, ...old } = value
  const plain = { ...old, name: 'Old', updated: 1000 }
  const shown = async () => {
    await page.keyboard.press('Escape')
    await s.click('Projects')
    // The list of the last time is there first, and the current one a moment later.
    await page.waitForTimeout(300)
    for (const one of [originals(s), trash(s)]) if (await one.count() && await one.getAttribute('open') === null) await one.locator('summary').click()
    return { list: (await names(list(s))).filter((n) => n!.startsWith('Old')), originals: await names(originals(s)), trash: await names(trash(s)) }
  }
  const put = (id: string, more: Draft = {}) => write(page, 'mattcut-studio', 'projects', { ...plain, id, ...more })
  const forever = async () => {
    await s.button('Empty', trash(s)).click()
    await s.button('Delete forever', trash(s).getByRole('alert')).click()
    await expect(trash(s)).toHaveCount(0)
  }
  await test.step('duplicating the old draft makes an upgraded copy and leaves it alone', async () => {
    await put('old-1')
    await shown()
    await s.button('Duplicate Old').click()
    await expect(s.button('Delete Old copy')).toBeVisible()
    const copy = (await record(page, 'Old copy'))!.value
    expect([copy.formatVersion, copy.upgradedFrom, copy.magnet]).toEqual([3, undefined, true])
    expect((await stored(page)).rows.find(({ key }) => key === 'old-1')!.value).toEqual({ ...plain, id: 'old-1' })
    expect(await shown()).toEqual({ list: ['Old copy', 'Old'], originals: [], trash: [] })
    await s.button('Delete Old copy').click()
    await expect(note(s)).toBeVisible()
    await shown()
    await forever()
  })
  const upgraded = () => put('new-1', { ...value, id: 'new-1', name: 'Old upgraded', updated: 2000, upgradedFrom: 'old-1' })
  await test.step('the copy goes first', async () => {
    await upgraded()
    expect(await shown()).toEqual({ list: ['Old upgraded'], originals: ['Old'], trash: [] })
    await s.button('Delete Old upgraded').click()
    await expect(note(s)).toBeVisible()
    expect(await shown()).toEqual({ list: [], originals: ['Old'], trash: ['Old upgraded'] })
    await forever()
    expect(await shown()).toEqual({ list: ['Old'], originals: [], trash: [] })
  })
  await test.step('the original goes first', async () => {
    await upgraded()
    await shown()
    await s.button('Delete Old').click()
    await expect(note(s)).toBeVisible()
    expect(await shown()).toEqual({ list: ['Old upgraded'], originals: [], trash: ['Old'] })
    await s.button('Restore Old').click()
    await expect(trash(s)).toHaveCount(0)
    expect(await shown()).toEqual({ list: ['Old upgraded'], originals: ['Old'], trash: [] })
    await s.button('Delete Old').click()
    await expect(note(s)).toBeVisible()
    await s.button('Delete Old upgraded').click()
    await expect(s.button('Delete Old upgraded')).toHaveCount(0)
    expect((await shown()).trash.sort()).toEqual(['Old', 'Old upgraded'])
    await s.button('Delete Old upgraded forever').click()
    await s.button('Delete forever', trash(s).getByRole('alert')).click()
    await expect(s.button('Restore Old upgraded')).toHaveCount(0)
    await s.button('Restore Old').click()
    await expect(trash(s)).toHaveCount(0)
    expect(await shown()).toEqual({ list: ['Old'], originals: [], trash: [] })
  })
})

test('[PROJ-17] the list says that files in a connected draft folder stay', async ({ studio: s, page }) => {
  await page.addInitScript(() => {
    ;(window as unknown as { showDirectoryPicker: unknown }).showDirectoryPicker = async () => {
      const root = await navigator.storage.getDirectory()
      const folder = await root.getDirectoryHandle('Drafts', { create: true })
      Object.assign(Object.getPrototypeOf(folder), { queryPermission: async () => 'granted', requestPermission: async () => 'granted' })
      return folder
    }
  })
  await s.start('quad.png')
  await make(s, 'Gone')
  await make(s, 'Open one')
  await s.click('Projects')
  await s.click('Choose drafts folder')
  await expect(page.locator('.draft-folder-path')).toContainText('Connected')
  const files = () => page.evaluate(async () => {
    const folder = await (await navigator.storage.getDirectory()).getDirectoryHandle('Drafts'), names: string[] = []
    for await (const name of (folder as unknown as { keys: () => AsyncIterable<string> }).keys()) names.push(name)
    return names.sort()
  })
  await expect.poll(async () => (await files()).length).toBeGreaterThan(0)
  await list(s).getByRole('button', { name: /^Gone/ }).click()
  await s.idle()
  await s.click('Projects')
  await expect.poll(async () => (await files()).length).toBeGreaterThan(1)
  const before = await files()
  await s.button('Delete Gone').click()
  await expect(note(s)).toBeVisible()
  await trash(s).locator('summary').click()
  await expect(trash(s)).toContainText('Projects are removed for good after 30 days. Files in your draft folder stay there.')
  await s.button('Empty', trash(s)).click()
  await s.button('Delete forever', trash(s).getByRole('alert')).click()
  await expect(trash(s)).toHaveCount(0)
  expect(await files()).toEqual(before)
})

/** Reloads as a person does, and keeps the page when the browser asks. */
async function refusedReload(page: Page) {
  const asked = page.waitForEvent('dialog')
  await page.evaluate(() => { setTimeout(() => location.reload()) })
  const question = await asked
  expect(question.type()).toBe('beforeunload')
  await question.dismiss()
}
test('[PROJ-22] the browser asks before a reload during a save, and both edits are there after it', async ({ studio: s, page }) => {
  await s.start('clip.mp4')
  await s.editsBeingSaved()
  await refusedReload(page)
  await s.saved()
  // With everything saved it does not ask.
  const asked: string[] = []
  page.on('dialog', (dialog) => {
    asked.push(dialog.type())
    void dialog.accept()
  })
  await page.reload()
  expect(asked).toEqual([])
  await s.expectBothEdits()
})
test('[PROJ-23] the browser asks when a number is still being typed, which is an edit then', async ({ studio: s, page }) => {
  await s.start('quad.png')
  await page.getByLabel('Length (s)').fill('2.5')
  await refusedReload(page)
  await s.expectDraft((d) => d.segments[0].end, 2.5)
})
