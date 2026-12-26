import { mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { changes, content, importAndMove, oneEdit, openAndMove, original, severalEdits } from '../moved'
import { expect, fixture, test as base, type Studio } from '../studio'

/** The browser of a person keeps its data on the disk. The usual page of the tests keeps it in memory, where a save does not read the media. */
const test = base.extend<{ original: string }>({
  original,
  context: async ({ playwright, launchOptions, viewport, baseURL }, use) => {
    const profile = mkdtempSync(join(tmpdir(), 'mattcut-browser-'))
    const context = await playwright.chromium.launchPersistentContext(profile, { ...launchOptions, viewport, baseURL, serviceWorkers: 'block' })
    await use(context)
    await context.close()
    // The browser holds files a moment longer, and rmSync does not wait for that on Windows.
    await expect(() => rmSync(profile, { recursive: true, force: true })).toPass({ timeout: 20_000 })
  },
})

for (const [how, change] of Object.entries(changes))
  test(`[ORIG-03] an edit is there after a reload when the original of an imported video was ${how}`, async ({ studio: s, original }) => {
    await importAndMove(s, original, change)
    await oneEdit(s)
    await s.page.reload()
    expect(await content(s)).toEqual({ ratio: '9:16', shots: 1, titles: [], whole: true })
  })

test('[ORIG-04] several edits are there after a reload when the original of an imported video was renamed', async ({ studio: s, original }) => {
  await importAndMove(s, original, changes.renamed)
  await severalEdits(s)
  await s.page.reload()
  expect(await content(s)).toEqual({ ratio: '9:16', shots: 2, titles: ['Holiday'], whole: true })
})

/** Two projects: `Trip` has the video and is open, and `Other` is empty. */
async function withOther(s: Studio, file: string) {
  await s.start()
  await s.click('Projects')
  await s.page.getByLabel('Project name').fill('Other')
  await s.saved()
  await s.click('New project')
  await s.click('Projects')
  await s.page.getByLabel('Project name').fill('Trip')
  await s.page.keyboard.press('Escape')
  await s.page.getByLabel('Import footage and music').setInputFiles(file)
  await s.idle()
  await expect(s.shots).toHaveCount(1)
  await s.saved()
}
const nameOf = (s: Studio) => s.page.locator('.projectname')
const openOther = async (s: Studio) => {
  await s.click('Projects')
  await s.page.locator('.projects > .recent').first().getByRole('button', { name: /^Other/ }).click()
}
const breakSaves = (s: Studio, name = 'UnknownError') => s.page.evaluate((name) => {
  const { put } = IDBObjectStore.prototype
  Object.assign(window, { mend: () => { IDBObjectStore.prototype.put = put } })
  IDBObjectStore.prototype.put = () => { throw new DOMException('Made up.', name) }
}, name)
const mend = (s: Studio) => s.page.evaluate(() => (window as unknown as { mend: () => void }).mend())

test('[ORIG-05] an original that is changed, with the same or another size, costs no edit', async ({ studio: s, original }) => {
  await importAndMove(s, original, (file) => writeFileSync(file, Buffer.alloc(readFileSync(file).length, 1)))
  await oneEdit(s)
  await s.saved()
  writeFileSync(original, 'short')
  await s.page.getByLabel('Flip horizontally').click()
  await s.saved()
  await s.page.reload()
  expect(await content(s)).toEqual({ ratio: '9:16', shots: 1, titles: [], whole: true })
})

test('[ORIG-06] undo of a deleted clip brings back its picture after the original was renamed', async ({ studio: s, original }) => {
  await s.start()
  await s.page.getByLabel('Import footage and music').setInputFiles(original)
  await s.idle()
  await s.saved()
  await s.shots.first().click()
  const picture = await s.picture()
  await s.edits((draft) => draft.clips.length, async () => {
    await s.page.keyboard.press('Delete')
    await s.page.getByTitle('Remove holiday.mp4').click()
  }, 0)
  changes.renamed(original)
  await s.page.getByTitle('Undo (Ctrl+Z)').click()
  await s.page.getByTitle('Undo (Ctrl+Z)').click()
  await s.saved()
  await expect(s.shots).toHaveCount(1)
  await expect.poll(() => s.picture()).toBe(picture)
  await s.page.reload()
  expect(await content(s)).toMatchObject({ shots: 1, whole: true })
})

test('[ORIG-07] the preview comes back by itself when it cannot load the original', async ({ studio: s, original }) => {
  await s.start()
  await s.page.getByLabel('Import footage and music').setInputFiles(original)
  await s.idle()
  await s.import('quad.png')
  await expect(s.shots).toHaveCount(2)
  await s.saved()
  await s.seek(1.5)
  const wanted = await s.picture()
  // At the picture behind it the video is closed. The browser keeps what it has read until memory gets short.
  await s.seek(6)
  expect(await s.picture()).not.toBe(wanted)
  const { revision } = await s.draft()
  changes.renamed(original)
  const tools = await s.page.context().newCDPSession(s.page)
  await tools.send('Memory.simulatePressureNotification', { level: 'critical' })
  const failed = s.page.waitForEvent('console', (message) => message.text().includes('ERR_FILE_NOT_FOUND'))
  s.allow(/ERR_FILE_NOT_FOUND/)
  await s.seek(1.5)
  await failed
  await expect.poll(() => s.picture()).toBe(wanted)
  // Nothing was edited, so no save has brought it back.
  expect((await s.draft()).revision).toBe(revision)
})

for (const [name, open] of [
  ['a duplicate', (s: Studio) => s.click('Duplicate')],
  ['a template with the media of the project', async (s: Studio) => {
    await s.page.getByLabel('Template footage').selectOption('project')
    await s.click('Use template')
  }],
] as const)
  test(`[ORIG-14] ${name} has the whole video when its original was renamed after the last save`, async ({ studio: s, original }) => {
    await importAndMove(s, original, changes.renamed)
    const { id } = await s.draft()
    await s.click('Projects')
    await open(s)
    await expect.poll(async () => (await s.draft()).id).not.toBe(id)
    await s.saved()
    await expect(s.notice.filter({ hasText: 'holiday.mp4' })).toHaveCount(0)
    await s.page.reload()
    expect(await content(s)).toMatchObject({ whole: true })
  })

test('[ORIG-15] edits of an opened project file are there after a reload when that file was renamed', async ({ studio: s, original }) => {
  await openAndMove(s, original, changes.renamed)
  await oneEdit(s)
  await s.page.reload()
  expect(await content(s)).toEqual({ ratio: '9:16', shots: 1, titles: [], whole: true })
})

test('[ORIG-08] a project file has the whole video after its original is gone', async ({ studio: s, original }) => {
  await importAndMove(s, original, changes.deleted)
  await s.click('Projects')
  const { path } = await s.download(() => s.click('Save file'))
  const data = readFileSync(path), video = readFileSync(fixture('clip.mp4'))
  expect(data.includes(video)).toBe(true)
})

test('[ORIG-13] a video is exported after the original of its shot was deleted', async ({ studio: s, original }) => {
  await importAndMove(s, original, changes.deleted)
  const { name } = await s.exportVideo()
  expect(name).toMatch(/\.(mp4|webm|mov)$/)
})

test('[ORIG-09] an original that goes before it was stored is named until it is back', async ({ studio: s, original }) => {
  await s.start()
  await breakSaves(s)
  await s.page.getByLabel('Import footage and music').setInputFiles(original)
  await s.idle()
  await expect(s.page.locator('.saved')).toHaveText('Not saved')
  await expect(s.notice.filter({ hasText: 'MattCut keeps trying' }).getByRole('button')).toHaveText(['Try again', 'Save as file'])
  await mend(s)
  const away = original.replace('holiday', 'renamed')
  renameSync(original, away)
  await oneEdit(s)
  const trouble = s.notice.filter({ hasText: '“holiday.mp4” was moved, changed or deleted before MattCut could store it. Your last changes are not saved. Put the file back, or remove it from the project.' })
  await expect(trouble.getByRole('button')).toHaveText(['Try again'])
  await s.click('Projects')
  await expect(trouble).toHaveCount(0)
  await s.click('Save file')
  await expect(s.notice.filter({ hasText: 'The project file was not made, because “holiday.mp4” cannot be found.' })).toBeVisible()
  await s.click('Duplicate')
  await expect(s.notice.filter({ hasText: 'The project was not duplicated, because your last changes are not saved.' })).toBeVisible()
  await s.page.keyboard.press('Escape')
  renameSync(away, original)
  await trouble.getByRole('button', { name: 'Try again' }).click()
  await s.saved()
  await expect(trouble).toHaveCount(0)
  await s.page.reload()
  expect(await content(s)).toEqual({ ratio: '9:16', shots: 1, titles: [], whole: true })
})

test('[ORIG-10] another project opens over unsaved changes only after a question', async ({ studio: s, original }) => {
  await withOther(s, original)
  await breakSaves(s)
  await s.page.getByLabel('Canvas aspect ratio').selectOption('9:16')
  await expect(s.page.locator('.saved')).toHaveText('Not saved')
  const question = s.dialog('Your last changes in “Trip” are not saved. If you open another project now, they are lost.')
  await openOther(s)
  await expect(question.getByRole('button')).toHaveText(['Try again', 'Save as file', 'Keep editing', 'Open without saving'])
  await expect(s.button('Try again', question)).toBeFocused()
  await expect(question.locator('p')).toHaveText([/^Your last changes in “Trip”/, 'MattCut keeps trying. To be safe, save the project as a file.'])
  await expect(question.getByRole('alert')).toHaveCount(0)
  await s.download(() => s.button('Save as file', question).click())
  await expect(question).toBeVisible()
  await s.button('Try again', question).click()
  await expect(question.getByRole('alert')).toHaveText('Still not saved. MattCut keeps trying. To be safe, save the project as a file.')
  await expect(question.locator('p')).toHaveCount(2)
  await s.page.keyboard.press('Escape')
  await expect(question).toHaveCount(0)
  await expect(nameOf(s)).toHaveText('Trip')
  // The Projects dialog is still open.
  await s.click('New project')
  await s.button('Keep editing', question).click()
  await expect(nameOf(s)).toHaveText('Trip')
  await s.page.keyboard.press('Escape')
  await openOther(s)
  await expect(question).toBeVisible()
  await mend(s)
  await s.button('Try again', question).click()
  await expect(nameOf(s)).toHaveText('Other')
  expect((await s.draft('Trip')).ratio).toBe('9:16')
})

for (const [name, reason, fail] of [
  ['a missing file', '“holiday.mp4” was moved, changed or deleted before MattCut could store it. Put the file back, or remove it from the project.', async (s: Studio, file: string) => {
    await breakSaves(s)
    await s.page.getByLabel('Import footage and music').setInputFiles(file)
    await s.idle()
    changes.renamed(file)
  }],
  ['a full disk', 'There is not enough free space, so your last changes are not saved. Free some space, or save the project as a file on another drive.', (s: Studio) => breakSaves(s, 'QuotaExceededError')],
] as const)
  test(`[ORIG-17] the question before another project opens tells of ${name}`, async ({ studio: s, original }) => {
    await s.start()
    await fail(s, original)
    await s.page.getByLabel('Canvas aspect ratio').selectOption('9:16')
    await expect(s.notice.filter({ hasText: reason.slice(0, 30) })).toBeVisible()
    await s.click('Projects')
    await s.click('New project')
    const question = s.dialog('Your last changes in')
    await expect(question.locator('p').nth(1)).toHaveText(reason)
    await expect(question).toHaveAccessibleDescription(reason)
    await s.button('Try again', question).click()
    await expect(question.getByRole('alert')).toHaveText('Still not saved. ' + reason)
  })

test('[ORIG-11] changes that are given up are gone, and the other project is saved as usual', async ({ studio: s, original }) => {
  await withOther(s, original)
  await breakSaves(s)
  await s.page.getByLabel('Canvas aspect ratio').selectOption('9:16')
  await expect(s.page.locator('.saved')).toHaveText('Not saved')
  await openOther(s)
  await expect(s.button('Open without saving')).toBeVisible()
  await mend(s)
  await s.click('Open without saving')
  await expect(nameOf(s)).toHaveText('Other')
  await s.saved()
  await expect(s.notice).toHaveCount(0)
  expect((await s.draft('Trip')).ratio).not.toBe('9:16')
})
