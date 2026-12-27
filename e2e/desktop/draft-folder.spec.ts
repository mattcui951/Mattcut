import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { appendFileSync, chmodSync, copyFileSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { changes, content, importAndMove, oneEdit, original } from '../moved'
import { notOfTheOwner, results } from '../paths'
import { expectCompound, newCompound } from '../project'
import { expect, fixture, probe } from '../studio'
import { test as base, type DesktopStudio } from './app'
import { choose as openProject, Terminal } from './terminal'

const copyMissing = 'A copy is missing in your drafts folder. Click the project name to see why.'
const test = base.extend<{ folder: string; original: string }>({
  original,
  folder: async ({}, use) => {
    // Not in the temporary folder of the system, because Chromium gives no page a folder inside AppData.
    const parent = realpathSync(mkdtempSync(join(results, 'drafts-')))
    const folder = join(parent, 'Drafts')
    mkdirSync(folder)
    await use(folder)
    await expect(() => rmSync(parent, { recursive: true, force: true })).toPass({ timeout: 20_000 })
  },
})

/** The copies in the folder: the name of each project by the name of its file. */
const copies = (folder: string) =>
  Object.fromEntries(readdirSync(folder).filter((name) => name.endsWith('.mattcut')).map((name) => {
    const data = readFileSync(join(folder, name))
    return [name, data.length < 12 ? '' : JSON.parse(data.toString('utf8', 12, 12 + data.readUInt32BE(8))).scene.name as string]
  }))
const names = (folder: string) => Object.values(copies(folder)).sort()
const panel = (s: DesktopStudio) => s.page.locator('.draft-folder')
const word = (s: DesktopStudio) => panel(s).locator('.draft-folder-path span')
/** The word is there, in the colour of the app's error texts. */
async function notSaving(s: DesktopStudio, timeout?: number) {
  await expect(word(s)).toHaveText('Not saving', { timeout })
  await expect(word(s)).toHaveCSS('color', 'rgb(255, 145, 109)')
}
const status = (s: DesktopStudio) => panel(s).getByRole('status')
const rename = (s: DesktopStudio, name: string) => s.page.getByLabel('Project name').fill(name)

/** Makes the pickers choose a real file or folder. Only the system's window is left out: dropping it on the page gives the same handle. */
async function pick(s: DesktopStudio, path: string) {
  await s.page.evaluate(() => {
    const stop = new AbortController()
    const picked = new Promise<unknown>((done) => {
      for (const type of ['dragenter', 'dragover', 'drop'] as const)
        window.addEventListener(type, (event) => {
          event.preventDefault()
          event.stopImmediatePropagation()
          if (type !== 'drop') return
          stop.abort()
          done((event.dataTransfer!.items[0] as unknown as { getAsFileSystemHandle(): Promise<unknown> }).getAsFileSystemHandle())
        }, { capture: true, signal: stop.signal })
    })
    // A refused folder may be refused before the page asks for it.
    picked.catch(() => {})
    Object.assign(window, { showDirectoryPicker: () => picked, showSaveFilePicker: () => picked, showOpenFilePicker: async () => [await picked] })
  })
  const tools = await s.page.context().newCDPSession(s.page)
  for (const type of ['dragEnter', 'dragOver', 'drop'] as const)
    await tools.send('Input.dispatchDragEvent', { type, x: 300, y: 300, data: { items: [], files: [path], dragOperationsMask: 1 } })
  await tools.detach()
}
const closeProjects = (s: DesktopStudio) => s.dialog('Projects').getByTitle('Close').click()
async function choose(s: DesktopStudio, folder: string) {
  await pick(s, folder)
  await s.click('Projects')
  await s.click('Choose drafts folder')
}

/** A project with a picture. The notice about the import is gone, because the next one would be added behind it. */
async function start(s: DesktopStudio) {
  await s.start('quad.png')
  await s.page.getByTitle('Dismiss').click()
  await expect(s.notice).toHaveCount(0)
}

test('[DRAFT-06] copies arrive in a real folder, also after a restart, and open as a project', async ({ launch, folder }) => {
  let s = await launch()
  await s.start('quad.png')
  await choose(s, folder)
  await expect.poll(() => names(folder)).toEqual(['Untitled edit'])
  await expect(word(s)).toHaveText('Connected')
  await expect(word(s)).toHaveCSS('color', 'rgb(172, 175, 185)')
  await rename(s, 'First')
  await expect.poll(() => names(folder)).toEqual(['First'])
  const [file] = Object.keys(copies(folder))
  await s.saved()

  await s.app.close()
  s = await launch(s.profile)
  await s.click('Projects')
  await expect(word(s)).toHaveText('Connected')
  await rename(s, 'Second')
  await expect.poll(() => copies(folder)).toEqual({ [file]: 'Second' })
  await expect(status(s)).toHaveText('Draft saved to folder.')
  await expect(s.notice).toHaveCount(0)

  await s.click('Stop folder saves')
  await s.click('New project')
  await expect(s.shots).toHaveCount(0)
  await s.click('Projects')
  await s.page.getByLabel('Open MattCut project').setInputFiles(join(folder, file))
  await expect(s.shots).toHaveCount(1)
  await expect(s.page.locator('.projectname')).toHaveText('Second')
})

/** Says where MattCut writes, and that it is no folder of the person at this computer, as Windows itself names them. */
async function showTargets(s: DesktopStudio, folder: string) {
  const owned = await s.app.evaluate(({ app }) => [...(['documents', 'desktop', 'downloads'] as const).map((name) => app.getPath(name)), app.getPath('appData') + '/MattCut'])
  notOfTheOwner({ 'The profile with the saved files': s.profile, 'The drafts folder': folder }, owned)
}

test('[DRAFT-06] the copy of a new project with a compound clip opens again', async ({ app: s, folder }) => {
  await showTargets(s, folder)
  await newCompound(s)
  await choose(s, folder)
  await expect(status(s)).toHaveText('Draft saved to folder.')
  const [file] = Object.keys(copies(folder))
  await s.click('Stop folder saves')
  await s.click('New project')
  await expect(s.shots).toHaveCount(0)
  await s.click('Projects')
  await s.page.getByLabel('Open MattCut project').setInputFiles(join(folder, file))
  await expectCompound(s)
})

test('[PROJ-12] the saved file of a new project with a compound clip opens again', async ({ app: s, folder }) => {
  await showTargets(s, folder)
  await newCompound(s)
  await s.click('Projects')
  const { path } = await s.download(() => s.click('Save file'))
  await s.click('New project')
  await expect(s.shots).toHaveCount(0)
  await s.click('Projects')
  await s.page.getByLabel('Open MattCut project').setInputFiles(path)
  await expectCompound(s)
})

test('[DRAFT-07] a missing folder is reported once, and saving goes on when it is back', async ({ app: s, folder }) => {
  await start(s)
  await choose(s, folder)
  await expect(status(s)).toHaveText('Draft saved to folder.')
  await s.page.evaluate(() => {
    const proto = FileSystemDirectoryHandle.prototype, original = proto.getFileHandle
    Object.assign(window, { asked: 0 })
    proto.getFileHandle = function (...words) {
      ;(window as unknown as { asked: number }).asked++
      return original.apply(this, words)
    }
  })
  const asked = () => s.page.evaluate(() => (window as unknown as { asked: number }).asked)
  rmSync(folder, { recursive: true })
  await rename(s, 'Missing')
  await expect(status(s)).toHaveText('Folder save failed for “Missing”. The folder is missing. Bring it back or choose another one.')
  await notSaving(s)
  await closeProjects(s)
  await expect(s.notice).toHaveText(copyMissing)
  await expect(s.notice).toHaveCount(0, { timeout: 12_000 })
  await s.click('Projects')
  const before = await asked()
  await rename(s, 'Still missing')
  await expect.poll(asked).toBeGreaterThan(before)
  await expect(status(s)).toContainText('The folder is missing.')
  await expect(s.notice).toHaveCount(0)

  mkdirSync(folder)
  await s.click('Retry save')
  await expect(status(s)).toHaveText('Draft saved to folder.')
  await expect(word(s)).toHaveText('Connected')
  expect(names(folder)).toEqual(['Still missing'])
  rmSync(folder, { recursive: true })
  await rename(s, 'Missing again')
  await notSaving(s)
  await closeProjects(s)
  await expect(s.notice).toHaveText(copyMissing)
})

test('[DRAFT-08] a folder that may not be written to is reported', async ({ app: s, folder }) => {
  test.skip(process.platform !== 'win32', 'The rights are set with a Windows tool.')
  await start(s)
  // Everyone may read the folder, and nobody may make files or folders in it.
  execFileSync('icacls', [folder, '/deny', '*S-1-1-0:(OI)(CI)(WD,AD)'])
  try {
    await choose(s, folder)
    await expect(status(s)).toHaveText('Folder save failed for “Untitled edit”. MattCut cannot write there. The folder may be read-only, or another program may be using the file.', { timeout: 5000 })
    await notSaving(s)
    await closeProjects(s)
    await expect(s.notice).toHaveText(copyMissing)
  } finally {
    execFileSync('icacls', [folder, '/remove:d', '*S-1-1-0'])
  }
  await s.click('Projects')
  // The next try comes by itself, at the latest 10 seconds after the second one.
  await expect(status(s)).toHaveText('Draft saved to folder.', { timeout: 15_000 })
  await expect(word(s)).toHaveText('Connected')
  expect(names(folder)).toEqual(['Untitled edit'])
})

test('[DRAFT-09] a file that was changed elsewhere stays as it is', async ({ app: s, folder }) => {
  await s.start('quad.png')
  await choose(s, folder)
  await expect(status(s)).toHaveText('Draft saved to folder.')
  const [file] = Object.keys(copies(folder))
  appendFileSync(join(folder, file), 'Changed elsewhere')
  const foreign = readFileSync(join(folder, file))
  const moved = 'The file in the folder was changed elsewhere, so MattCut kept it and now saves to a new file.'
  await rename(s, 'Mine')
  await expect(status(s)).toHaveText(moved)
  await expect(word(s)).toHaveText('Connected')
  await expect.poll(() => names(folder)).toEqual(['Mine', 'Untitled edit'])
  await rename(s, 'Mine again')
  await expect.poll(() => names(folder)).toEqual(['Mine again', 'Untitled edit'])
  await expect(status(s)).toHaveText(moved)
  expect(readFileSync(join(folder, file)).equals(foreign)).toBe(true)
})

test('[DRAFT-10] a full disk is reported, and the last copy stays', async ({ app: s, folder }) => {
  await start(s)
  await choose(s, folder)
  await expect(status(s)).toHaveText('Draft saved to folder.')
  await s.page.evaluate(() => {
    const proto = FileSystemWritableFileStream.prototype, original = proto.write
    proto.write = async function () {
      proto.write = original
      throw new DOMException('The disk is full.', 'QuotaExceededError')
    }
  })
  await rename(s, 'Too large')
  await expect(status(s)).toHaveText('Folder save failed for “Too large”. There is not enough free space.')
  await notSaving(s)
  await closeProjects(s)
  await expect(s.notice).toHaveText(copyMissing)
  expect(names(folder)).toEqual(['Untitled edit'])
  await s.click('Projects')
  await s.click('Retry save')
  await expect(status(s)).toHaveText('Draft saved to folder.')
  expect(names(folder)).toEqual(['Too large'])
})

test('[DRAFT-11] an export is saved to a real file', async ({ app: s, folder }) => {
  test.slow()
  const file = join(folder, 'video.mp4')
  writeFileSync(file, '')
  await s.start('clip.mp4')
  await pick(s, file)
  await s.click('Export')
  await s.click('Export video')
  const dialog = s.dialog('Export video')
  await s.button('Save as…', dialog).click({ timeout: 90_000 })
  await expect(dialog.getByRole('status').filter({ hasText: 'Saved video.mp4' })).toBeVisible()
  const saved = probe(file)
  expect(saved).toMatchObject({ width: 1280, height: 720 })
  expect(saved.duration).toBeCloseTo(3, 0)
})

test('[DRAFT-11] a recording is saved to a real file', async ({ launch, folder }) => {
  test.slow()
  const file = join(folder, 'recording.mp4')
  writeFileSync(file, '')
  const s = await launch(undefined, '--use-fake-device-for-media-stream')
  await s.start()
  await pick(s, file)
  await s.click('Record media')
  const dialog = s.page.getByRole('dialog', { name: /Record media|Review recording/ })
  await dialog.getByText('Camera', { exact: true }).click()
  await s.button('Start recording', dialog).click()
  await expect(s.button('Stop recording', dialog)).toBeVisible({ timeout: 15_000 })
  const live = dialog.getByLabel('Live capture preview')
  const time = () => live.evaluate((video: HTMLVideoElement) => video.currentTime)
  const from = await time()
  await expect.poll(time).toBeGreaterThan(from + 1)
  await s.button('Stop recording', dialog).click()
  await s.button('Save as…', dialog).click()
  await expect(dialog.getByRole('status').filter({ hasText: 'Saved recording.mp4.' })).toBeVisible()
  const saved = probe(file)
  expect(saved.video).toBeTruthy()
  expect(saved.width).toBeGreaterThan(0)
})

test('[DRAFT-12] a linked file is there after a restart without a question, and is missing after it was moved', async ({ launch, folder }) => {
  const file = join(folder, 'linked.mp4'), missing = (s: DesktopStudio) => s.page.locator('.linked-missing')
  copyFileSync(fixture('clip.mp4'), file)
  let s = await launch()
  await s.start()
  await pick(s, file)
  await s.page.locator('.linked-media summary').click()
  await s.click('Link files')
  await expect(s.page.locator('.linked-status')).toHaveText('Linked 1 file.')
  await expect(s.shots).toHaveCount(1)
  await s.saved()
  expect((await s.draft()).clips[0]).toMatchObject({ name: 'linked.mp4', linkedIdentity: { name: 'linked.mp4' } })

  await s.app.close()
  s = await launch(s.profile)
  await expect(s.shots).toHaveCount(1)
  await expect(s.page.locator('.linked-count')).toHaveText('1')
  await expect(missing(s)).toHaveCount(0)
  await s.expectPixel(0.25, 0.25, [255, 0, 0])

  await s.app.close()
  renameSync(file, join(folder, 'moved.mp4'))
  s = await launch(s.profile)
  await expect(s.notice).toHaveText('Video unavailable here. Relink it in Media or try Chrome. Only a still preview is shown.')
  await expect(missing(s)).toHaveText('1 missing')
  await s.click('Restore access to linked.mp4')
  await expect(s.page.locator('.linked-status')).toHaveText('linked.mp4 is missing or has changed. Choose the folder containing the original.')
})

test('[DRAFT-13] a folder that Chromium blocks is explained, and another one can be chosen', async ({ app: s, folder }) => {
  type Restricted = { origin: string; isDirectory: boolean; path: string; webContents: unknown }
  const boxes = async () => (await s.native()).messageBoxes
  /** What the main process answers when Chromium blocks a file or folder. */
  const answers = (change: Partial<Restricted>, fail = false) => s.app.evaluate(async ({ BrowserWindow, dialog, session }, [change, fail]) => {
    const show = dialog.showMessageBox, given: string[] = []
    if (fail) dialog.showMessageBox = async () => { throw Error('No window.') }
    const details = { origin: 'mattcut://app', isDirectory: true, path: 'Blocked', webContents: BrowserWindow.getAllWindows()[0].webContents, ...change }
    session.defaultSession.emit('file-system-access-restricted', {}, details, (answer: string) => given.push(answer))
    await new Promise((done) => setImmediate(done))
    dialog.showMessageBox = show
    return given
  }, [change, fail] as const)
  const before = (await boxes()).length
  const blocked = realpathSync(mkdtempSync(join(tmpdir(), 'mattcut-e2e-blocked-')))
  try {
    await s.start('quad.png')
    await choose(s, blocked)
    await expect.poll(async () => (await boxes()).length).toBe(before + 1)
    expect((await boxes())[before]).toMatchObject({
      type: 'warning',
      message: 'MattCut cannot use this folder.',
      detail: `${blocked}\n\nSystem and program folders, whole drives, and the home and Downloads folders themselves are protected. A new folder inside Documents works.`,
      buttons: ['Choose another', 'Cancel'], defaultId: 0, cancelId: 1,
    })
    await expect(s.button('Choose drafts folder')).toBeEnabled()
    await expect(status(s)).toHaveCount(0)
    await expect(word(s)).toHaveCount(0)
    expect(readdirSync(blocked)).toEqual([])
  } finally {
    rmSync(blocked, { recursive: true, force: true })
  }

  await pick(s, folder)
  await s.click('Choose drafts folder')
  await expect(status(s)).toHaveText('Draft saved to folder.')
  expect(names(folder)).toEqual(['Untitled edit'])

  expect(await answers({ isDirectory: false })).toEqual(['deny'])
  expect((await boxes())[before + 1]).toMatchObject({
    message: 'MattCut cannot use this file.',
    detail: 'Blocked\n\nSystem and program folders are protected. Choose a file in another folder.',
  })
  await s.reply({ box: 0 })
  expect(await answers({})).toEqual(['tryAgain'])
  expect(await answers({}, true)).toEqual(['deny'])
  const shown = (await boxes()).length
  expect(await answers({ webContents: null })).toEqual(['deny'])
  expect(await answers({ origin: 'https://example.com' })).toEqual(['deny'])
  expect((await boxes()).length).toBe(shown)
})

/** Lets closing a file fail as when another program reads it: the first times, or always. */
const failToClose = (s: DesktopStudio, times: number) => s.page.evaluate((times) => {
  const proto = FileSystemWritableFileStream.prototype, original = proto.close
  Object.assign(window, { closings: 0 })
  proto.close = async function () {
    if (++(window as unknown as { closings: number }).closings > times) return original.call(this)
    await this.abort()
    throw new DOMException('The state had changed.', 'InvalidStateError')
  }
}, times)
const closed = (s: DesktopStudio) => s.page.evaluate(() => (window as unknown as { closings: number }).closings)

test('[DRAFT-14] a copy arrives by itself when another program used the file for a moment', async ({ app: s, folder }) => {
  await start(s)
  await choose(s, folder)
  await expect(status(s)).toHaveText('Draft saved to folder.')
  await failToClose(s, 1)
  await rename(s, 'In use')
  await expect.poll(() => closed(s)).toBe(1)
  expect(names(folder)).toEqual(['Untitled edit'])
  await expect(word(s)).toHaveText('Saving…')
  await expect(status(s)).toHaveCount(0)
  await closeProjects(s)
  await expect.poll(() => names(folder)).toEqual(['In use'])
  expect(await closed(s)).toBe(2)
  await expect(s.notice).toHaveCount(0)
})

test('[DRAFT-14] a file that stays in use is reported after three tries', async ({ app: s, folder }) => {
  await start(s)
  await choose(s, folder)
  await expect(status(s)).toHaveText('Draft saved to folder.')
  await failToClose(s, Infinity)
  await rename(s, 'In use')
  await expect.poll(() => closed(s)).toBe(2)
  await expect(word(s)).toHaveText('Saving…')
  await expect(status(s)).toHaveCount(0)
  await notSaving(s, 15_000)
  await expect(status(s)).toHaveText('Folder save failed for “In use”. MattCut cannot write there. The folder may be read-only, or another program may be using the file.')
  expect(await closed(s)).toBe(3)
  expect(names(folder)).toEqual(['Untitled edit'])
})

test('[DRAFT-15] the notice does not cover the reason in the panel, and is shown once', async ({ app: s, folder }) => {
  const away = folder + ' away', openByName = () => s.page.locator('.projectname').click()
  await start(s)
  await choose(s, folder)
  await expect(status(s)).toHaveText('Draft saved to folder.')

  // Trouble that begins and ends while the dialog is open is not said.
  renameSync(folder, away)
  await rename(s, 'Away')
  await notSaving(s)
  await expect(s.notice).toHaveCount(0)
  renameSync(away, folder)
  await s.click('Retry save')
  await expect(word(s)).toHaveText('Connected')
  await closeProjects(s)
  await expect(s.notice).toHaveCount(0)

  // Trouble that is still there is said once, right after closing.
  await openByName()
  renameSync(folder, away)
  await rename(s, 'Away again')
  await notSaving(s)
  await expect(s.notice).toHaveCount(0)
  await closeProjects(s)
  await expect(s.notice).toHaveText(copyMissing)
  await openByName()
  await expect(s.notice).toHaveCount(0)
  await expect(status(s)).toContainText('The folder is missing.')
  await closeProjects(s)
  await expect(s.notice).toHaveCount(0)

  // After folder saves were stopped there is no trouble.
  await openByName()
  await s.click('Stop folder saves')
  await closeProjects(s)
  await expect(s.notice).toHaveCount(0)
})

test('[DRAFT-15] opening the dialog leaves another sentence of the notice', async ({ app: s, folder }) => {
  await s.start()
  await choose(s, folder)
  await expect(status(s)).toHaveText('Draft saved to folder.')
  await closeProjects(s)
  rmSync(folder, { recursive: true })
  await s.import('quad.png')
  await expect(s.notice).toHaveText('Media imported. ' + copyMissing)
  await s.click('Projects')
  await expect(s.notice).toHaveText('Media imported.')
  await expect(status(s)).toContainText('The folder is missing.')
  await expect(s.notice).toHaveCount(0, { timeout: 12_000 })
})

test('[DRAFT-16] a change by command to the project in the window reaches the folder', async ({ app: s, folder }) => {
  test.slow()
  await start(s)
  await choose(s, folder)
  await expect(status(s)).toHaveText('Draft saved to folder.')
  await closeProjects(s)
  const [file] = Object.keys(copies(folder))
  const { code, notes } = await new Terminal(s.profile).ask('project', 'rename', 'By command', '--project', 'current')
  // No note, because the window writes the copy at once.
  expect({ code, notes }).toEqual({ code: 0, notes: [] })
  await expect(s.page.locator('.projectname')).toHaveText('By command')
  await expect.poll(() => copies(folder)).toEqual({ [file]: 'By command' })
})

test('[DRAFT-17] a change by command to another project reaches the folder when the window opens it', async ({ app: s, folder }) => {
  test.setTimeout(120_000)
  const later = { code: 0, notes: ['The drafts folder is updated when the project is next opened in the MattCut window.'] }
  /** Everything in the folder: the digest of each file by its name. */
  const digests = () => Object.fromEntries(readdirSync(folder).map((name) =>
    [name, createHash('sha256').update(readFileSync(join(folder, name))).digest('hex')]))
  const fileOf = (name: string) => Object.entries(copies(folder)).find(([, project]) => project === name)![0]
  await start(s)
  await choose(s, folder)
  await rename(s, 'One')
  await expect.poll(() => names(folder)).toEqual(['One'])
  await s.click('New project')
  await expect(s.shots).toHaveCount(0)
  await s.click('Projects')
  await rename(s, 'Two')
  await expect.poll(() => names(folder)).toEqual(['One', 'Two'])
  await closeProjects(s)
  await s.saved()
  const one = fileOf('One'), two = fileOf('Two'), ids = { one: (await s.draft('One')).id as string, two: (await s.draft('Two')).id as string }

  const t = new Terminal(s.profile)
  const renameByCommand = async (name: string, id: string) => {
    const { code, notes } = await t.ask('project', 'rename', name, '--project', id)
    return { code, notes }
  }
  try {
    let before = digests()
    expect(Object.keys(before).sort()).toEqual([one, two].sort())
    expect(await renameByCommand('One by command', ids.one)).toEqual(later)
    expect(digests()).toEqual(before)
    await openProject(s, 'One by command')
    await expect.poll(() => copies(folder)).toEqual({ [one]: 'One by command', [two]: 'Two' })
    await s.saved()
    expect(digests()).toEqual({ [one]: expect.any(String), [two]: before[two] })

    // The same without a window.
    before = digests()
    await s.app.close()
    expect(await renameByCommand('Two by command', ids.two)).toEqual(later)
    expect(digests()).toEqual(before)
  } finally {
    // The command started a hidden MattCut. Its helper processes hold files a moment longer.
    await t.end()
    await expect(() => rmSync(s.profile, { recursive: true, force: true })).toPass({ timeout: 20_000 })
  }
})

/** Two projects, and MattCut was started again: the file of the first one is read-only and has no new copy, and the second one has its copy. Returns the file. */
async function oneMissing(launch: (profile?: string) => Promise<DesktopStudio>, folder: string) {
  let s = await launch()
  const failure = 'Folder save failed for “Harbor Walk”. MattCut cannot write there. The folder may be read-only, or another program may be using the file.'
  await start(s)
  await choose(s, folder)
  await expect(status(s)).toHaveText('Draft saved to folder.')
  const file = join(folder, Object.keys(copies(folder))[0])
  chmodSync(file, 0o444)
  await rename(s, 'Harbor Walk')
  await notSaving(s, 20_000)
  await expect(status(s)).toHaveText(failure)
  await s.click('New project')
  await expect(s.shots).toHaveCount(0)
  await s.click('Projects')
  await rename(s, 'Teton Sunrise')
  await expect.poll(() => names(folder)).toEqual(['Teton Sunrise', 'Untitled edit'])
  await expect(status(s)).toHaveText(failure)
  await notSaving(s)
  await closeProjects(s)
  await s.saved()

  await s.app.close()
  s = await launch(s.profile)
  await expect(s.notice).toHaveText(copyMissing)
  await s.click('Projects')
  await notSaving(s)
  await expect(status(s)).toHaveText(failure)
  expect(names(folder)).toEqual(['Teton Sunrise', 'Untitled edit'])
  return { s, file }
}

test('[DRAFT-18] a missing copy of a project that is not open is remembered, and Retry save writes it', async ({ launch, folder }) => {
  test.skip(process.platform !== 'win32', 'Elsewhere a read-only file can be replaced.')
  test.setTimeout(120_000)
  const { s, file } = await oneMissing(launch, folder), before = await s.draft('Harbor Walk')
  chmodSync(file, 0o666)
  await s.click('Retry save')
  await expect(word(s)).toHaveText('Connected')
  await expect(status(s)).toHaveText('Draft saved to folder.')
  await expect(panel(s)).not.toContainText('Folder save failed')
  await expect(s.button('Retry save')).toHaveCount(0)
  expect(names(folder)).toEqual(['Harbor Walk', 'Teton Sunrise'])
  expect(copies(folder)[basename(file)]).toBe('Harbor Walk')
  const after = await s.draft('Harbor Walk')
  expect([after.updated, after.revision]).toEqual([before.updated, before.revision])
})

test('[DRAFT-19] no copy is missing any more when the project is deleted', async ({ launch, folder }) => {
  test.skip(process.platform !== 'win32', 'Elsewhere a read-only file can be replaced.')
  test.setTimeout(120_000)
  const { s, file } = await oneMissing(launch, folder)
  await s.click('Delete Harbor Walk')
  await expect(word(s)).toHaveText('Connected')
  await expect(status(s)).toHaveText('Draft saved to folder.')
  await closeProjects(s)
  await expect(s.notice).toHaveCount(0)
  expect(names(folder)).toEqual(['Teton Sunrise', 'Untitled edit'])
  chmodSync(file, 0o666)
})

/** The names of everything that is stored about the drafts folder. */
const keys = (s: DesktopStudio) => s.page.evaluate(async () => {
  const db = await new Promise<IDBDatabase>((ok) => { const r = indexedDB.open('mattcut-draft-folder', 1); r.onsuccess = () => ok(r.result) })
  const keys = await new Promise<IDBValidKey[]>((ok) => { const r = db.transaction('settings').objectStore('settings').getAllKeys(); r.onsuccess = () => ok(r.result) })
  db.close()
  return keys.map(String)
})

for (const [what, forGood] of [['deleted', false], ['removed for good', true]] as const)
  test(`[DRAFT-19] no copy is missing after a start when the project was ${what} by command`, async ({ launch, folder }) => {
    test.skip(process.platform !== 'win32', 'Elsewhere a read-only file can be replaced.')
    test.setTimeout(120_000)
    const { s, file } = await oneMissing(launch, folder), { id } = await s.draft('Harbor Walk'), t = new Terminal(s.profile)
    await closeProjects(s)
    await s.app.close()
    try {
      expect((await t.ask('project', 'delete', '--project', id)).code).toBe(0)
      if (forGood) expect((await t.ask('project', 'delete', '--project', id, '--for-good', '--yes')).code).toBe(0)
    } finally {
      await t.end()
    }
    const next = await launch(s.profile)
    // Before the dialog opens, because its list of projects would clear the mark too.
    await expect.poll(async () => (await keys(next)).filter((key) => key.startsWith('failed/'))).toEqual([])
    await expect(next.notice).toHaveCount(0)
    await next.click('Projects')
    await expect(word(next)).toHaveText('Connected')
    await expect(status(next)).toHaveText('Draft saved to folder.')
    await closeProjects(next)
    await expect(next.notice).toHaveCount(0)
    chmodSync(file, 0o666)
  })

test('[DRAFT-20] a linked file that is moved away while MattCut is open is named, and the copy arrives when it is back', async ({ launch, folder }) => {
  test.setTimeout(120_000)
  const file = join(folder, '..', 'linked.mp4'), moved = join(folder, '..', 'moved.mp4')
  const failure = (name: string) => `Folder save failed for “${name}”. A linked file is missing: “linked.mp4”. Use Restore access or Relink folder in Media.`
  copyFileSync(fixture('clip.mp4'), file)
  let s = await launch()
  await s.start()
  await pick(s, file)
  await s.page.locator('.linked-media summary').click()
  await s.click('Link files')
  await expect(s.page.locator('.linked-status')).toHaveText('Linked 1 file.')
  await choose(s, folder)
  await expect(status(s)).toHaveText('Draft saved to folder.')
  await s.page.evaluate(() => {
    const proto = FileSystemWritableFileStream.prototype, original = proto.write
    Object.assign(window, { writeErrors: [] })
    proto.write = function (...words) {
      return original.apply(this, words).catch((error: Error) => {
        ;(window as unknown as { writeErrors: string[] }).writeErrors.push(error.name)
        throw error
      })
    }
  })
  renameSync(file, moved)
  await rename(s, 'Away')
  await expect(status(s)).toHaveText(failure('Away'))
  await notSaving(s)
  // The unit tests use the same error.
  expect(await s.page.evaluate(() => (window as unknown as { writeErrors: string[] }).writeErrors)).toEqual(['NotFoundError'])
  expect(names(folder)).toEqual(['Untitled edit'])
  await s.saved()

  // The buttons that the text names are there, and the project is not changed for it.
  const before = await s.draft('Away'), missing = () => s.page.locator('.linked-missing')
  await closeProjects(s)
  await expect(missing()).toHaveText('1 missing')
  // What linking said is gone, and does not come back with the file.
  await expect(s.page.locator('.linked-status')).toHaveCount(0)
  await expect(s.button('Relink folder')).toBeVisible()
  await s.click('Restore access to linked.mp4')
  await expect(s.page.locator('.linked-status')).toHaveText('linked.mp4 is missing or has changed. Choose the folder containing the original.')
  const { updated, revision, clips } = await s.draft('Away')
  expect([updated, revision, !!clips[0].offline]).toEqual([before.updated, before.revision, false])
  await s.expectPixel(0.25, 0.25, [255, 0, 0])
  renameSync(moved, file)
  await s.click('Restore access to linked.mp4')
  await expect(s.notice).toHaveText('Restored 1 linked file.')
  await expect(missing()).toHaveCount(0)
  await expect(s.page.locator('.linked-status')).toHaveCount(0)
  await expect.poll(() => names(folder)).toEqual(['Away'])
  await s.click('Projects')
  await expect(word(s)).toHaveText('Connected')
  await expect(status(s)).toHaveText('Draft saved to folder.')

  // The same with a restart in between.
  renameSync(file, moved)
  await rename(s, 'Away again')
  await expect(status(s)).toHaveText(failure('Away again'))
  await s.saved()
  await s.app.close()
  s = await launch(s.profile)
  await expect(missing()).toHaveText('1 missing')
  await s.click('Projects')
  await notSaving(s)
  await expect(status(s)).toHaveText(failure('Away again'))
  await rename(s, 'Still away')
  await expect(status(s)).toHaveText(failure('Still away'))
  await closeProjects(s)
  renameSync(moved, file)
  await s.click('Restore access to linked.mp4')
  await expect(s.notice).toHaveText('Restored 1 linked file.')
  await s.click('Projects')
  await rename(s, 'Back')
  await expect.poll(() => names(folder)).toEqual(['Back'])
  await expect(word(s)).toHaveText('Connected')
  await expect(status(s)).toHaveText('Draft saved to folder.')

  // Without folder saves no copy can tell that the file is back, so it does not count as missing.
  renameSync(file, moved)
  await rename(s, 'Stopped')
  await expect(status(s)).toHaveText(failure('Stopped'))
  await expect(missing()).toHaveText('1 missing')
  await s.click('Stop folder saves')
  await expect(missing()).toHaveCount(0)
})

test('[DRAFT-21] after the original of an import was moved, an edit is saved and its copy has the whole file', async ({ app: s, folder, original }) => {
  await choose(s, folder)
  await expect(status(s)).toHaveText('Draft saved to folder.')
  await closeProjects(s)
  await importAndMove(s, original, changes.renamed)
  const copy = () => {
    const [name] = Object.entries(copies(folder)).find(([, name]) => name === 'Untitled edit') ?? []
    const data = name ? readFileSync(join(folder, name)) : Buffer.alloc(12), head = 12 + data.readUInt32BE(8)
    return { ratio: name && JSON.parse(data.toString('utf8', 12, head)).scene.ratio, whole: data.includes(readFileSync(fixture('clip.mp4'))) }
  }
  await expect.poll(copy).toEqual({ ratio: '16:9', whole: true })
  await oneEdit(s)
  expect(await content(s)).toEqual({ ratio: '9:16', shots: 1, titles: [], whole: true })
  await expect.poll(copy).toEqual({ ratio: '9:16', whole: true })
  await s.click('Projects')
  await expect(word(s)).toHaveText('Connected')
})

/** Two projects with their copies. Before has a video and is open, with the dialog. */
async function twoProjects(s: DesktopStudio, folder: string) {
  await start(s)
  await choose(s, folder)
  await rename(s, 'Other')
  await expect.poll(() => names(folder)).toEqual(['Other'])
  await s.click('New project')
  await expect(s.shots).toHaveCount(0)
  await s.import('clip.mp4')
  await s.click('Projects')
  await rename(s, 'Before')
  await expect.poll(() => names(folder)).toEqual(['Before', 'Other'])
  await s.saved()
}
/** Whether the copy of the project with this name has the whole video. */
const hasVideo = (folder: string, name: string) => Object.entries(copies(folder)).some(([file, project]) =>
  project === name && readFileSync(join(folder, file)).includes(readFileSync(fixture('clip.mp4'))))

test('[DRAFT-22] a copy that had not begun when MattCut was closed is written by the next start, which opens another project', async ({ launch, folder }) => {
  test.setTimeout(120_000)
  const s = await launch(), t = new Terminal(s.profile)
  await twoProjects(s, folder)
  const other = (await s.draft('Other')).id
  // Right when the edit is saved, because the copy begins 650 ms after the edit.
  await s.page.evaluate(() => {
    const saved = document.querySelector('.saved')!
    let saving = false
    new MutationObserver(() => {
      if (saved.textContent !== 'Saved locally') saving = true
      else if (saving) window.close()
    }).observe(saved, { subtree: true, childList: true, characterData: true })
  })
  const closed = s.app.waitForEvent('close')
  // The window may close before the answer.
  await rename(s, 'After').catch(() => {})
  await closed
  expect(names(folder)).toEqual(['Before', 'Other'])
  try {
    expect((await t.ask('project', 'open', '--project', other)).code).toBe(0)
    await expect.poll(() => names(folder), { timeout: 15_000 }).toEqual(['After', 'Other'])
    expect(hasVideo(folder, 'After')).toBe(true)
    expect((await t.ask('state', '--project', 'current')).project.name).toBe('Other')
  } finally {
    await t.end()
  }
})

test('[DRAFT-22] a copy that was being written when MattCut was closed is written by the next start, which opens a new project', async ({ launch, folder }) => {
  test.setTimeout(120_000)
  let s = await launch()
  await twoProjects(s, folder)
  // Stands for a large project: the first half is written, and the rest takes long.
  await s.page.evaluate(() => {
    const proto = FileSystemWritableFileStream.prototype, original = proto.write
    proto.write = async function (data) {
      await original.call(this, (data as Blob).slice(0, (data as Blob).size / 2))
      Object.assign(window, { half: true })
      return new Promise(() => {})
    }
  })
  await rename(s, 'After')
  await s.saved()
  await s.click('New project')
  await expect(s.shots).toHaveCount(0)
  await expect.poll(() => s.page.evaluate(() => 'half' in window)).toBe(true)
  await s.saved()
  await s.app.close()
  expect(names(folder)).toEqual(['Before', 'Other'])

  s = await launch(s.profile)
  await expect(s.shots).toHaveCount(0)
  await expect.poll(() => names(folder), { timeout: 15_000 }).toEqual(['After', 'Other', 'Untitled edit'])
  expect(hasVideo(folder, 'After')).toBe(true)
  await s.click('Projects')
  await expect(word(s)).toHaveText('Connected')
  await expect(s.notice).toHaveCount(0)
})

test('[DRAFT-23] a number that is still being typed when the window closes reaches the folder with the next start', async ({ launch, folder }) => {
  test.setTimeout(120_000)
  const s = await launch(), t = new Terminal(s.profile)
  await twoProjects(s, folder)
  const other = (await s.draft('Other')).id
  await closeProjects(s)
  await expect.poll(async () => (await keys(s)).filter((key) => key.startsWith('waiting/'))).toEqual([])
  await s.page.getByLabel('Length (s)').fill('1.5')
  const closed = s.app.waitForEvent('close')
  // The cross, because a page that closes itself is not asked.
  await s.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((one) => one.webContents.getURL() === 'mattcut://app/mattcut/')!.close()).catch(() => {})
  await closed
  const lengths = () => Object.keys(copies(folder)).map((name) => {
    const data = readFileSync(join(folder, name)), { scene } = JSON.parse(data.toString('utf8', 12, 12 + data.readUInt32BE(8)))
    return scene.name === 'Before' ? scene.segments[0].end - scene.segments[0].start : 0
  })
  expect(lengths()).not.toContain(1.5)
  try {
    expect((await t.ask('project', 'open', '--project', other)).code).toBe(0)
    await expect.poll(lengths, { timeout: 15_000 }).toContain(1.5)
    expect((await t.ask('state', '--project', 'current')).project.name).toBe('Other')
  } finally {
    await t.end()
  }
})

