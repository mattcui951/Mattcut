// Loaded by command-preload.cjs into a MattCut that the command line starts. Keeps what the tests ask about in a file of the profile,
// because Playwright cannot look into a program it did not start.
if (process.versions.electron && process.type === 'browser' && process.argv.includes('--hidden')) {
  const { app, BrowserWindow, Menu } = require('electron')
  const { existsSync, readFileSync, renameSync, rmSync, writeFileSync } = require('node:fs')
  const { join } = require('node:path')
  let last
  setInterval(() => {
    const state = JSON.stringify({
      pid: process.pid,
      program: process.execPath,
      profile: app.getPath('userData'),
      fetches: globalThis.__e2e.log.fetches.length,
      menu: Menu.getApplicationMenu()?.items.map(({ label }) => label) ?? [],
      windows: BrowserWindow.getAllWindows().map((window) => ({
        url: window.webContents.getURL(), visible: window.isVisible(), focusable: window.isFocusable(),
      })),
    })
    if (state === last || !app.hasSingleInstanceLock()) return
    const file = join(app.getPath('userData'), 'watch.json')
    try {
      writeFileSync(file + '.new', state)
      renameSync(file + '.new', file)
      last = state
    } catch {
      // The test reads the file at the moment.
    }
  }, 50)
  // Stands for a click on the close button.
  const closing = join(app.getPath('userData'), 'close-window')
  setInterval(() => {
    if (existsSync(closing)) BrowserWindow.getAllWindows().find((window) => window.isVisible())?.close()
  }, 50)
  // Runs a script of the test in the hidden page.
  const script = join(app.getPath('userData'), 'page-script'), answer = join(app.getPath('userData'), 'page-answer')
  setInterval(async () => {
    const page = existsSync(script) && BrowserWindow.getAllWindows().find((window) => window.webContents.getURL().endsWith('?commands=1'))
    if (!page) return
    const code = readFileSync(script, 'utf8')
    rmSync(script)
    writeFileSync(answer + '.new', JSON.stringify(await page.webContents.executeJavaScript(code)))
    renameSync(answer + '.new', answer)
  }, 50)
}
