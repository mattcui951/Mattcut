import { env, pipeline } from '../speech/runtime/transformers.min.js'
import { modelParts, models } from './models.js'

const base = new URL('./', import.meta.url)
const runtime = new URL('../speech/runtime/', base)
const request = self.fetch.bind(self)
const report = (label, fraction) => self.postMessage({ type: 'progress', label, fraction })

env.allowRemoteModels = false
env.allowLocalModels = true
env.localModelPath = base.href
env.useBrowserCache = false
env.backends.onnx.wasm.wasmPaths = runtime.href
env.backends.onnx.wasm.numThreads = 1
env.backends.onnx.wasm.proxy = false

const runtimeFiles = new Set([
  new URL('ort-wasm-simd-threaded.jsep.mjs', runtime).href,
  new URL('ort-wasm-simd-threaded.jsep.wasm', runtime).href,
])

function fetchAssets(model, files) {
  const directory = new URL(model + '/', base)
  const total = Object.values(files).reduce((sum, [size]) => sum + size, 0)
  const downloaded = new Set()
  let loaded = 0
  const fetchFile = (url) =>
    request(url, { credentials: 'same-origin', referrerPolicy: 'no-referrer', redirect: 'error' })
  self.fetch = async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : input, base)
    if ((init?.method ?? input?.method ?? 'GET') !== 'GET')
      throw Error('Unexpected translation asset request.')
    if (runtimeFiles.has(url.href)) return fetchFile(url)
    if (!url.href.startsWith(directory.href)) throw Error('Unexpected translation asset request.')
    const file = url.href.slice(directory.href.length)
    if (!Object.hasOwn(files, file)) return new Response(null, { status: 404 })
    const [size] = files[file]
    const parts = await Promise.all(
      modelParts(file, size).map(async ([part, length]) => {
        const response = await fetchFile(new URL(part, directory))
        if (!response.ok) throw Error('Missing translation model file.')
        const blob = await response.blob()
        if (blob.size !== length) throw Error('Incomplete translation model file.')
        if (!downloaded.has(part)) {
          downloaded.add(part)
          loaded += length
          report('Loading local translation model', (0.45 * loaded) / total)
        }
        return blob
      }),
    )
    return new Response(new Blob(parts), { headers: { 'content-length': String(size) } })
  }
}

// Keep long imported cues within Marian's 512-token context.
function* pieces(text, tokenizer) {
  if (!text) return
  if (tokenizer.encode(text).length <= 240) {
    yield text
    return
  }
  const characters = Array.from(text)
  const middle = Math.floor(characters.length / 2)
  let boundary = middle
  while (boundary > middle * 0.8 && !/\s/u.test(characters[boundary])) boundary--
  if (boundary <= middle * 0.8) boundary = middle
  yield* pieces(characters.slice(0, boundary).join('').trim(), tokenizer)
  yield* pieces(characters.slice(boundary).join('').trim(), tokenizer)
}

self.addEventListener(
  'message',
  async ({ data: { texts, model } }) => {
    let message = 'Could not load local translation. Reconnect to download the model, then try again.'
    try {
      if (!Object.hasOwn(models, model)) throw Error('Unsupported local translation model.')
      const { files, target } = models[model]
      report('Loading local translation model', 0)
      fetchAssets(model, files)
      const translate = await pipeline('translation', model, {
        dtype: 'q8',
        device: 'wasm',
        local_files_only: true,
      })
      message = 'Local translation could not finish. Try again with fewer captions.'
      const results = []
      for (const [index, text] of texts.entries()) {
        report(
          'Translating caption ' + (index + 1) + ' of ' + texts.length,
          0.5 + (0.49 * index) / texts.length,
        )
        if (!/\p{L}/u.test(text)) {
          results.push(text)
          continue
        }
        const translated = []
        for (const piece of pieces(text.trim(), translate.tokenizer)) {
          const [result] = await translate(piece, { max_new_tokens: 500, num_beams: 1 })
          const output = result.translation_text.trim()
          if (!output) throw Error('Empty translation.')
          translated.push(output)
        }
        results.push(translated.join(target === 'zh' ? '' : ' '))
      }
      self.postMessage({ type: 'done', results })
    } catch {
      self.postMessage({ type: 'error', message })
    }
  },
  { once: true },
)
