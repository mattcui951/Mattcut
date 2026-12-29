import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { adapted, answers, fonts, installer, models, sharedTexts, windowsApp } from './notices-list.mjs'

const file = 'THIRD-PARTY-NOTICES.txt'
const accepted = [
  'MIT', 'ISC', 'BSD-2-Clause', 'BSD-3-Clause', 'Apache-2.0', 'MPL-2.0', 'OFL-1.1', 'CC0-1.0', 'CC-BY-4.0', '0BSD', 'Unlicense',
]
// Packages in the runtime files that scripts/speech.mjs and scripts/speakers.mjs copy. Vite does not see them.
// The two runtimes hold different versions of onnxruntime-common.
const copied = [
  '@huggingface/transformers', '@huggingface/jinja', 'onnxruntime-web', 'onnxruntime-common',
  'onnxruntime-web/node_modules/onnxruntime-common',
]
// transformers.min.js holds its own copy of jinja, which is older than the installed package.
const bundledJinja = '0.5.3'
const checkedTransformers = '3.8.1'
// The licence file of mediabunny names no holder. This line stands at the head of its source files.
const copyrights = { mediabunny: 'Copyright (c) 2026-present, Vanilagy and contributors' }
// Packages of ONNX Runtime come without their licence file.
const licenseFiles = {
  'onnxruntime-web': 'public/speakers/LICENSE-ONNXRuntime.txt',
  'onnxruntime-common': 'public/speakers/LICENSE-ONNXRuntime.txt',
}
const notes = {
  '@huggingface/transformers': [
    'Transformers.js also holds short pieces adapted from these answers on Stack Overflow:', ...answers,
  ].join('\n'),
  mediabunny: 'The source code of this version is available at the address above under the Mozilla Public License 2.0.',
  'onnxruntime-web': 'The notices of the software inside ONNX Runtime are in speakers/NOTICE-ONNXRuntime.txt.',
}

const read = (path) => readFileSync(path, 'utf8').replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').replace(/^\n+|\s+$/g, '')

