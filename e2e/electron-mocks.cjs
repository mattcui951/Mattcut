// Preloaded into Electron's main process with -r, or by command-preload.cjs. Stops the update
// check from reaching GitHub, records native calls, and mutes every window.
if (process.versions.electron && process.type === 'browser') {
  const { app, dialog, shell, Menu } = require('electron')
  const log = { fetches: [], messageBoxes: [], errorBoxes: [], opened: [], popups: [] }
  const reply = { release: null, status: 404, headers: {}, box: 1, popup: null }
  globalThis.__e2e = { log, reply }

  globalThis.fetch = async (url, options = {}) => {
    log.fetches.push({ url: String(url), method: options.method ?? 'GET', headers: { ...options.headers } })
    if (reply.status === 0) throw new TypeError('fetch failed')
    return new Response(JSON.stringify(reply.release ?? {}), { status: reply.status, headers: reply.headers })
  }
  dialog.showMessageBox = async (_window, options) => {
    log.messageBoxes.push(options)
    return { response: reply.box, checkboxChecked: false }
  }
  // A second app would not belong to the test. The file outlives the app that quits.
  app.relaunch = () => require('node:fs').writeFileSync(require('node:path').join(app.getPath('userData'), 'relaunched'), '')
  dialog.showErrorBox = (title, content) => log.errorBoxes.push({ title, content })
  shell.openExternal = async (url) => { log.opened.push(url) }

  // Only the screen picker uses popup(). `reply.popup` names the entry to choose.
  Menu.prototype.popup = function (options) {
    const items = this.items.flatMap((item) => item.submenu ? item.submenu.items : [item])
    log.popups.push({ labels: this.items.map((item) => item.label), sources: items.map((item) => item.label) })
    const wanted = typeof reply.popup === 'number'
      ? this.items.filter((item) => item.submenu).flatMap((item) => item.submenu.items)[reply.popup]
      : items.find((item) => item.label === reply.popup)
    wanted?.click()
    options.callback?.()
  }
  app.on('web-contents-created', (_event, contents) => contents.setAudioMuted(true))
}
