import { execFileSync } from 'node:child_process'
import { appendFileSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect } from '../studio'
import { test as base, type DesktopStudio } from './app'

const noCopies = 'No copies are being saved to your drafts folder. Open Projects to see why.'
const test = base.extend<{ folder: string }>({
  folder: async ({}, use) => {
    const parent = realpathSync(mkdtempSync(join(tmpdir(), 'mattcut-drafts-')))
    const folder = join(parent, 'Drafts')
    mkdirSync(folder)
    await use(folder)
    rmSync(parent, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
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
const status = (s: DesktopStudio) => panel(s).getByRole('status')
const rename = (s: DesktopStudio, name: string) => s.page.getByLabel('Project name').fill(name)

/** Chooses a real folder. Only the system's window is left out: dropping the folder on the page gives the same handle. */
async function choose(s: DesktopStudio, folder: string) {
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
    Object.assign(window, { showDirectoryPicker: () => picked })
  })
  const tools = await s.page.context().newCDPSession(s.page)
  for (const type of ['dragEnter', 'dragOver', 'drop'] as const)
    await tools.send('Input.dispatchDragEvent', { type, x: 300, y: 300, data: { items: [], files: [folder], dragOperationsMask: 1 } })
  await tools.detach()
  await s.click('Projects')
  await s.click('Choose drafts folder')
}

test('[DRAFT-06] copies arrive in a real folder, also after a restart, and open as a project', async ({ launch, folder }) => {
  let s = await launch()
  await s.start('quad.png')
  await choose(s, folder)
  await expect.poll(() => names(folder)).toEqual(['Untitled edit'])
  await expect(word(s)).toHaveText('Connected')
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

test('[DRAFT-07] a missing folder is reported once, and saving goes on when it is back', async ({ app: s, folder }) => {
  await s.start('quad.png')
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
  await expect(status(s)).toHaveText('Folder save failed. The folder is missing. Bring it back or choose another one.')
  await expect(word(s)).toHaveText('Not saving')
  await expect(s.notice).toHaveText(noCopies)
  await expect(s.notice).toHaveCount(0, { timeout: 12_000 })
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
  await expect(s.notice).toHaveText(noCopies)
})

test('[DRAFT-08] a folder that may not be written to is reported', async ({ app: s, folder }) => {
  test.skip(process.platform !== 'win32', 'The rights are set with a Windows tool.')
  await s.start('quad.png')
  // Everyone may read the folder, and nobody may make files or folders in it.
  execFileSync('icacls', [folder, '/deny', '*S-1-1-0:(OI)(CI)(WD,AD)'])
  try {
    await choose(s, folder)
    await expect(status(s)).toHaveText('Folder save failed. MattCut cannot write there. The folder may be read-only, or another program may be using the file.')
    await expect(word(s)).toHaveText('Not saving')
    await expect(s.notice).toHaveText(noCopies)
  } finally {
    execFileSync('icacls', [folder, '/remove:d', '*S-1-1-0'])
  }
  await s.click('Retry save')
  await expect(status(s)).toHaveText('Draft saved to folder.')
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
  await s.start('quad.png')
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
  await expect(status(s)).toHaveText('Folder save failed. There is not enough free space.')
  await expect(word(s)).toHaveText('Not saving')
  await expect(s.notice).toHaveText(noCopies)
  expect(names(folder)).toEqual(['Untitled edit'])
  await s.click('Retry save')
  await expect(status(s)).toHaveText('Draft saved to folder.')
  expect(names(folder)).toEqual(['Too large'])
})
