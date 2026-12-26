import { spawn } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runIn, shells } from '../../desktop/test/shells.cjs'
import { root } from '../paths'
import { expect } from '../studio'
import { electronPath, test as base, type DesktopStudio } from './app'

export type Result = { code: number; stdout: string; stderr: string }
// Commands answer with many different results.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type Answer = { code: number; ok: boolean; project: { id: string; name: string }; revision: number; result: any; notes: string[]; message: string; hint?: string }
type State = { pid: number; program: string; profile: string; fetches: number; menu: string[]; windows: { url: string; visible: boolean; focusable: boolean }[] }
export const commandPage = 'mattcut://app/mattcut/?commands=1'
export const hidden = { url: commandPage, visible: false, focusable: false }
export const read = (...path: string[]) => JSON.parse(readFileSync(join(...path), 'utf8'))
export const lines = (text: string) => text.replaceAll('\r\n', '\n')
export const alive = (pid: number) => {
  try {
    return process.kill(pid, 0)
  } catch {
    return false
  }
}

/** Electron on Windows prints an empty line before any script runs. */
function withoutFirstLine(stdout: string) {
  if (process.platform !== 'win32') return stdout
  expect(stdout, 'the empty first line of Electron').toMatch(/^\r?\n/)
  return stdout.replace(/^\r?\n/, '')
}

/** The command line with a profile of its own. */
export class Terminal {
  private seen = new Set<number>()
  readonly file: string
  readonly env: Record<string, string | undefined>
  /** `folder` is the checkout, also under another name. */
  constructor(readonly profile: string, private folder = root) {
    this.file = join(profile, 'command-channel.json')
    this.env = {
      ...process.env, MATTCUT_PROFILE: profile, ELECTRON_RUN_AS_NODE: '1',
      // Node warns on standard error when both are set, and Playwright sets the second one.
      NO_COLOR: undefined, FORCE_COLOR: undefined,
      // Reaches the client and the MattCut it starts, so that neither asks GitHub for updates.
      NODE_OPTIONS: `--require "${join(root, 'e2e/command-preload.cjs').replaceAll('\\', '/')}"`,
    }
  }
  async run(words: string[], { shell = shells[0], input = '', limit = 0, cwd = undefined as string | undefined } = {}): Promise<Result> {
    const result = await runIn(shell, join(this.folder, 'desktop/bin/mattcut'), words, { env: this.env, input, limit, ...(cwd && { cwd }) })
    if (existsSync(this.file)) {
      const { key, pid } = this.channel()
      this.seen.add(pid)
      expect(result.stdout + result.stderr, 'the key stays secret').not.toContain(key)
    }
    return { ...result, stdout: withoutFirstLine(result.stdout) }
  }
  /** Starts a command from a folder without a shell between. Killing it closes the connection, as Ctrl+C does. */
  start(words: string[], cwd: string) {
    const { ELECTRON_RUN_AS_NODE, ...env } = this.env
    const child = spawn(electronPath, [join(root, 'desktop'), '--log-level=3', '--cli', '--', ...words], { cwd, env }), told = { text: '', output: '' }
    child.stderr.on('data', (chunk) => { told.text += chunk })
    child.stdout.on('data', (chunk) => { told.output += chunk })
    const ended = new Promise<number | null>((done) => child.once('close', done))
    return {
      ended, told, kill: () => child.kill(),
      /** Waits until so much of an export is done. */
      reached: (percent: number) => expect.poll(() => told.text, { timeout: 60_000 }).toContain(`Export ${percent} %`),
    }
  }
  /** The object that a command answers with --json. */
  async ask(...words: string[]) {
    const { code, stdout } = await this.run([...words, '--json'])
    return { code, ...JSON.parse(stdout) } as Answer
  }
  channel(): { name: string; key: string; pid: number; version: string } { return read(this.file) }
  state(): State { return read(this.profile, 'watch.json') }
  /** Runs a script in the hidden page of a MattCut that a command started. */
  async inPage<T>(script: string): Promise<T> {
    const asked = join(this.profile, 'page-script'), answer = join(this.profile, 'page-answer')
    writeFileSync(asked + '.new', script)
    renameSync(asked + '.new', asked)
    await expect.poll(() => existsSync(answer)).toBe(true)
    const value = JSON.parse(readFileSync(answer, 'utf8'))
    rmSync(answer)
    return value
  }
  /** Starts MattCut as an icon does. */
  open(...flags: string[]) {
    const { MATTCUT_PROFILE, ELECTRON_RUN_AS_NODE, ...env } = this.env
    const child = spawn(electronPath, [join(root, 'desktop'), '--user-data-dir=' + this.profile, '--mute-audio', ...flags], { stdio: 'ignore', env })
    return new Promise((exited) => child.once('exit', exited))
  }
  async end() {
    if (existsSync(this.file)) this.seen.add(this.channel().pid)
    for (const pid of this.seen) if (alive(pid)) process.kill(pid)
    await expect.poll(() => [...this.seen].some(alive)).toBe(false)
  }
}
export const test = base.extend<{ terminal: Terminal }>({
  terminal: async ({}, use) => {
    const terminal = new Terminal(realpathSync(mkdtempSync(join(tmpdir(), 'mattcut-cli-'))))
    await use(terminal)
    await terminal.end()
    // Its helper processes hold files a moment longer.
    await expect(() => rmSync(terminal.profile, { recursive: true, force: true })).toPass({ timeout: 20_000 })
  },
})

/** Runs a script in the hidden page, which stands beside the window. */
export const inHidden = <T>(s: DesktopStudio, script: string) => s.app.evaluate(({ BrowserWindow }, [url, code]) =>
  BrowserWindow.getAllWindows().find((one) => one.webContents.getURL() === url)!.webContents.executeJavaScript(code), [commandPage, script]) as Promise<T>
/** The whole record of a project, with the bytes of its files, as one text. */
export const record = (s: DesktopStudio, id: string) => s.page.evaluate(async (id) => {
  const db = await new Promise<IDBDatabase>((ok) => { const r = indexedDB.open('mattcut-studio', 1); r.onsuccess = () => ok(r.result) })
  const value = await new Promise((ok) => { const r = db.transaction('projects').objectStore('projects').get(id); r.onsuccess = () => ok(r.result) })
  db.close()
  const digest = async (bytes: BufferSource) => [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))].join()
  const plain = async (one: unknown): Promise<unknown> => {
    if (one instanceof File) return [one.name, one.type, one.lastModified, one.size, await digest(await one.arrayBuffer())]
    if (one instanceof ArrayBuffer || ArrayBuffer.isView(one)) return [one.constructor.name, one.byteLength, await digest(one as ArrayBuffer)]
    if (Array.isArray(one)) return Promise.all(one.map(plain))
    if (one && typeof one === 'object') return Promise.all(Object.entries(one).map(async ([key, part]) => [key, await plain(part)]))
    return one === undefined ? 'undefined' : one
  }
  return JSON.stringify(await plain(value))
}, id)
export async function rename(s: DesktopStudio, name: string) {
  await s.click('Projects')
  await s.page.getByLabel('Project name').fill(name)
  await s.expectDraft((draft) => draft.name, name)
  await s.saved()
  await s.page.keyboard.press('Escape')
}
export async function choose(s: DesktopStudio, name: string) {
  await s.click('Projects')
  await s.page.locator('.projects > .recent').first().getByRole('button', { name: new RegExp('^' + name) }).click()
}
