import { copyFileSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { results } from './paths'
import { project, shot } from './project'
import { expect, fixture, type Studio } from './studio'

/** A video of its own for each test, because its original is moved away. */
export async function original({}, use: (file: string) => Promise<void>) {
  const folder = realpathSync(mkdtempSync(join(results, 'original-'))), file = join(folder, 'holiday.mp4')
  copyFileSync(fixture('clip.mp4'), file)
  await use(file)
  rmSync(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
}
export const changes = {
  renamed: (file: string) => renameSync(file, file.replace('holiday', 'renamed')),
  deleted: (file: string) => rmSync(file),
}

/** Imports the video, and changes its original once the project is saved. */
export async function importAndMove(s: Studio, file: string, change: (file: string) => void) {
  await s.start()
  await s.page.evaluate(() => addEventListener('change', ({ target }) => Object.assign(window, { imported: (target as HTMLInputElement).files![0] }), { capture: true, once: true }))
  await s.page.getByLabel('Import footage and music').setInputFiles(file)
  await s.idle()
  await expect(s.shots).toHaveCount(1)
  await s.saved()
  const readable = () => s.page.evaluate(() => (window as unknown as { imported: File }).imported.slice(0, 1).arrayBuffer().then(() => true, () => false))
  expect(await readable()).toBe(true)
  // The preview still asks for the original. These tests are about what is saved.
  s.allow(/ERR_FILE_NOT_FOUND/)
  change(file)
  // The page has the file on the disk, and no copy of it.
  expect(await readable()).toBe(false)
}
/** Opens a project file, and changes it once the project is saved. Its media are parts of that file. */
export async function openAndMove(s: Studio, video: string, change: (file: string) => void) {
  const file = video.replace('.mp4', '.mattcut')
  writeFileSync(file, project({ segments: [shot('a', 'clip', 0, 3)] }))
  await s.open()
  await s.page.evaluate(() => addEventListener('change', ({ target }) => {
    const [whole] = (target as HTMLInputElement).files!
    Object.assign(window, { part: new File([whole.slice(100, 1000)], 'part') })
  }, { capture: true, once: true }))
  await s.click('Projects')
  await s.page.getByLabel('Open MattCut project').setInputFiles(file)
  await s.idle()
  await expect(s.shots).toHaveCount(1)
  await s.saved()
  const readable = () => s.page.evaluate(() => (window as unknown as { part: File }).part.slice(0, 1).arrayBuffer().then(() => true, () => false))
  expect(await readable()).toBe(true)
  s.allow(/ERR_FILE_NOT_FOUND/)
  change(file)
  expect(await readable()).toBe(false)
}
const ratio = (s: Studio) => s.page.getByLabel('Canvas aspect ratio')
/** Waits for the end of a save, whether it worked or not. */
const settled = (s: Studio) => expect(s.page.locator('.saved')).toHaveText(/^(Saved locally|Not saved)$/)

export async function oneEdit(s: Studio) {
  await ratio(s).selectOption('9:16')
  await settled(s)
}
export async function severalEdits(s: Studio) {
  await oneEdit(s)
  await s.seek(1.5)
  await s.shots.first().click()
  await s.page.keyboard.press('b')
  await expect(s.shots).toHaveCount(2)
  await settled(s)
  await s.tool('Text')
  await s.page.locator('.title-actions button').filter({ hasText: 'Title' }).click()
  await s.page.getByLabel('Title text').fill('Holiday')
  await settled(s)
}
/** What is in the project after MattCut was started again, and whether the whole video is stored with it. */
export async function content(s: Studio) {
  await s.idle()
  const { texts = [] } = await s.draft()
  const bytes = await s.page.evaluate(async () => {
    const ask = <T>(request: IDBRequest<T>) => new Promise<T>((done, failed) => { request.onsuccess = () => done(request.result); request.onerror = () => failed(request.error) })
    const base = await ask(indexedDB.open('mattcut-studio'))
    const all: { updated: number; clips: { file: File }[] }[] = await ask(base.transaction('projects').objectStore('projects').getAll())
    base.close()
    const [{ file }] = all.sort((a, b) => b.updated - a.updated)[0].clips
    return [...new Uint8Array(await file.arrayBuffer())]
  })
  return {
    ratio: await ratio(s).inputValue(), shots: await s.shots.count(), titles: texts.map(({ text }: { text: string }) => text),
    whole: Buffer.from(bytes).equals(readFileSync(fixture('clip.mp4'))),
  }
}
