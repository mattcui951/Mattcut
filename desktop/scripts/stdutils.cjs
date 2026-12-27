// electron-builder brings StdUtils 1.14, which can end the installer and the uninstaller with heap corruption.
// This file and customHeader in installer.nsh can go once electron-builder has its own repair:
// https://github.com/electron-userland/electron-builder/issues/10721
const { execFileSync } = require('node:child_process')
const { createHash } = require('node:crypto')
const fs = require('node:fs')
const path = require('node:path')
const { inflateRawSync } = require('node:zlib')

const address = 'https://github.com/lordmulder/stdutils/releases/download/1.16/StdUtils.2026-12-14.zip'
const zipHash = 'a04fe70cacab5b96b3d15a30b0c885565d961a04aae488fcbc8230b9ae553b64'
const pluginHash = '2ae0ef1b72921e47a73cad21e96c701bca180cf2e30a352b0b5aeca4ef174156'
const hash = (data) => createHash('sha256').update(data).digest('hex')

/** Puts StdUtils.dll 1.16 into `folder`/stdutils, from the zip of its maker, which is kept in `folder`. */
async function preparePlugin(folder, get = fetch) {
  const kept = path.join(folder, path.basename(address))
  const missing = !fs.existsSync(kept)
  const differs = (name, data) => Error(`${name} is not the expected file from ${address}. Its SHA-256 is ${hash(data)}.`)
  let zip
  if (missing)
    try {
      const response = await get(address, { signal: AbortSignal.timeout(120_000) })
      if (!response.ok) throw Error(`status ${response.status}`)
      zip = Buffer.from(await response.arrayBuffer())
    } catch (error) {
      throw Error(`${kept} is missing and could not be fetched from ${address} (${error.message}).`)
    }
  else zip = fs.readFileSync(kept)
  if (hash(zip) !== zipHash) throw differs(missing ? `The download for ${kept}` : kept, zip)
  if (missing) fs.writeFileSync(kept, zip)
  const plugin = execFileSync(path.join(process.env.SystemRoot, 'System32/tar.exe'), ['-xOf', kept, 'Plugins/Unicode/StdUtils.dll'])
  if (hash(plugin) !== pluginHash) throw differs(`StdUtils.dll in ${kept}`, plugin)
  fs.mkdirSync(path.join(folder, 'stdutils'), { recursive: true })
  fs.writeFileSync(path.join(folder, 'stdutils/StdUtils.dll'), plugin)
}

const signature = Buffer.from('\xef\xbe\xad\xdeNullsoftInst', 'latin1')
const pluginName = Buffer.from('NSIS StdUtils plug-in', 'utf16le')

/** The SHA-256 of each StdUtils.dll in a file made by NSIS, and in the uninstaller inside it. */
function pluginsIn(file) {
  const found = file.indexOf(signature)
  if (found < 0) return []
  const hashes = []
  // Behind the signature: the length of the header, the length of everything from 4 bytes before it with a checksum
  // of 4 bytes, and then the header and the files. Each has its length in front, with the top bit set if compressed.
  const end = found + file.readUInt32LE(found + 20) - 8
  for (let at = found + 24, size; at < end; at += 4 + size) {
    const length = file.readUInt32LE(at)
    size = length & 0x7fffffff
    if (length === size) continue // The packed app, which NSIS does not compress again.
    const data = inflateRawSync(file.subarray(at + 4, at + 4 + size))
    if (data.includes(pluginName)) hashes.push(hash(data))
    else hashes.push(...pluginsIn(data))
  }
  return hashes
}

/** electron-builder calls this with the finished files. makensis does not say which of two plug-ins it took. */
function afterAllArtifactBuild({ artifactPaths }) {
  for (const file of artifactPaths.filter((one) => one.endsWith('.exe'))) {
    const hashes = pluginsIn(fs.readFileSync(file))
    console.log(`StdUtils.dll in ${file} and its uninstaller: ${hashes.join(', ') || 'none'}`)
    if (hashes.length !== 2 || hashes.some((one) => one !== pluginHash))
      throw Error(`${file} must not be used: it and its uninstaller do not both hold StdUtils 1.16 (${pluginHash}).`)
  }
}

module.exports = { afterAllArtifactBuild, pluginsIn, preparePlugin }
