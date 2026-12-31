import { execFileSync } from 'node:child_process'
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmdirSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join, relative } from 'node:path'
import { awkward, shells, strangeName } from '../../desktop/test/shells.cjs'
import { root } from '../paths'
import { expect } from '../studio'
import { electronPath } from './app'
import { alive, commandPage as page, hidden, lines, read, Terminal, test } from './terminal'

test.setTimeout(120_000)

const foreground = () => execFileSync('powershell', ['-NoProfile', '-Command',
  `(Add-Type -PassThru -Name Front -Namespace Test -MemberDefinition '[DllImport("user32.dll")] public static extern System.IntPtr GetForegroundWindow();')::GetForegroundWindow()`], { encoding: 'utf8' }).trim()
const windowOf = (pid: number) => execFileSync('powershell', ['-NoProfile', '-Command', `(Get-Process -Id ${pid}).MainWindowHandle`], { encoding: 'utf8' }).trim()
/** The programs whose command line names a folder, without the helpers that Electron starts. */
function startedFrom(folder: string): number[] {
  const list = process.platform === 'win32'
    ? execFileSync('powershell', ['-NoProfile', '-Command', "Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -and $_.CommandLine.Contains($env:E2E_FOLDER) -and !$_.CommandLine.Contains('--type=') } | ForEach-Object { $_.ProcessId }"],
      { encoding: 'utf8', env: { ...process.env, E2E_FOLDER: folder } })
    : execFileSync('ps', ['-axo', 'pid=,command='], { encoding: 'utf8' }).split('\n').filter((line) => line.includes(folder) && !line.includes('--type=')).map((line) => parseInt(line)).join('\n')
  return list.split(/\s+/).filter(Boolean).map(Number)
}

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
    const { project: { id } } = await t.ask('project', 'new', 'Mine'), missing = 'a.mp4 does not exist.'
    const unread = await t.run(['import', 'a.mp4', '--project', id, '--json'], { shell })
    expect([unread.code, JSON.parse(unread.stdout), lines(unread.stderr)]).toEqual(
      [5, { ok: false, command: 'import', code: 5, message: missing, problems: [missing] }, `Error: ${missing}\n`])
  })
  test(`[CLI-30] the output ends with the command while MattCut goes on, from ${shell}`, async ({ terminal: t }) => {
    expect((await t.run(['help'], { shell, limit: 5000 })).code).toBe(0)
    expect(alive(t.channel().pid)).toBe(true)
  })
  test(`[CLI-32] strange folder names start MattCut and are never read as code, from ${shell}`, async () => {
    const parent = realpathSync(mkdtempSync(join(tmpdir(), 'mattcut-cli-')))
    const program = join(parent, strangeName), profile = join(parent, 'p ' + strangeName), t = new Terminal(profile, program)
    mkdirSync(profile)
    symlinkSync(root, program, 'junction')
    try {
      const { code, stdout, stderr } = await t.run(['help'], { shell })
      expect([code, lines(stdout), stderr]).toEqual([0, lines(readFileSync(join(root, 'web/test/saved/help.txt'), 'utf8')), ''])
      const { pid } = t.channel()
      await expect.poll(() => existsSync(join(profile, 'watch.json'))).toBe(true)
      expect(t.state()).toMatchObject({ pid, program: join(program, relative(root, electronPath)), profile })
      await expect.poll(() => startedFrom(basename(parent))).toEqual([pid])
      expect(readdirSync(parent).sort()).toEqual([basename(program), basename(profile)].sort())
    } finally {
      await t.end()
      // Only the link itself. Nothing is ever removed through it.
      unlinkSync(program)
      expect(() => lstatSync(program)).toThrow('ENOENT')
      expect(existsSync(join(root, 'desktop/main.cjs'))).toBe(true)
      // Its helper processes hold files a moment longer. rmSync would end Node then, because the path is not plain ASCII.
      await expect(() => rm(profile, { recursive: true, force: true })).toPass({ timeout: 20_000 })
      rmdirSync(parent)
    }
  })
}

// Compares the front window of the whole PC, so no other test may open one meanwhile.
test('[CLI-04] a hidden start shows no window, asks for no update and leaves the focus alone', { lock: '-exclusive-' }, async ({ terminal: t }) => {
  test.skip(process.platform !== 'win32', 'Asks Windows for the focused window')
  const before = foreground()
  expect((await t.run(['help'])).code).toBe(0)
  await expect.poll(() => t.state().windows).toEqual([hidden])
  expect([foreground(), windowOf(t.channel().pid)]).toEqual([before, '0'])
  expect(t.state()).toMatchObject({ pid: t.channel().pid, fetches: 0 })
})

test('[CLI-31] when PowerShell is blocked the command says so at once and works through an open window', async ({ terminal: t }) => {
  test.skip(process.platform !== 'win32', 'Only Windows starts MattCut through PowerShell')
  for (const how of ['missing', 'refused']) {
    t.env.E2E_POWERSHELL = how
    const began = Date.now(), { code, stdout, stderr } = await t.run(['help'])
    expect(Date.now() - began).toBeLessThan(5000)
    expect([code, stdout, lines(stderr)]).toEqual([6, '', 'Error: MattCut could not start.\nOpen MattCut yourself and try the command again.\n'])
    expect(existsSync(t.file)).toBe(false)
  }
  const closed = t.open()
  await expect.poll(() => existsSync(t.file)).toBe(true)
  for (const how of ['missing', 'refused']) {
    t.env.E2E_POWERSHELL = how
    expect((await t.run(['help'])).code).toBe(0)
  }
  // The window answers, not a hidden MattCut.
  expect((await t.run(['quit'])).code).toBe(4)
  await t.end()
  await closed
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
  expect(await s.page.evaluate(() => 'mattcutCommand' in window)).toBe(true)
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
  const large = await t.run(['run', '-', '--project', 'x'], { input: 'x'.repeat(20e6 + 1) })
  expect([large.code, lines(large.stderr), existsSync(t.file)]).toEqual([2, 'Error: The text on standard input is larger than 20 MB.\n', false])
  // All of it arrives, and is not JSON.
  const { project } = await t.ask('project', 'new', 'Large'), steps = await t.run(['run', '-', '--project', project.id], { input: 'x'.repeat(20e6) })
  expect([steps.code, steps.stderr]).toEqual([2, expect.stringContaining('The steps are not valid JSON.')])
  const files = await t.run(['import', '-', '--project', 'x'], { input: 'x' })
  expect([files.code, lines(files.stderr)]).toEqual([2, 'Error: import takes files by path, not from standard input.\n'])
})
