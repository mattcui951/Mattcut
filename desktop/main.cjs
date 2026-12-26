const {
  app, BrowserWindow, desktopCapturer, dialog, Menu, protocol, session, shell,
} = require('electron')
const path = require('node:path')
const { setTimeout: delay } = require('node:timers/promises')
const { isClient, runClient } = require('./client.cjs')

// The command line opens no page and needs nothing of the app below.
if (isClient(process.argv)) return void runClient(app)

const { openChannel } = require('./commands.cjs')
const { Downloads, converse, letGo } = require('./files.cjs')
const {
  appURL, scheme, matchesAppOrigin, isAppPage, canRequest, allowsRequest, allowsCheck, createAssetHandler,
} = require('./protocol.cjs')
const { createUpdateChecker, updateInterval } = require('./updates.cjs')
const { applyPerformance, performanceMenu, readPerformance } = require('./performance.cjs')

app.enableSandbox()
applyPerformance(app, readPerformance(app.getPath('userData')))
protocol.registerSchemesAsPrivileged([{
  scheme,
  privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true },
}])

let mainWindow
let runInWindow
let commandPage
const downloads = new Downloads()
let channel
let updateTimer
// Started by the command line. A normal start opens the window.
let hidden = process.argv.includes('--hidden')
let started = false
// What the page said last about its saves: 'saved', 'saving' or 'failed'.
let saveState
// The page has nothing left to save, or the person gave it up, so the window may close.
let mayClose = false
let quitting = false
let restarting = false
let asking = false
let waiting = false
const answerTime = 5000
const mac = process.platform === 'darwin'
const supportsLoopback = process.platform === 'win32' || (mac && parseInt(process.getSystemVersion(), 10) >= 13)
const developerMode = !app.isPackaged
const securePreferences = { sandbox: true, contextIsolation: true, nodeIntegration: false, devTools: developerMode }
const credits = new Set([
  'demo/credits.txt', 'speech/notices.txt', 'speakers/NOTICE.txt', 'translation/credits.txt',
  'THIRD-PARTY-NOTICES.txt',
].map((file) => appURL + file))

function configureSession(ses) {
  ses.webRequest.onBeforeRequest(({ url }, callback) => callback({ cancel: !canRequest(url) }))
  ses.setPermissionCheckHandler((contents, permission, origin, { isMainFrame }) =>
    allowsCheck(mainWindow?.webContents, contents, permission, origin, isMainFrame))
  ses.setPermissionRequestHandler((contents, permission, callback, details) =>
    callback(allowsRequest(mainWindow?.webContents, contents, permission, details.requestingUrl, details.isMainFrame,
      commandPage?.window.webContents)))
  // Without an answer the choice of the page never ends.
  ses.on('file-system-access-restricted', (_event, details, callback) => {
    explainRestricted(details).then(callback, () => callback('deny'))
  })

  // Downloads of the window ask where to save, as always.
  ses.on('will-download', (event, item, contents) => {
    if (contents && contents === commandPage?.window.webContents) downloads.begin(event, item)
  })

  ses.setDisplayMediaRequestHandler((request, callback) => {
    const window = mainWindow
    if (!window || !request.userGesture || !matchesAppOrigin(request.securityOrigin) ||
        request.frame !== window.webContents.mainFrame) {
      callback(null)
      return
    }
    chooseDisplay(window, request).then(callback, () => callback(null))
  }, { useSystemPicker: mac })
}

/** Chromium gives no page this file or folder. */
async function explainRestricted({ webContents, origin, isDirectory, path: chosen }) {
  const window = mainWindow
  if (!window || webContents !== window.webContents || !matchesAppOrigin(origin)) return 'deny'
  const { response } = await dialog.showMessageBox(window, {
    type: 'warning',
    message: `MattCut cannot use this ${isDirectory ? 'folder' : 'file'}.`,
    detail: `${chosen}\n\n${isDirectory
      ? 'System and program folders, whole drives, and the home and Downloads folders themselves are protected. A new folder inside Documents works.'
      : 'System and program folders are protected. Choose a file in another folder.'}`,
    buttons: ['Choose another', 'Cancel'],
    defaultId: 0,
    cancelId: 1,
    noLink: true,
  })
  return response === 0 ? 'tryAgain' : 'deny'
}

