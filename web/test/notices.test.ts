import { strict as assert } from 'node:assert'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { build, type Rolldown } from 'vite'
// @ts-ignore The build scripts have no types.
import { installerEntries, packageFolder, readPackage } from '../scripts/notices.mjs'

const root = fileURLToPath(new URL('../', import.meta.url))
const versionOf = (name: string) => JSON.parse(readFileSync(join(root, 'node_modules', name, 'package.json'), 'utf8')).version

const built = build({ root, logLevel: 'error', build: { write: false } }) as Promise<Rolldown.RolldownOutput>

test('a build contains the notices of everything it ships', async () => {
  const { output } = await built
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
    entry('IBM Plex Mono v6.3.0, font version 2.3').includes(
      '\nCopyright: Copyright © 2017 IBM Corp. with Reserved Font Name "Plex"\n',
    ),
  )
  const transformers = entry(`@huggingface/transformers ${versionOf('@huggingface/transformers')}`)
  for (const answer of ['71091338', '6768642', '43053803', '42919752', '55142565'])
    assert.match(transformers, new RegExp(`^https://stackoverflow\\.com/a/${answer}\\b.* CC BY-SA [34]\\.0 \\(https://creativecommons\\.org/`, 'm'))
  for (const [name, license] of [
    ['audiobuffer-to-wav', 'MIT'], ['fft.js', 'MIT'], ['huggingface_hub', 'Apache-2.0'], ['librosa', 'ISC'],
    ['llama-tokenizer-js', 'MIT'], ['torchaudio', 'BSD-2-Clause'], ['transformers', 'Apache-2.0'],
  ])
    assert.ok(entry(`${name} (Adapted by Transformers.js 3.8.1)`).includes(`\nLicence: ${license}\n`), name)
  for (const model of ['CAM++', 'OPUS-MT Chinese to English', 'OPUS-MT English to Chinese', 'Silero VAD', 'Whisper Base', 'Whisper Tiny'])
    assert.ok(text.includes('='.repeat(80) + '\n' + model + ' '), model)
  assert.ok(text.includes('\nWINDOWS INSTALLER\n\nThese parts are only in the installer for Windows.\n\n' + '='.repeat(80) + '\nNSIS 3.04\n'))
  for (const [title, license, source, words] of [
    ['NSIS 3.04', 'zlib/libpng license', 'https://github.com/kichik/nsis/tree/v304', 'The origin of this software must not be misrepresented'],
    ['Nsis7z plug-in 19.00', undefined, 'https://nsis.sourceforge.io/Nsis7z_plug-in', 'use this plugin under LGPL license (7z uses one)'],
    ['SpiderBanner plug-in (no version named, file of 24 June 2016)', undefined, 'https://nsis.sourceforge.io/SpiderBanner_plug-in', 'no licence for the plug-in'],
    ['StdUtils plug-in 1.16', 'GNU Lesser General Public License, version 2.1 or (at your option) any later version', 'https://github.com/lordmulder/stdutils/tree/1.16', 'GNU LESSER GENERAL PUBLIC LICENSE\n                       Version 2.1'],
    ['WinShell plug-in (no version in the file, which is of 5 October 2014)', 'Freeware', 'https://nsis.sourceforge.io/WinShell_plug-in', 'License: Freeware'],
  ] as const) {
    const part = entry(title)
    assert.equal(/^Licence: (.*)$/m.exec(part)?.[1], license, title)
    assert.ok(part.includes(`\nSource: ${source}\n`) && part.includes(words), title)
  }
  // The DLL of StdUtils holds code of three others.
  for (const words of [
    'It also holds code of RHash, BLAKE2 and the Apache Group.',
    'https://github.com/lordmulder/stdutils/tree/1.16/Contrib/StdUtils/src/rhash\n',
    'Copyright (c) 2005-2014 Aleksey Kravchenko <rhash.admin@gmail.com>\n\nPermission is hereby granted, free of charge,',
    'https://github.com/lordmulder/stdutils/tree/1.16/Contrib/StdUtils/src/blake2\n',
    'Written in 2012 by Samuel Neves <sneves@dei.uc.pt>\n',
    'CC0 1.0 Universal\n',
    'https://github.com/lordmulder/stdutils/blob/1.16/Contrib/StdUtils/src/Base64.cpp\n',
    'Copyright (c) 1995-1999 The Apache Group.  All rights reserved.\n\nRedistribution and use in source and binary forms',
    'project, please see <http://www.apache.org/>.',
  ])
    assert.ok(entry('StdUtils plug-in 1.16').includes(words), words)
  assert.equal(text.match(/no licence stated for the conversion/g)?.length, 2)
  assert.ok(!text.includes('\r') && !/[A-Z]:[\\/]/.test(text))
})

