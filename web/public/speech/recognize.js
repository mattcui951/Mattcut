// Dedicated local worker. Only immutable model and runtime files are fetched.
// Never send project names, transcripts, or samples in requests.
import { pipeline, env } from './runtime/transformers.min.js'
const base = new URL('./', import.meta.url)
env.allowRemoteModels = false
env.allowLocalModels = true
env.localModelPath = base.href
env.useBrowserCache = false
env.backends.onnx.wasm.wasmPaths = new URL('runtime/', base).href
env.backends.onnx.wasm.numThreads = 1
env.backends.onnx.wasm.proxy = false
const get = self.fetch.bind(self)
let total = 0
const sizes = new Map()
const status = (label, fraction) => self.postMessage({ type: 'progress', label, fraction })
const allowed =
  /^(?:runtime\/ort-wasm-simd-threaded\.jsep\.(?:wasm|mjs)|tiny-v1\/(?:(?:config|tokenizer|tokenizer_config|generation_config|preprocessor_config)\.json|onnx\/(?:encoder_model_quantized\.onnx|decoder_model_merged_quantized\.onnx\.[01])))$/
async function asset(name) {
  if (!allowed.test(name)) return new Response(null, { status: 404 })
  const url = new URL(name, base)
  const res = await get(url, { credentials: 'omit', referrerPolicy: 'no-referrer' })
  if (!res.ok) throw Error('Could not open speech files. Reconnect and retry.')
  const bytes = await res.arrayBuffer()
  if (!sizes.has(name)) {
    sizes.set(name, bytes.byteLength)
    total += bytes.byteLength
    status('Loading speech model', Math.min(0.39, (0.39 * total) / 65000000))
  }
  return new Response(bytes, {
    headers: {
      'content-type': res.headers.get('content-type') || 'application/octet-stream',
      'content-length': String(bytes.byteLength),
    },
  })
}
self.fetch = async function (input, init) {
  const url = new URL(input instanceof Request ? input.url : input, base)
  if (!url.href.startsWith(base.href) || (init?.method ?? input?.method ?? 'GET') !== 'GET')
    throw Error('Unexpected speech asset request')
  const name = url.href.slice(base.href.length)
  if (name === 'tiny-v1/onnx/decoder_model_merged_quantized.onnx') {
    const parts = await Promise.all([0, 1].map(async (i) => (await asset(name + '.' + i)).arrayBuffer()))
    const blob = new Blob(parts)
    if (blob.size !== 30727765) throw Error('Incomplete model download. Reconnect and retry.')
    return new Response(blob, { headers: { 'content-length': String(blob.size) } })
  }
  return asset(name)
}

let recognizer
self.onmessage = async ({ data }) => {
  try {
    const { samples, windows, language } = data
    status('Starting speech recognition', 0)
    recognizer ??= await pipeline('automatic-speech-recognition', 'tiny-v1', {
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
