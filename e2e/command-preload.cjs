// Preloaded with NODE_OPTIONS, which runs before Electron has its own module. So the mocks wait until the app has loaded it.
const Module = require('node:module')

// Stands for a PC on which PowerShell is blocked: `missing` cannot be started, and `refused` ends with code 1.
const blocked = process.env.E2E_POWERSHELL
if (blocked) {
  const children = require('node:child_process'), { spawn } = children
  children.spawn = (program, words, options) => !/powershell\.exe$/i.test(program) ? spawn(program, words, options)
    : blocked === 'missing' ? spawn(program + '.missing', words, options) : spawn(process.env.ComSpec, ['/d', '/c', 'exit 1'], options)
}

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