async function chooseDisplay(window, request) {
  const sources = await desktopCapturer.getSources({
    types: ['screen', 'window'], thumbnailSize: { width: 0, height: 0 },
  })
  const screens = sources.filter(({ id }) => id.startsWith('screen:'))
  const windows = sources.filter(({ id }) => id.startsWith('window:'))
  if (window.isDestroyed() || !sources.length) return null
  return new Promise((resolve) => {
    let selected = null
    const menu = Menu.buildFromTemplate([
      { label: 'Choose a display or window to record', enabled: false },
      ...[['Displays', screens], ['Windows', windows]].filter(([, entries]) => entries.length)
        .map(([label, entries]) => ({
          label,
          submenu: entries.map((source) => ({
            label: source.name.replaceAll('&', '&&').slice(0, 180),
            click: () => { selected = source },
          })),
        })),
      { type: 'separator' },
      { label: 'Cancel' },
    ])
    menu.popup({
      window,
      callback: () => resolve(selected && {
        video: selected,
        ...(request.audioRequested && supportsLoopback ? { audio: 'loopback' } : {}),
      }),
    })
  })
}

function protectNavigation(contents, isAllowed) {
  contents.on('will-frame-navigate', (event) => {
    if (!event.isMainFrame || !isAllowed(event.url)) event.preventDefault()
  })
  contents.on('will-redirect', (event) => {
    if (!isAllowed(event.url)) event.preventDefault()
  })
}

function createWindow(project) {
  mainWindow = new BrowserWindow({
    title: 'MattCut',
    width: 1440,
    height: 940,
    minWidth: 700,
    minHeight: 520,
    backgroundColor: '#17191c',
    webPreferences: securePreferences,
  })
  const contents = mainWindow.webContents
  contents.setWindowOpenHandler(({ url }) => credits.has(url) ? {
    action: 'allow',
    overrideBrowserWindowOptions: {
      title: 'MattCut Credits', width: 720, height: 520, webPreferences: securePreferences,
    },
  } : { action: 'deny' })
  contents.on('did-create-window', (window, { url }) => {
    window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
    protectNavigation(window.webContents, (target) => target === url)
  })
  protectNavigation(contents, isAppPage)
  mayClose = false
  mainWindow.on('close', (event) => {
    if (mayClose) return
    event.preventDefault()
    void leave()
  })
  // Windows signs out or shuts down. Only changes that are not saved hold that back.
  mainWindow.on('query-session-end', (event) => {
    if (!saveState || saveState === 'saved') return
    event.preventDefault()
    quitting = true
    void leave()
  })
  contents.on('did-finish-load', () => void followSaves(contents))
  mainWindow.on('closed', () => {
    mainWindow = saveState = undefined
    // Its message box may never answer now.
    asking = false
    if (!mac) channel?.windowClosed()
  })
  const loaded = mainWindow.loadURL(appURL + (project ? '?project=' + encodeURIComponent(project) : ''))
  runInWindow = scriptsIn(mainWindow, loaded)
  return loaded
}

async function followSaves(contents) {
  try {
    for (let known = null; ;) saveState = known = await contents.executeJavaScript(`mattcutClosing.next(${JSON.stringify(known)})`)
  } catch {
    // The page is gone.
  }
}

/** What the page answers, or nothing when it is silent. */
const askPage = (run, script) => Promise.race([run(script), delay(answerTime, undefined, { ref: false })])
/** Whether the person has no question of the page to answer. */
const isStuck = async (run) => waiting && !(await askPage(run, 'mattcutClosing.asks()').catch(() => false)) && waiting
/** Says whether the person closes a page that does not answer. */
async function givesUp(window) {
  const { response } = await dialog.showMessageBox(window, {
    type: 'warning',
    message: 'MattCut is not answering.',
    detail: 'If you close it now, your last changes may be lost.',
    buttons: ['Wait', 'Close anyway'],
    defaultId: 0,
    cancelId: 0,
    noLink: true,
  })
  return response === 1
}

