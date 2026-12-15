// Dedicated local worker. Only immutable model and runtime files are fetched.
// Never send project names, transcripts, or samples in requests.
import { pipeline, env } from './runtime/transformers.min.js'
const assetRoot = new URL('./', import.meta.url)
env.allowRemoteModels = false
env.allowLocalModels = true
env.localModelPath = assetRoot.href
env.useBrowserCache = false
env.backends.onnx.wasm.wasmPaths = new URL('runtime/', assetRoot).href
env.backends.onnx.wasm.numThreads = 1
env.backends.onnx.wasm.proxy = false
const get = self.fetch.bind(self)
const models = {
  tiny: { folder: 'tiny-v1', decoderParts: 2, decoderBytes: 30727765, bytes: 43622127 },
  base: { folder: 'base-v1', decoderParts: 4, decoderBytes: 53707539, bytes: 79677901 },
}
const runtimeBytes = 21640503
let model
let total = 0
const loaded = new Set()
const status = (label, fraction) => self.postMessage({ type: 'progress', label, fraction })
const runtimeAsset = /^runtime\/ort-wasm-simd-threaded\.jsep\.(?:wasm|mjs)$/
const modelAsset = /^(?:(?:config|tokenizer|tokenizer_config|generation_config|preprocessor_config)\.json|onnx\/encoder_model_quantized\.onnx)$/
const decoder = 'onnx/decoder_model_merged_quantized.onnx'
async function asset(name) {
  const url = new URL(name, assetRoot)
  const res = await get(url, { credentials: 'same-origin', referrerPolicy: 'no-referrer', redirect: 'error' })
  if (!res.ok) throw Error('Could not open speech files. Reconnect and retry.')
  const bytes = await res.arrayBuffer()
  if (!loaded.has(name)) {
    loaded.add(name)
    total += bytes.byteLength
    status('Loading speech model', Math.min(0.39, (0.39 * total) / (model.bytes + runtimeBytes)))
  }
  return { bytes, contentType: res.headers.get('content-type') || 'application/octet-stream' }
}
self.fetch = async function (input, init) {
  const url = new URL(input instanceof Request ? input.url : input, assetRoot)
  if (!url.href.startsWith(assetRoot.href) || (init?.method ?? input?.method ?? 'GET') !== 'GET')
    throw Error('Unexpected speech asset request')
  const name = url.href.slice(assetRoot.href.length)
  if (name === `${model.folder}/${decoder}`) {
    const parts = await Promise.all(
      Array.from({ length: model.decoderParts }, async (_, i) => (await asset(`${name}.${i}`)).bytes),
    )
    const blob = new Blob(parts)
    if (blob.size !== model.decoderBytes) throw Error('Incomplete model download. Reconnect and retry.')
    return new Response(blob, { headers: { 'content-length': String(blob.size) } })
  }
  const folder = `${model.folder}/`
  if (!runtimeAsset.test(name) && !(name.startsWith(folder) && modelAsset.test(name.slice(folder.length)))) {
    return new Response(null, { status: 404 })
  }
  const { bytes, contentType } = await asset(name)
  return new Response(bytes, {
    headers: { 'content-type': contentType, 'content-length': String(bytes.byteLength) },
  })
}

self.onmessage = async ({ data }) => {
  try {
    const { samples, windows, language, model: quality = 'tiny' } = data
    if (quality !== 'tiny' && quality !== 'base') throw Error('Unknown speech model')
    model = models[quality]
    status('Starting speech recognition', 0)
    const recognizer = await pipeline('automatic-speech-recognition', model.folder, {
      dtype: 'q8',
      device: 'wasm',
      local_files_only: true,
    })
    const results = []
    for (const [i, window] of windows.entries()) {
      status('Transcribing ' + (i + 1) + ' of ' + windows.length, 0.4 + (0.59 * i) / windows.length)
      const input = samples.subarray(window.from, window.to)
      const text = await recognizer(input, {
        return_timestamps: true,
        task: 'transcribe',
        ...(language ? { language } : {}),
        max_new_tokens: Math.min(410, Math.ceil((input.length / 16000) * 11) + 28),
        num_beams: 1,
      })
      results.push({
        window,
        chunks: text.chunks?.length ? text.chunks : [{ text: text.text, timestamp: [0, null] }],
      })
    }
    self.postMessage({ type: 'done', results })
  } catch (e) {
    console.error('Local speech recognition failed', e.message)
    self.postMessage({ type: 'error', message: e.message })
  }
}
