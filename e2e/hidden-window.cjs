// A plain Electron window for the hidden window test. It hides when the test sends a message.
const { app, BrowserWindow } = require('electron')

app.whenReady().then(() => {
  const window = new BrowserWindow({ width: 1440, height: 1000 })
  window.loadURL('about:blank')
  process.once('message', () => window.hide())
})