test('[DRAFT-22] an edit while Stop folder saves removes the notes starts no new copy', async ({ app: s, folder }) => {
  await start(s)
  await choose(s, folder)
  await expect(status(s)).toHaveText('Draft saved to folder.')
  await s.page.evaluate(() => {
    const proto = IDBObjectStore.prototype, original = proto.getAll
    proto.getAll = function (...words) {
      if ((words[0] as IDBKeyRange | undefined)?.lower === 'waiting/') {
        proto.getAll = original
        const name = document.querySelector<HTMLInputElement>('[aria-label="Project name"]')!
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(name, 'Edited')
        name.dispatchEvent(new Event('input', { bubbles: true }))
      }
      return original.apply(this, words)
    }
  })
  await s.click('Stop folder saves')
  await expect(s.button('Choose drafts folder')).toBeEnabled()
  await expect(s.page.getByLabel('Project name')).toHaveValue('Edited')
  expect((await keys(s)).filter((key) => /^(waiting|failed)\//.test(key))).toEqual([])
})

test('[DRAFT-24] a first copy that was broken off right after its file was made leaves no empty file', async ({ app: s, folder }) => {
  await start(s)
  await s.page.evaluate(() => {
    const proto = FileSystemDirectoryHandle.prototype, original = proto.getFileHandle
    proto.getFileHandle = async function (...words) {
      const handle = await original.apply(this, words)
      return words[1]?.create ? new Promise(() => {}) : handle
    }
  })
  await choose(s, folder)
  // The empty file is there, and MattCut waits for the answer.
  await expect.poll(() => names(folder)).toEqual([''])
  await s.saved()
  const files = readdirSync(folder)
  await s.page.reload()
  await s.page.locator('.preview').waitFor()
  await expect.poll(() => names(folder)).toEqual(['Untitled edit'])
  await s.click('Projects')
  await expect(status(s)).toHaveText('Draft saved to folder.')
  await expect(word(s)).toHaveText('Connected')
  expect(names(folder)).toEqual(['Untitled edit'])
  expect(readdirSync(folder)).toEqual(files)
})

test('[DRAFT-25] the panel says that the draft is saved only when the copy with the last edit is complete', async ({ app: s, folder }) => {
  await start(s)
  await choose(s, folder)
  await expect(status(s)).toHaveText('Draft saved to folder.')
  const [file] = Object.keys(copies(folder))
  // Each copy is held back right before its file is replaced.
  await s.page.evaluate(() => {
    const proto = FileSystemWritableFileStream.prototype, original = proto.close, held: (() => void)[] = []
    Object.assign(window, { held })
    proto.close = async function () {
      await new Promise<void>((done) => held.push(done))
      return original.call(this)
    }
  })
  const held = () => s.page.evaluate(() => (window as unknown as { held: unknown[] }).held.length)
  const finish = (copy: number) => s.page.evaluate((copy) => (window as unknown as { held: (() => void)[] }).held[copy](), copy)
  const saving = async () => {
    await expect(word(s)).toHaveText('Saving…')
    await expect(status(s)).toHaveCount(0)
  }
  await rename(s, 'First')
  await expect.poll(held).toBe(1)
  await saving()
  await rename(s, 'Second')
  await saving()
  await finish(0)
  await expect.poll(held).toBe(2)
  expect(copies(folder)).toEqual({ [file]: 'First' })
  await saving()
  await finish(1)
  await expect(word(s)).toHaveText('Connected')
  await expect(status(s)).toHaveText('Draft saved to folder.')
  expect(copies(folder)).toEqual({ [file]: 'Second' })
})
