// Preloaded with NODE_OPTIONS, which runs before Electron has its own module. So the mocks wait until the app has loaded it.
const Module = require('node:module')

const load = Module._load
Module._load = function (request, ...rest) {
  const loaded = load.call(this, request, ...rest)
  if (request === 'electron') {
    Module._load = load
    require('./electron-mocks.cjs')
    require('./command-watch.cjs')
  }
  return loaded
}