test('a build names the Microsoft file of the Windows app', async () => {
  const file = (await built).output.find(({ fileName }) => fileName === 'THIRD-PARTY-NOTICES.txt')
  assert.ok(file?.type === 'asset')
  const text = String(file.source)
  assert.equal(text.match(/^WINDOWS APP$/gm)?.length, 1)
  const part = text.slice(text.indexOf('\nWINDOWS APP\n'), text.indexOf('\nWINDOWS INSTALLER\n'))
  for (const words of [
    '\nThis part is only in the app for Windows.\n',
    '\nd3dcompiler_47.dll (Direct3D HLSL Compiler)\n',
    'unchanged',
    'https://learn.microsoft.com/en-us/legal/windows-sdk/license\n',
    'https://learn.microsoft.com/en-us/legal/windows-sdk/redist\n',
  ])
    assert.ok(part.includes(words), words)
})

test('a build has one IBM Plex Mono face, with the unchanged file and without Chinese', async () => {
  const assets = (await built).output.filter((one) => one.type === 'asset')
  const faces = assets
    .filter(({ fileName }) => fileName.endsWith('.css'))
    .flatMap(({ source }) => String(source).match(/@font-face\s*\{[^}]*\}/g) ?? [])
    .filter((face) => face.includes('IBM Plex Mono'))
  assert.equal(faces.length, 1)
  const fileName = /assets\/[^)"']+\.woff2/.exec(faces[0])?.[0]
  const font = assets.find((one) => one.fileName === fileName)
  assert.ok(font)
  assert.ok(readFileSync(join(root, 'src/fonts/IBMPlexMono-Medium.woff2')).equals(font.source as Uint8Array))
  const ranges = [...faces[0].matchAll(/U\+([\dA-F?]+)(?:-([\dA-F]+))?/gi)].map(([, first, last]) => [
    parseInt(first.replaceAll('?', '0'), 16),
    parseInt(last ?? first.replaceAll('?', 'F'), 16),
  ])
  assert.ok(ranges.length)
  for (const [first, last] of ranges)
    for (const [from, to] of [[0x2e80, 0x9fff], [0xf900, 0xfaff], [0xff00, 0xffef], [0x20000, 0x10ffff]])
      assert.ok(last < from || first > to, `U+${first.toString(16)}-${last.toString(16)}`)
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
    assert.throws(make('shared', 'CC-BY-SA-4.0', text), /shared has the licence "CC-BY-SA-4\.0", which is not accepted/)
    for (const license of ['LGPL-2.1-or-later', 'Zlib', 'zlib/libpng license', 'Freeware'])
      assert.throws(make(license.replace('/', ' '), license, text), /which is not accepted/)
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

test('a part of the Windows installer without its text stops the build', () => {
  const folder = mkdtempSync(join(tmpdir(), 'mattcut-notices-'))
  try {
    writeFileSync(join(folder, 'empty.txt'), '\n')
    for (const text of [undefined, 'none.txt', 'empty.txt'])
      assert.throws(() => installerEntries([{ name: 'Part', version: '1', text }], folder), /Part has no licence text/)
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
