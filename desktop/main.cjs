const {
  app, BrowserWindow, desktopCapturer, dialog, Menu, protocol, session, shell,
} = require('electron')
const path = require('node:path')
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
let updateTimer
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
    callback(allowsRequest(mainWindow?.webContents, contents, permission, details.requestingUrl, details.isMainFrame)))
  // Without an answer the choice of the page never ends.
  ses.on('file-system-access-restricted', (_event, details, callback) => {
    explainRestricted(details).then(callback, () => callback('deny'))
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

function createWindow() {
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
  mainWindow.on('closed', () => { mainWindow = undefined })
  return mainWindow.loadURL(appURL)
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
      showMessageBox: dialog.showMessageBox,
      showErrorBox: dialog.showErrorBox,
      restart: () => {
        app.relaunch()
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
  await createWindow()
  configureUpdates()
  app.on('activate', () => {
    if (!mainWindow) void createWindow().catch(reportStartupError)
  })
}

function reportStartupError(error) {
  dialog.showErrorBox('MattCut could not open', error.message)
  app.quit()
}

if (app.requestSingleInstanceLock()) {
  app.on('second-instance', () => {
    if (!mainWindow) return
    if (mainWindow.isMinimized()) mainWindow.restore()
    mainWindow.focus()
  })
  app.on('window-all-closed', () => {
    if (!mac) app.quit()
  })
  app.on('before-quit', () => clearInterval(updateTimer))
  void app.whenReady().then(start).catch(reportStartupError)
} else {
  app.quit()
}
