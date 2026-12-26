import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test as base, _electron, type ElectronApplication } from '@playwright/test'
import { root } from '../paths'
import { expect, Studio } from '../studio'

type Native = Record<string, unknown>[]
export type Mocks = {
  log: { fetches: Native; messageBoxes: Native; errorBoxes: Native; opened: string[]; popups: { labels: string[]; sources: string[] }[] }
  reply: { release: object | null; status: number; headers: Record<string, string>; box: number; popup: string | null }
}
declare global {
  // Set by electron-mocks.cjs in Electron's main process.
  // eslint-disable-next-line no-var
  var __e2e: Mocks
}

export const electronPath = createRequire(join(root, 'desktop/package.json'))('electron') as unknown as string

export class DesktopStudio extends Studio {
  override readonly url = 'mattcut://app/mattcut/'
  constructor(readonly app: ElectronApplication, page: ConstructorParameters<typeof Studio>[0], readonly profile: string) {
    super(page)
  }
  /** Saves through Electron's own download handling. Only the answer of the system's save window is filled in. */
  override async download(act: () => Promise<unknown>) {
    await this.app.evaluate(({ session }, folder) => {
      const state = { name: '', path: '', done: '' }
      Object.assign(globalThis, { __download: state })
      session.defaultSession.once('will-download', (_event, item) => {
        state.name = item.getFilename()
        state.path = `${folder}/${Date.now()}-${state.name}`
        item.setSavePath(state.path)
        item.once('done', (_done, result) => { state.done = result })
      })
    }, this.profile)
    await act()
    const read = () => this.app.evaluate(() => (globalThis as unknown as { __download: { name: string; path: string; done: string } }).__download)
    await expect.poll(async () => (await read()).done, { timeout: 60_000 }).toBe('completed')
    return read()
  }
  native() { return this.app.evaluate(() => globalThis.__e2e.log) }
  reply(patch: Partial<Mocks['reply']>) {
    return this.app.evaluate((_electron, data) => { Object.assign(globalThis.__e2e.reply, data) }, patch)
  }
  /** Clicks an application menu entry, e.g. menu('Edit', 'Copy'). */
  menu(...path: [string, string]) {
    return this.app.evaluate(({ Menu, BrowserWindow }, [top, entry]) => {
      const plain = (label: string) => label.replace('&', '').toLowerCase()
      const item = Menu.getApplicationMenu()!.items.find((i) => plain(i.label) === top.toLowerCase())
        ?.submenu?.items.find((i) => plain(i.label) === entry.toLowerCase())
      if (!item) throw Error(`No menu entry ${top} > ${entry}`)
      // The page for commands is a window too, but nobody sees it.
      const windows = BrowserWindow.getAllWindows(), window = windows.find((one) => one.isVisible()) ?? windows[0]
      item.click({} as KeyboardEvent, window, window.webContents)
    }, path)
  }
  /** Presses a key as the window receives it, so an unused key goes on to the menu's shortcuts. */
  key(keyCode: string, ...modifiers: ('control' | 'shift')[]) {
    return this.app.evaluate(({ BrowserWindow }, [code, held]) => {
      const window = BrowserWindow.getAllWindows()[0]
      // Menu shortcuts work only in the focused window.
      window.focus()
      if (!window.isFocused()) throw Error('The window did not get the focus')
      for (const type of ['keyDown', 'keyUp'] as const)
        window.webContents.sendInputEvent({ type, keyCode: code, modifiers: held })
    }, [keyCode, modifiers] as const)
  }
  /** Reads something from the main window. */
  window<T>(read: 'isMinimized' | 'isMaximized' | 'isFocused' | 'getSize') {
    return this.app.evaluate(({ BrowserWindow }, name) => BrowserWindow.getAllWindows()[0][name]() as unknown, read) as Promise<T>
  }
}
type Launch = (profile?: string, ...flags: string[]) => Promise<DesktopStudio>

export const test = base.extend<{ launch: Launch; app: DesktopStudio }>({
  launch: async ({}, use) => {
    const opened: DesktopStudio[] = [], profiles: string[] = []
    await use(async (profile, ...flags) => {
      if (!profile) {
        profile = realpathSync(mkdtempSync(join(tmpdir(), 'mattcut-e2e-')))
        profiles.push(profile)
      }
      const env = { ...process.env } as Record<string, string>
      delete env.ELECTRON_RUN_AS_NODE
      const app = await _electron.launch({
        executablePath: electronPath,
        args: ['-r', join(root, 'e2e/electron-mocks.cjs'), join(root, 'desktop'), '--user-data-dir=' + profile, '--disable-background-networking', '--mute-audio', ...flags],
        env,
      })
      const page = await app.firstWindow()
      page.setDefaultTimeout(8000)
      const studio = new DesktopStudio(app, page, profile)
      opened.push(studio)
      expect(await app.evaluate(({ app: a }) => a.getPath('userData')), 'uses the temporary folder').toBe(profile)
      await page.locator('.preview').waitFor()
      await studio.watch()
      await page.reload()
      await page.locator('.preview').waitFor()
      await studio.idle()
      return studio
    })
    for (const studio of opened) {
      const log = await studio.native().catch(() => null)
      // A test can end with changes that are not saved, and MattCut would ask about them.
      if (!(await studio.page.locator('.saved').getByText('Saved locally').count().catch(() => 0)))
        await studio.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().forEach((window) => window.destroy())).catch(() => {})
      await studio.app.close().catch(() => {})
      if (log) expect(log.errorBoxes, 'no native error boxes').toEqual([])
    }
    for (const profile of profiles) await expect(() => rmSync(profile, { recursive: true, force: true })).toPass({ timeout: 20_000 })
    expect(opened.flatMap((s) => s.problems.filter((line) => !s.expected.some((e) => e.test(line))))).toEqual([])
  },
  app: async ({ launch }, use) => use(await launch()),
})
