import { createHash } from 'node:crypto'
import { copyFile, mkdir, readFile, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const destination = fileURLToPath(new URL('../public/speakers/', import.meta.url))
const require = createRequire(import.meta.url)
const ort = dirname(require.resolve('onnxruntime-web'))
await mkdir(destination, { recursive: true })

const runtime = ['ort.wasm.min.mjs', 'ort-wasm-simd-threaded.mjs', 'ort-wasm-simd-threaded.wasm']
const models = [
  {
    source:
      'Aivo/speaker-diarization-models/resolve/784e3a3f975482734862a7fc6942c7fbbff63321/campplus_zh_en.onnx',
    sha256: 'aa3cfc16963a10586a9393f5035d6d6b57e98d358b347f80c2a30bf4f00ceba2',
    parts: ['campplus-v1.onnx.0', 'campplus-v1.onnx.1'],
  },
  {
    source: 'onnx-community/silero-vad/resolve/e71cae966052b992a7eca6b17738916ce0eca4ec/onnx/model.onnx',
    sha256: 'a4a068cd6cf1ea8355b84327595838ca748ec29a25bc91fc82e6c299ccdc5808',
    parts: ['silero-v5.onnx'],
  },
]

const hash = (data) => createHash('sha256').update(data).digest('hex')
const readExisting = (path) =>
  readFile(path).catch((error) => {
    if (error.code !== 'ENOENT') throw error
    return Buffer.alloc(0)
  })

await Promise.all(
  runtime.map(async (name) => {
    const from = join(ort, name)
    const to = join(destination, name)
    const [source, existing] = await Promise.all([readFile(from), readExisting(to)])
    if (!source.equals(existing)) await copyFile(from, to)
  }),
)

const splitAt = 16 * 1024 * 1024
await Promise.all(
  models.map(async ({ source, sha256, parts }) => {
    const files = parts.map((name) => join(destination, name))
    const installed = await Promise.all(files.map(readExisting))
    if ((files.length === 1 || installed[0].length === splitAt) && hash(Buffer.concat(installed)) === sha256)
      return
    const response = await fetch('https://huggingface.co/' + source, { signal: AbortSignal.timeout(120_000) })
    if (!response.ok) throw Error(`Speaker model download failed for ${parts[0]} (${response.status})`)
    const bytes = Buffer.from(await response.arrayBuffer())
    if (hash(bytes) !== sha256) throw Error(`Incorrect speaker model checksum for ${parts[0]}`)
    await Promise.all(files.map((file, i) => writeFile(file, bytes.subarray(i * splitAt, (i + 1) * splitAt))))
  }),
)
