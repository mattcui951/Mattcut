const assert = require('node:assert/strict')
const { spawnSync } = require('node:child_process')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const test = require('node:test')
const { awkward, runIn, shells, strangeName } = require('./shells.cjs')

const windows = process.platform === 'win32'
const words = ['help', ...awkward, '--json', '--version', '--', '-', 'end']

/** A project folder in which node stands in for Electron and prints what it was given. */
function projectFolder(t, inside = '') {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'mattcut launch & more (1) ')), root = path.join(folder, inside)
  t.after(() => fs.rmSync(folder, { recursive: true, force: true, maxRetries: 5 }))
  const desktop = path.join(root, 'desktop'), dist = path.join(desktop, 'node_modules/electron/dist'), name = windows ? 'electron.exe' : 'electron'
  fs.mkdirSync(dist, { recursive: true })
  fs.cpSync(path.join(__dirname, '../bin'), path.join(desktop, 'bin'), { recursive: true })
  fs.copyFileSync(process.execPath, path.join(dist, name))
  fs.writeFileSync(path.join(dist, '../path.txt'), name)
  for (const file of ['client.cjs', 'commands.cjs']) fs.copyFileSync(path.join(__dirname, '..', file), path.join(desktop, file))
  fs.writeFileSync(path.join(desktop, 'index.js'), `
    const { isClient, wordsOf } = require('./client.cjs')
    console.log(JSON.stringify({ client: isClient(process.argv), words: wordsOf(process.argv, process.env.MATTCUT_LINE), asNode: process.env.ELECTRON_RUN_AS_NODE, folder: process.cwd() }))
    process.exitCode = 5`)
  return { desktop, launcher: path.join(desktop, 'bin', 'mattcut') }
}
const env = { ...process.env, ELECTRON_RUN_AS_NODE: '1' }
const check = ({ stdout, stderr, code }, wanted = words) => {
  assert.equal(stderr, '')
  assert.deepEqual(JSON.parse(stdout), { client: true, words: wanted, folder: os.tmpdir() })
  assert.equal(code, 5)
}

for (const shell of shells) {
  test(`the words, the working folder and the code pass through the launcher from ${shell}`, async (t) => {
    const { launcher } = projectFolder(t)
    check(await runIn(shell, launcher, words, { env }))
    check(await runIn(shell, launcher, [], { env }), [])
  })
  test(`a strange folder name is not read as code by the launcher from ${shell}`, async (t) => {
    const { launcher } = projectFolder(t, strangeName)
    check(await runIn(shell, launcher, words, { env }))
  })
}

test('plain words pass through the launcher from another batch file, which goes on after it', { skip: !windows }, (t) => {
  const { launcher } = projectFolder(t), script = path.join(launcher, '..', 'say.cmd')
  fs.writeFileSync(script, `@echo off\r\ncall "%~dp0mattcut.cmd" help "two words" --json\r\nexit /b %errorlevel%\r\n`)
  const { stdout, stderr, status: code } = spawnSync('cmd', ['/d', '/s', '/c', `""${script}""`], { cwd: os.tmpdir(), env, encoding: 'utf8', windowsVerbatimArguments: true })
  check({ stdout, stderr, code }, ['help', 'two words', '--json'])
})
