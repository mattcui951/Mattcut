import { strict as assert } from 'node:assert'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { build, type Rolldown } from 'vite'
// @ts-ignore The build scripts have no types.
import { packageFolder, readPackage } from '../scripts/notices.mjs'

const root = fileURLToPath(new URL('../', import.meta.url))
const versionOf = (name: string) => JSON.parse(readFileSync(join(root, 'node_modules', name, 'package.json'), 'utf8')).version

test('a build contains the notices of everything it ships', async () => {
  const { output } = (await build({ root, logLevel: 'error', build: { write: false } })) as Rolldown.RolldownOutput
  const file = output.find(({ fileName }) => fileName === 'THIRD-PARTY-NOTICES.txt')
  assert.ok(file?.type === 'asset')
  const text = String(file.source)
  /** The head of an entry, up to its licence text. */
  const entry = (title: string) => {
    const found = text.split('='.repeat(80) + '\n').find((part) => part.startsWith(title + '\n'))
    assert.ok(found, title)
    return found
  }
  const bunny = versionOf('mediabunny')
  assert.match(entry(`mediabunny ${bunny}`), /^Licence: MPL-2\.0$/m)
  assert.ok(entry(`mediabunny ${bunny}`).includes(`\nSource: https://registry.npmjs.org/mediabunny/-/mediabunny-${bunny}.tgz\n`))
  assert.match(entry(`mediabunny ${bunny}`), /^Copyright: Copyright \(c\) 2026-present, Vanilagy and contributors$/m)
  assert.match(entry(`mediabunny ${bunny}`), /^The source code of this version is available at the address above/m)
  for (const name of ['react', 'react-dom', 'scheduler', 'lucide-react', '@huggingface/transformers', 'onnxruntime-web'])
    entry(`${name} ${versionOf(name)}`)
  entry(`Inter (@fontsource-variable/inter ${versionOf('@fontsource-variable/inter')})`)
  assert.ok(
    entry(`IBM Plex Mono (@fontsource/ibm-plex-mono ${versionOf('@fontsource/ibm-plex-mono')})`).includes(
      '\nCopyright: Copyright © 2017 IBM Corp. with Reserved Font Name "Plex"\n',
    ),
  )
  for (const [name, license] of [
    ['audiobuffer-to-wav', 'MIT'], ['fft.js', 'MIT'], ['huggingface_hub', 'Apache-2.0'], ['librosa', 'ISC'],
    ['llama-tokenizer-js', 'MIT'], ['torchaudio', 'BSD-2-Clause'], ['transformers', 'Apache-2.0'],
  ])
    assert.ok(entry(`${name} (Adapted by Transformers.js 3.8.1)`).includes(`\nLicence: ${license}\n`), name)
  for (const model of ['CAM++', 'OPUS-MT Chinese to English', 'OPUS-MT English to Chinese', 'Silero VAD', 'Whisper Base', 'Whisper Tiny'])
    assert.ok(text.includes('='.repeat(80) + '\n' + model + ' '), model)
  assert.equal(text.match(/no licence stated for the conversion/g)?.length, 2)
  assert.ok(!text.includes('\r') && !/[A-Z]:[\\/]/.test(text))
})

test('a package needs a licence file and an accepted licence', () => {
  const folder = mkdtempSync(join(tmpdir(), 'mattcut-notices-'))
  const make = (name: string, license: string | undefined, text?: string) => {
    const path = join(folder, name)
    mkdirSync(path)
    writeFileSync(join(path, 'package.json'), JSON.stringify({ name, version: '1.2.3', license, repository: 'https://example.com/' + name }))
    if (text) writeFileSync(join(path, 'LICENSE.txt'), text)
    return () => readPackage(path, root)
  }
  try {
    const text = 'MIT License\r\n\r\nCopyright (c) 2026 Somebody\r\n'
    assert.throws(make('bare', 'MIT'), /bare has no licence file/)
    assert.throws(make('strict', 'GPL-3.0', text), /strict has the licence "GPL-3\.0", which is not accepted/)
    assert.throws(make('either', 'MIT OR GPL-3.0', text), /either has the licence/)
    assert.throws(make('silent', undefined, text), /silent has the licence undefined/)
    const good = make('good', 'MIT', text)()
    assert.deepEqual(good.copyright, ['Copyright (c) 2026 Somebody'])
    assert.equal(good.text, 'MIT License\n\nCopyright (c) 2026 Somebody')
    assert.deepEqual(good.source, ['https://example.com/good', 'https://registry.npmjs.org/good/-/good-1.2.3.tgz'])
  } finally {
    rmSync(folder, { recursive: true, force: true })
  }
})

test('another version of Transformers.js needs a new check of the packages inside it', () => {
  const folder = mkdtempSync(join(tmpdir(), 'mattcut-notices-'))
  try {
    writeFileSync(join(folder, 'package.json'), JSON.stringify({ name: '@huggingface/transformers', version: '3.8.2', license: 'Apache-2.0' }))
    assert.throws(() => readPackage(folder, root), /3\.8\.2, not 3\.8\.1\. The packages inside transformers\.min\.js must be checked again/)
  } finally {
    rmSync(folder, { recursive: true, force: true })
  }
})

test('the entry of jinja is the version inside Transformers.js', () => {
  const { name, version, source } = readPackage(join(root, 'node_modules/@huggingface/jinja'), root)
  assert.equal(`${name} ${version}`, '@huggingface/jinja 0.5.3')
  assert.ok(source.includes('https://registry.npmjs.org/@huggingface/jinja/-/jinja-0.5.3.tgz'))
})

test('modules are counted for the package that holds them', () => {
  const web = 'C:/web'
  assert.equal(packageFolder('C:\\web\\node_modules\\a\\node_modules\\@b\\c\\d.js', web), 'C:/web/node_modules/a/node_modules/@b/c')
  assert.equal(packageFolder('\0C:/web/node_modules/a/d.js?commonjs', web), 'C:/web/node_modules/a')
  assert.match(packageFolder('\0vite/preload-helper.js', web), /vite$/)
  assert.match(packageFolder('\0rolldown/runtime.js', web), /rolldown$/)
  assert.equal(packageFolder('C:/web/src/main.tsx', web), undefined)
  assert.throws(() => packageFolder('\0other/helper.js', web), /belongs to no known package/)
})
