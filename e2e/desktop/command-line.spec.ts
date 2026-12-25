import { execFileSync, spawn } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { awkward, runIn, shells } from '../../desktop/test/shells.cjs'
import { root } from '../paths'
import { expect } from '../studio'
import { electronPath, test as base } from './app'

type Result = { code: number; stdout: string; stderr: string }
type State = { pid: number; fetches: number; menu: string[]; windows: { url: string; visible: boolean; focusable: boolean }[] }
const page = 'mattcut://app/mattcut/?commands=1'
const hidden = { url: page, visible: false, focusable: false }
const read = (...path: string[]) => JSON.parse(readFileSync(join(...path), 'utf8'))
const lines = (text: string) => text.replaceAll('\r\n', '\n')
const alive = (pid: number) => {
  try {
    return process.kill(pid, 0)
  } catch {
    return false
  }
}

/** The command line with a profile of its own. */
class Terminal {
  private seen = new Set<number>()
  readonly file: string
  readonly env: Record<string, string | undefined>
  constructor(readonly profile: string) {
    this.file = join(profile, 'command-channel.json')
    this.env = {
      ...process.env, MATTCUT_PROFILE: profile, ELECTRON_RUN_AS_NODE: '1',
      // Reaches the client and the MattCut it starts, so that neither asks GitHub for updates.
      NODE_OPTIONS: ['electron-mocks.cjs', 'command-watch.cjs'].map((name) => `--require "${join(root, 'e2e', name).replaceAll('\\', '/')}"`).join(' '),
    }
  }
  async run(words: string[], { shell = shells[0], input = '' } = {}): Promise<Result> {
    const result = await runIn(shell, join(root, 'desktop/bin/mattcut'), words, { env: this.env, input })
    if (existsSync(this.file)) {
      const { key, pid } = this.channel()
      this.seen.add(pid)
      expect(result.stdout + result.stderr, 'the key stays secret').not.toContain(key)
    }
    return result
  }
  channel(): { name: string; key: string; pid: number; version: string } { return read(this.file) }
  state(): State { return read(this.profile, 'watch.json') }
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
const test = base.extend<{ terminal: Terminal }>({
  terminal: async ({}, use) => {
    const terminal = new Terminal(realpathSync(mkdtempSync(join(tmpdir(), 'mattcut-cli-'))))
    await use(terminal)
    await terminal.end()
    rmSync(terminal.profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
  },
})
test.setTimeout(120_000)

const foreground = () => execFileSync('powershell', ['-NoProfile', '-Command',
  `(Add-Type -PassThru -Name Front -Namespace Test -MemberDefinition '[DllImport("user32.dll")] public static extern System.IntPtr GetForegroundWindow();')::GetForegroundWindow()`], { encoding: 'utf8' }).trim()
const windowOf = (pid: number) => execFileSync('powershell', ['-NoProfile', '-Command', `(Get-Process -Id ${pid}).MainWindowHandle`], { encoding: 'utf8' }).trim()

for (const shell of shells) {
  test(`[CLI-01] help from ${shell} is the saved text, and starts MattCut only once`, async ({ terminal: t }) => {
    const saved = readFileSync(join(root, 'web/test/saved/help.txt'), 'utf8')
    const first = await t.run(['help'], { shell })
    expect([first.code, lines(first.stdout), first.stderr]).toEqual([0, lines(saved), ''])
    const { pid } = t.channel()
    expect(lines((await t.run([], { shell })).stdout)).toBe(lines(saved))
    expect(JSON.parse((await t.run(['commands', '--json'], { shell })).stdout)).toEqual(read(root, 'web/test/saved/commands.json'))
    expect(t.channel().pid).toBe(pid)
  })
  test(`[CLI-02] awkward words arrive unchanged from ${shell}`, async ({ terminal: t }) => {
    for (const word of awkward) {
      const { code, stdout } = await t.run([word, '--json'], { shell })
      expect(stdout).toMatch(/^[\0-\x7f]+$/)
      expect([code, JSON.parse(stdout).message]).toEqual([2, `There is no command "${word}".`])
    }
  })
  test(`[CLI-03] the code and the text of an error arrive in ${shell}`, async ({ terminal: t }) => {
    const wrong = await t.run(['spilt'], { shell })
    expect([wrong.code, wrong.stdout, lines(wrong.stderr)]).toEqual([2, '', 'Error: There is no command "spilt".\nDid you mean "split"?\n'])
    const later = await t.run(['state', '--project', 'x', '--json'], { shell })
    expect([later.code, JSON.parse(later.stdout), lines(later.stderr)]).toEqual(
      [6, { ok: false, command: 'state', code: 6, message: 'This command is not ready yet.' }, 'Error: This command is not ready yet.\n'])
  })
}

test('[CLI-04] a hidden start shows no window, asks for no update and leaves the focus alone', async ({ terminal: t }) => {
  test.skip(process.platform !== 'win32', 'Asks Windows for the focused window')
  const before = foreground()
  expect((await t.run(['help'])).code).toBe(0)
  await expect.poll(() => t.state().windows).toEqual([hidden])
  expect([foreground(), windowOf(t.channel().pid)]).toEqual([before, '0'])
  expect(t.state()).toMatchObject({ pid: t.channel().pid, fetches: 0 })
})

test('[CLI-05] two commands at once start one MattCut and both get their answer', async ({ terminal: t }) => {
  const both = await Promise.all([t.run(['onne']), t.run(['twoo'])])
  expect(both.map(({ code, stderr }) => [code, lines(stderr).split('\n')[0]])).toEqual([[2, 'Error: There is no command "onne".'], [2, 'Error: There is no command "twoo".']])
  const { pid } = t.channel()
  await t.run(['help'])
  expect([t.channel().pid, t.state().pid]).toEqual([pid, pid])
})

test('[CLI-06] a command of another version is refused', async ({ terminal: t }) => {
  await t.run(['help'])
  const { version } = t.channel()
  writeFileSync(t.file, JSON.stringify({ ...t.channel(), version: '0.0.1' }))
  const { code, stdout, stderr } = await t.run(['help'])
  expect([code, stdout, lines(stderr)]).toEqual([6, '', `Error: MattCut 0.0.1 is running, but this command belongs to ${version}.\nClose MattCut and try again.\n`])
})

test('[CLI-07] after MattCut was killed the next command works', async ({ terminal: t }) => {
  await t.run(['help'])
  const old = t.channel()
  process.kill(old.pid)
  await expect.poll(() => alive(old.pid)).toBe(false)
  expect(t.channel()).toEqual(old)
  expect((await t.run(['help'])).code).toBe(0)
  const now = t.channel()
  expect([now.name === old.name, now.key === old.key, now.pid === old.pid]).toEqual([false, false, false])
})

test('[CLI-08] a normal start opens the window of a hidden MattCut, and closing it ends MattCut', async ({ terminal: t }) => {
  await t.run(['help'])
  const { pid } = t.channel()
  expect(await t.open('--hidden')).toBe(0)
  await expect.poll(() => t.state().windows).toEqual([hidden])
  expect(await t.open()).toBe(0)
  await expect.poll(() => t.state().windows.filter(({ visible }) => visible).map(({ url }) => url)).toEqual(['mattcut://app/mattcut/'])
  await expect.poll(() => [t.state().fetches, t.state().menu]).toEqual([1, ['Edit', 'Performance', 'Window', 'Help']])
  const { code, stderr } = await t.run(['quit'])
  expect([code, lines(stderr)]).toEqual([4, 'Error: The MattCut window is open, so MattCut was not closed.\n'])
  expect(await t.open('--hidden')).toBe(0)
  expect(t.state().windows.filter(({ visible }) => visible)).toHaveLength(1)
  writeFileSync(join(t.profile, 'close-window'), '')
  await expect.poll(() => alive(pid)).toBe(false)
  expect(existsSync(t.file)).toBe(false)
})

test('[CLI-09] quit closes a hidden MattCut and starts none', async ({ terminal: t }) => {
  const without = await t.run(['quit'])
  expect([without.code, lines(without.stdout), existsSync(t.file)]).toEqual([0, 'MattCut was not running.\n', false])
  await t.run(['help'])
  const { pid } = t.channel()
  const wrong = await t.run(['quit', 'now'])
  expect([wrong.code, t.channel().pid]).toEqual([2, pid])
  const { code, stdout } = await t.run(['quit'])
  expect([code, lines(stdout)]).toEqual([0, 'MattCut was closed.\n'])
  await expect.poll(() => alive(pid)).toBe(false)
  expect(existsSync(t.file)).toBe(false)
  // At once again: the old one can still be closing.
  await t.run(['help'])
  await t.run(['quit'])
  expect((await t.run(['help'])).code).toBe(0)
})

test('[CLI-10] a command runs beside the open window in a page without React, rights or a way out, also after that page crashed', async ({ app: s }) => {
  const t = new Terminal(s.profile), help = async () => (await t.run(['help'])).code
  expect(await help()).toBe(0)
  const inPage = (script: string) => s.app.evaluate(({ BrowserWindow }, [url, code]) =>
    BrowserWindow.getAllWindows().find((one) => one.webContents.getURL() === url)!.webContents.executeJavaScript(code, true), [page, script])
  expect(await inPage(`(async () => [
    document.querySelector('#root').childElementCount, typeof require, typeof process, window.open('https://example.invalid/') === null,
    await navigator.mediaDevices.getUserMedia({ audio: true }).then(() => 'allowed', () => 'denied'),
    await navigator.mediaDevices.getDisplayMedia({ video: true }).then(() => 'allowed', () => 'denied'),
    await Notification.requestPermission(),
  ])()`)).toEqual([0, 'undefined', 'undefined', true, 'denied', 'denied', 'denied'])
  expect(await s.page.evaluate(() => 'mattcutCommand' in window)).toBe(false)
  await s.app.evaluate(({ BrowserWindow }, url) => {
    BrowserWindow.getAllWindows().find((one) => one.webContents.getURL() === url)!.webContents.forcefullyCrashRenderer()
  }, page)
  await expect.poll(() => s.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length)).toBe(1)
  expect(await help()).toBe(0)
  await expect(s.button('Export')).toBeVisible()
  const closed = s.app.waitForEvent('close')
  await s.menu('Window', 'Close').catch(() => {})
  await closed
  expect(existsSync(t.file)).toBe(false)
})

test('[CLI-11] standard input is read only for run, and up to 20 MB', async ({ terminal: t }) => {
  const words = ['run', '-', '--project', 'x']
  const large = await t.run(words, { input: 'x'.repeat(20e6 + 1) })
  expect([large.code, lines(large.stderr), existsSync(t.file)]).toEqual([2, 'Error: The text on standard input is larger than 20 MB.\n', false])
  expect((await t.run(words, { input: 'x'.repeat(20e6) })).code).toBe(6)
  const files = await t.run(['import', '-', '--project', 'x'], { input: 'x' })
  expect([files.code, lines(files.stderr)]).toEqual([2, 'Error: import takes files by path, not from standard input.\n'])
})
