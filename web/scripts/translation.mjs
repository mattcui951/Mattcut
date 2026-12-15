import { createHash, randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { modelParts, models } from '../public/translation/models.js'

const root = new URL('../public/translation/', import.meta.url)

async function hasAsset(directory, file, size, checksum) {
  const hash = createHash('sha256')
  for (const [part, length] of modelParts(file, size)) {
    try {
      const bytes = await readFile(new URL(part, directory))
      if (bytes.length !== length) return false
      hash.update(bytes)
    } catch (error) {
      if (error.code === 'ENOENT') return false
      throw error
    }
  }
  return hash.digest('hex') === checksum
}

async function writePart(directory, part, bytes) {
  const target = new URL(part, directory)
  const temp = new URL('.' + randomUUID() + '.tmp', target)
  try {
    await writeFile(temp, bytes)
    await rename(temp, target)
  } finally {
    await rm(temp, { force: true })
  }
}

for (const [name, { repo, revision, files }] of Object.entries(models)) {
  const directory = new URL(name + '/', root)
  await mkdir(new URL('onnx/', directory), { recursive: true })
  for (const [file, [size, checksum]] of Object.entries(files)) {
    if (await hasAsset(directory, file, size, checksum)) continue
    const url = `https://huggingface.co/${repo}/resolve/${revision}/${file}`
    const response = await fetch(url, { signal: AbortSignal.timeout(120_000) })
    if (!response.ok) throw Error(`Could not download ${name}/${file} (HTTP ${response.status})`)
    const bytes = Buffer.from(await response.arrayBuffer())
    if (bytes.length !== size || createHash('sha256').update(bytes).digest('hex') !== checksum)
      throw Error(`Unexpected checksum for ${name}/${file}`)
    let offset = 0
    for (const [part, length] of modelParts(file, size)) {
      await writePart(directory, part, bytes.subarray(offset, offset + length))
      offset += length
    }
  }
}