/** The folder of the package a module belongs to, or nothing for a module of our own. */
export function packageFolder(id, root) {
  const path = id.replace(/^\0/, '').replaceAll('\\', '/').replace(/[?#].*$/, '')
  const inside = /^(.*\/node_modules\/(?:@[^/]+\/)?[^/]+)/.exec(path)
  if (inside) return inside[1]
  if (/^(?:__)?vite[-/]/.test(path)) return join(root, 'node_modules/vite')
  if (path.startsWith('rolldown/')) return join(root, 'node_modules/rolldown')
  if (path.startsWith(root.replaceAll('\\', '/') + '/')) return undefined
  throw Error(`Third-party notices: ${id} belongs to no known package.`)
}

function checkLicense(name, license) {
  if (!accepted.includes(license)) throw Error(`Third-party notices: ${name} has the licence ${JSON.stringify(license)}, which is not accepted.`)
}

/** Reads what the notices say about an installed package. Refuses one without an accepted licence. */
export function readPackage(folder, root) {
  const { name, version: installed, license, repository, author } = JSON.parse(readFileSync(join(folder, 'package.json'), 'utf8'))
  if (name === '@huggingface/transformers' && installed !== checkedTransformers)
    throw Error(
      `Third-party notices: ${name} is ${installed}, not ${checkedTransformers}. The packages inside transformers.min.js must be checked again.`,
    )
  const version = name === '@huggingface/jinja' ? bundledJinja : installed
  checkLicense(name, license)
  const files = readdirSync(folder).filter((entry) => /^(?:licen[cs]e|copying)(?:[.-]|$)/i.test(entry)).sort().map((entry) => join(folder, entry))
  if (!files.length && licenseFiles[name]) files.push(join(root, licenseFiles[name]))
  if (!files.length) throw Error(`Third-party notices: ${name} has no licence file.`)
  // The file of Vite goes on with the packages inside Vite itself.
  const text = files.map(read).join('\n\n').replace(/\n# Licenses of bundled dependencies\n[^]*$/, '').trimEnd()
  const lines = text.split('\n').filter((line) => /^Copyright\b/.test(line))
  const copyright = copyrights[name] ? [copyrights[name]] : lines.length ? lines : [author?.name ?? author].filter(Boolean)
  if (!copyright.length) throw Error(`Third-party notices: ${name} names no copyright holder and no author.`)
  const address = (repository?.url ?? repository ?? '').replace(/^git\+/, '').replace(/\.git$/, '')
  const archive = `https://registry.npmjs.org/${name}/-/${name.split('/').pop()}-${version}.tgz`
  return { name, version, license, copyright, text, source: [address, archive].filter(Boolean), note: notes[name] }
}

const bar = '='.repeat(80)
const lineOf = (label, values) => [values].flat().filter(Boolean).map((value) => `${label}: ${value}\n`).join('')
const entry = (one) =>
  `${bar}\n${one.name} ${one.version}\n\n` +
  lineOf('Copyright', one.copyright) + lineOf('Licence', one.license) + lineOf('Source', one.source) +
  lineOf('Conversion', one.conversion) + lineOf('Original', one.original) + lineOf('Changes', one.changes) +
  (one.note ? one.note + '\n' : '') + `\n${one.text}\n\n`
const key = ({ name, version }) => `${name.toLowerCase()} ${version}`
const section = (title, list) =>
  `${title}\n\n` + [...list].sort((a, b) => (key(a) < key(b) ? -1 : 1)).map(entry).join('')

/** The parts of the Windows installer with their texts. Their licences are written by hand and allow nothing for a package. */
export function installerEntries(list, root) {
  return list.map((one) => {
    const text = one.text && existsSync(join(root, one.text)) && read(join(root, one.text))
    if (!text) throw Error(`Third-party notices: ${one.name} has no licence text.`)
    return { ...one, text }
  })
}

/** The whole file, from the folders of the shipped packages. */
export function noticesText(folders, root) {
  const packages = new Map()
  for (const folder of folders) {
    const one = readPackage(folder, root)
    if (!fonts.some((font) => font.package === one.name)) packages.set(key(one), one)
  }
  const adaptedEntries = adapted.map((one) => {
    checkLicense(one.name, one.license)
    return { ...one, version: `(Adapted by Transformers.js ${checkedTransformers})`, text: read(join(root, one.text)) }
  })
  const fontEntries = fonts.map((font) => {
    if (!font.package) {
      checkLicense(font.name, font.license)
      return { ...font, text: read(join(root, font.text)) }
    }
    const { version, license, text, source } = readPackage(join(root, 'node_modules', font.package), root)
    return { ...font, version: `(${font.package} ${version})`, license, text, source }
  })
  const modelEntries = models.map((model) => {
    checkLicense(model.name, model.license)
    if (!model.text && !sharedTexts[model.license]) throw Error(`Third-party notices: ${model.name} has no licence text.`)
    return { ...model, text: model.text ? read(join(root, model.text)) : `The full text of ${model.license} is at the end of this file.` }
  })
  return (
    'THIRD-PARTY NOTICES\n\nMattCut includes the following software, fonts and models.\n\n' +
    section('SOFTWARE', [...packages.values(), ...adaptedEntries]) + section('FONTS', fontEntries) + section('MODELS', modelEntries) +
    section('WINDOWS APP\n\nThis part is only in the app for Windows.', windowsApp) +
    section('WINDOWS INSTALLER\n\nThese parts are only in the installer for Windows.', installerEntries(installer, root)) +
    'LICENCE TEXTS OF THE MODELS\n\n' +
    Object.entries(sharedTexts).map(([license, path]) => `${bar}\n${license}\n\n${read(join(root, path))}\n`).join('\n')
  )
}

/** Vite plugins that note the packages in the chunks of the page and its workers, and write the file with the page. */
export function notices(root = process.cwd()) {
  root = resolve(root)
  const folders = new Set(copied.map((name) => join(root, 'node_modules', name)))
  const note = (bundle) => {
    for (const chunk of Object.values(bundle))
      if (chunk.type === 'chunk')
        for (const id of chunk.moduleIds) {
          const folder = packageFolder(id, root)
          if (folder) folders.add(resolve(folder))
        }
  }
  return {
    worker: { name: 'mattcut-notices-worker', apply: 'build', generateBundle: (_options, bundle) => note(bundle) },
    page: {
      name: 'mattcut-notices',
      apply: 'build',
      generateBundle(_options, bundle) {
        note(bundle)
        this.emitFile({ type: 'asset', fileName: file, source: noticesText(folders, root) })
      },
    },
  }
}