/** Closes the window, or quits when that was asked, once the page has saved everything. The page asks the person when that takes long or fails. */
async function leave() {
  if (asking) return
  asking = true
  const window = mainWindow, run = runInWindow
  let state
  try {
    while (!(state = await askPage(run, 'mattcutClosing.state()')) && !(await givesUp(window)));
  } catch {
    // The page is gone, and its changes with it.
  }
  if (state && state !== 'saved' && waiting) {
    // The page should have its question already, or get it soon. It never comes when an error has removed the interface.
    const stuck = (await isStuck(run)) && (await delay(1000), await isStuck(run))
    if (!stuck || !(await givesUp(window))) {
      asking = false
      return
    }
    state = undefined
  }
  asking = false
  if (state && state !== 'saved') {
    waiting = true
    const may = await run('mattcutClosing.mayClose()').catch(() => true)
    waiting = false
    if (!may) {
      quitting = restarting = false
      return
    }
  }
  if (window.isDestroyed()) return
  mayClose = true
  if (quitting) app.quit()
  else window.close()
}

/** Runs scripts in the page of a window once it has loaded. A script in a page that is gone never ends by itself. */
function scriptsIn(window, loaded) {
  const gone = new Promise((_, failed) => {
    const fail = () => failed(Error('The page is gone.'))
    window.once('closed', fail)
    window.webContents.once('render-process-gone', fail)
  })
  gone.catch(() => {})
  loaded.catch(() => {})
  return (script) => Promise.race([gone, loaded.then(() => window.webContents.executeJavaScript(script))])
}

/** The page that carries out commands. Nobody sees or hears it. */
function openCommandPage() {
  const window = new BrowserWindow({
    show: false, focusable: false, skipTaskbar: true, webPreferences: { ...securePreferences, backgroundThrottling: false },
  })
  const contents = window.webContents
  contents.setAudioMuted(true)
  contents.setWindowOpenHandler(() => ({ action: 'deny' }))
  protectNavigation(contents, () => false)
  contents.once('render-process-gone', () => window.destroy())
  window.once('closed', () => { commandPage = undefined })
  return { window, run: scriptsIn(window, window.loadURL(appURL + '?commands=1')) }
}

/** Carries out a command in a page, with its files and its progress. */
const command = (contents, run, message, progress, { folder, signal }) =>
  converse({ call: (part) => run(`mattcutCommand(${JSON.stringify(part)})`), contents, downloads, message, folder, signal, progress })

function listen() {
  return openChannel({
    profile: app.getPath('userData'),
    version: app.getVersion(),
    runPage(message, progress, more) {
      commandPage ??= openCommandPage()
      return command(commandPage.window.webContents, commandPage.run, message, progress, more)
    },
    closePage: () => commandPage?.window.destroy(),
    tidyPage: async () => commandPage && letGo(commandPage.window.webContents),
    runWindow: async (message, progress, more) => command(mainWindow.webContents, runInWindow, message, progress, more),
    tidyWindow: async () => mainWindow && letGo(mainWindow.webContents),
    showWindow(project) {
      hidden = false
      return openWindow(project).catch((error) => {
        reportStartupError(error)
        throw error
      })
    },
    hasWindow: () => !!mainWindow,
    stays: () => mac && !hidden,
    quit: () => app.quit(),
  }).then((opened) => { channel = opened })
}

// The editor runs its own action on the timeline. Text fields, open dialogs and other windows get the text action.
async function runEdit(command, window) {
  const contents = window?.webContents
  if (!contents) return
  let handled = false
  if (window === mainWindow && matchesAppOrigin(contents.getURL())) {
    handled = await contents.executeJavaScript(
      `!window.dispatchEvent(new CustomEvent('mattcut:edit', { cancelable: true, detail: '${command}' }))`,
    ).catch(() => false)
  }
  if (!handled && !contents.isDestroyed()) contents[command]()
}

