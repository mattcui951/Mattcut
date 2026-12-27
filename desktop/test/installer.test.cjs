const assert = require('node:assert/strict')
const { createHash } = require('node:crypto')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const test = require('node:test')
const { deflateRawSync } = require('node:zlib')
const { afterAllArtifactBuild, pluginsIn, preparePlugin } = require('../scripts/stdutils.cjs')

const read = (file) => fs.readFileSync(path.join(__dirname, '..', file), 'utf8').replaceAll('\r', '')
const settings = read('electron-builder.yml')
const nsis = /^nsis:\n((?: .*\n)+)/m.exec(settings)[1]
/** The lines of a macro in our additions to the installer, without comments. */
const macro = (name) => new RegExp(`^!macro ${name}\\n([^]*?)^!macroend`, 'm').exec(read('installer.nsh'))[1].replace(/(^| )#.*$/gm, '')

test('the Windows installer leaves out elevate.exe, which nothing of ours starts', () => {
  assert.match(nsis, /^ {2}packElevateHelper: false$/m)
  // With this setting electron-builder packs the file all the same.
  assert.doesNotMatch(nsis, /^ {2}perMachine: true/m)
})

test('the Windows installer is built with our StdUtils and checked for it', () => {
  assert.match(nsis, /^ {2}include: installer\.nsh$/m)
  assert.match(settings, /^afterAllArtifactBuild: \.\/scripts\/stdutils\.cjs$/m)
  assert.match(macro('customHeader'), /^ {2}!addplugindir \/x86-unicode "\$\{PROJECT_DIR\}\\out\\stdutils"$/m)
  assert.match(read('scripts/prepare.cjs'), /^if \(process\.platform === 'win32'\) preparePlugin\(output\)$/m)
})

test('a missing or different StdUtils stops the build and is named with its address', async (t) => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'mattcut-stdutils-')), kept = path.join(folder, 'StdUtils.2026-12-14.zip')
  t.after(() => fs.rmSync(folder, { recursive: true, force: true }))
  const says = (words) => ({ message }) => [kept, 'https://github.com/lordmulder/stdutils/releases/download/1.16/', words].every((one) => message.includes(one))
  await assert.rejects(preparePlugin(folder, async () => { throw Error('no network') }), says('is missing and could not be fetched'))
  await assert.rejects(preparePlugin(folder, async () => new Response('', { status: 404 })), says('status 404'))
  await assert.rejects(preparePlugin(folder, async () => new Response('other')), says('is not the expected file'))
  assert.deepEqual(fs.readdirSync(folder), [])
  fs.writeFileSync(kept, 'changed')
  await assert.rejects(preparePlugin(folder, () => assert.fail('A kept file is not fetched again.')), says('is not the expected file'))
  assert.deepEqual(fs.readdirSync(folder), [path.basename(kept)])
})

test('the StdUtils inside a finished installer and its uninstaller is found by its hash', (t) => {
  const number = (value) => { const data = Buffer.alloc(4); data.writeUInt32LE(value); return data }
  const block = (data) => { const small = deflateRawSync(data); return Buffer.concat([number(small.length + 2 ** 31), small]) }
  /** A file in the layout of NSIS: start program, header, files, checksum. */
  const made = (...blocks) => {
    const all = Buffer.concat([block(Buffer.from('header')), ...blocks])
    return Buffer.concat([Buffer.alloc(512), number(0), number(0xdeadbeef), Buffer.from('NullsoftInst'), number(6), number(all.length + 32), all, number(0)])
  }
  const plugin = (version) => Buffer.from(`NSIS StdUtils plug-in ${version}`, 'utf16le')
  const packed = Buffer.from('packed app')
  const installer = made(Buffer.concat([number(packed.length), packed]), block(plugin(1)), block(Buffer.from('System')), block(made(block(plugin(2)))))
  assert.deepEqual(pluginsIn(installer), [1, 2].map((version) => createHash('sha256').update(plugin(version)).digest('hex')))

  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'mattcut-stdutils-')), file = path.join(folder, 'MattCut.exe')
  t.after(() => fs.rmSync(folder, { recursive: true, force: true }))
  for (const content of [installer, made()]) {
    fs.writeFileSync(file, content)
    assert.throws(() => afterAllArtifactBuild({ artifactPaths: [file] }), /must not be used/)
  }
})
