const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const test = require('node:test')

test('the Windows installer leaves out elevate.exe, which nothing of ours starts', () => {
  const settings = fs.readFileSync(path.join(__dirname, '../electron-builder.yml'), 'utf8')
  const nsis = /^nsis:\r?\n((?: .*\r?\n)+)/m.exec(settings)[1]
  assert.match(nsis, /^ {2}packElevateHelper: false\r?$/m)
  // With this setting electron-builder packs the file all the same.
  assert.doesNotMatch(nsis, /^ {2}perMachine: true/m)
})