function editMenu() {
  const entry = (command, label, accelerator) => ({
    label,
    accelerator,
    // As in Electron's own menu, the page receives the clipboard keys itself.
    registerAccelerator: !['cut', 'copy', 'paste'].includes(command),
    click: (_item, window) => void runEdit(command, window),
  })
  return {
    label: 'Edit',
    submenu: [
      entry('undo', 'Undo', 'CommandOrControl+Z'),
      entry('redo', 'Redo', process.platform === 'win32' ? 'Control+Y' : 'Shift+CommandOrControl+Z'),
      { type: 'separator' },
      entry('cut', 'Cut', 'CommandOrControl+X'),
      entry('copy', 'Copy', 'CommandOrControl+C'),
      entry('paste', 'Paste', 'CommandOrControl+V'),
      ...(mac ? [{ role: 'pasteAndMatchStyle' }] : []),
      entry('delete', 'Delete'),
      { type: 'separator' },
      entry('selectAll', 'Select All', 'CommandOrControl+A'),
      ...(mac ? [
        { type: 'separator' },
        { label: 'Substitutions', submenu: [
          { role: 'showSubstitutions' }, { type: 'separator' },
          { role: 'toggleSmartQuotes' }, { role: 'toggleSmartDashes' }, { role: 'toggleTextReplacement' },
        ] },
        { label: 'Speech', submenu: [{ role: 'startSpeaking' }, { role: 'stopSpeaking' }] },
      ] : []),
    ],
  }
}

function configureUpdates() {
  const updates = createUpdateChecker({
    version: app.getVersion(),
    getWindow: () => mainWindow,
    showMessageBox: dialog.showMessageBox,
    openExternal: shell.openExternal,
  })
  const check = (manual = false) => {
    void updates.check(manual).catch((error) => console.error('MattCut update dialog failed:', error.message))
  }
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    ...(mac ? [{ role: 'appMenu' }] : []),
    editMenu(),
    performanceMenu({
      folder: app.getPath('userData'),
      getWindow: () => mainWindow,
      isSaved: async () => !!mainWindow && await askPage(runInWindow, 'mattcutClosing.state()').catch(() => {}) === 'saved',
      showMessageBox: dialog.showMessageBox,
      showErrorBox: dialog.showErrorBox,
      restart: () => {
        restarting = true
        app.quit()
      },
    }),
    // The ready-made menu has a Zoom entry that only works on macOS.
    mac ? { role: 'windowMenu' } : { label: 'Window', submenu: [{ role: 'minimize' }, { role: 'close' }] },
    { role: 'help', submenu: [{ label: 'Check for Updates…', click: () => check(true) }] },
  ]))
  check()
  updateTimer = setInterval(check, updateInterval)
}

async function start() {
  const root = developerMode ? path.join(__dirname, '../web/dist') : path.join(process.resourcesPath, 'web-dist')
  const ses = session.defaultSession
  ses.protocol.handle(scheme, await createAssetHandler(root))
  configureSession(ses)
  started = true
  // Not earlier, because macOS can send it for the start itself.
  app.on('activate', () => {
    if (!mainWindow) showWindow()
  })
  if (hidden) return listen()
  // Without the channel the editor works as usual. The command line then says that MattCut could not start.
  await Promise.all([openWindow(), listen().catch((error) => console.error('MattCut takes no commands:', error.code))])
}

async function openWindow(project) {
  if (mainWindow) {
    if (mainWindow.isMinimized()) mainWindow.restore()
    mainWindow.focus()
    return
  }
  app.dock?.show()
  await createWindow(project)
  if (!updateTimer) configureUpdates()
}

function showWindow() {
  hidden = false
  if (started) void openWindow().catch(reportStartupError)
}

function reportStartupError(error) {
  if (!hidden) dialog.showErrorBox('MattCut could not open', error.message)
  app.quit()
}

if (app.requestSingleInstanceLock({ hidden })) {
  if (hidden) app.dock?.hide()
  app.on('second-instance', (_event, _words, _folder, second) => {
    if (!second?.hidden) showWindow()
  })
  app.on('window-all-closed', () => {
    if (!mac) app.quit()
  })
  app.on('before-quit', (event) => {
    if (mainWindow && !mayClose) {
      event.preventDefault()
      quitting = true
      return void leave()
    }
    clearInterval(updateTimer)
  })
  app.on('will-quit', () => {
    channel?.close()
    if (restarting) app.relaunch({ args: process.argv.slice(1).filter((word) => word !== '--hidden') })
  })
  void app.whenReady().then(start).catch(reportStartupError)
} else {
  app.quit()
}
