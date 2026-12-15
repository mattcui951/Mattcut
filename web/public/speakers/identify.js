import * as ort from './ort.wasm.min.mjs'
import {
  clusterVoices,
  cueIntervals,
  filterbank,
  sampleRate,
  scanIntervals,
  speechSpans,
  unitVector,
  vadFrame,
  voiceWindows,
} from './diarization.js'

// Keep model and runtime assets on the app's origin. Session creation accepts
// model bytes, so ONNX Runtime never needs a model URL or access to project data.
const assetUrl = (name) => new URL(name, import.meta.url)
ort.env.wasm.numThreads = 1
ort.env.wasm.proxy = false
ort.env.wasm.wasmPaths = {
  mjs: assetUrl('ort-wasm-simd-threaded.mjs'),
  wasm: assetUrl('ort-wasm-simd-threaded.wasm'),
}

async function asset(name, size) {
  const response = await fetch(assetUrl(name), {
    credentials: 'same-origin',
    redirect: 'error',
    referrerPolicy: 'no-referrer',
  })
  if (!response.ok) throw Error('Speaker assets are unavailable. Reconnect to load them and try again.')
  const bytes = new Uint8Array(await response.arrayBuffer())
  if (bytes.byteLength !== size)
    throw Error('A speaker model download is incomplete. Reconnect and try again.')
  return bytes
}

const sessionFrom = (bytes) => ort.InferenceSession.create(bytes, { executionProviders: ['wasm'] })

async function detectVoice(samples, scans, status, load) {
  const session = await sessionFrom(await load('silero-v5.onnx', 2243022))
  const contextSize = 64
  const input = new Float32Array(contextSize + vadFrame)
  const audio = new ort.Tensor('float32', input, [1, input.length])
  const rate = new ort.Tensor('int64', BigInt64Array.of(BigInt(sampleRate)), [])
  const total = scans.reduce((sum, { from, to }) => sum + Math.ceil((to - from) / vadFrame), 0)
  const reportEvery = Math.max(1, Math.floor(total / 100))
  const spans = []
  let processed = 0
  try {
    for (const { from, to } of scans) {
      let state = new ort.Tensor('float32', new Float32Array(256), [2, 1, 128])
      input.fill(0)
      const probabilities = new Float32Array(Math.ceil((to - from) / vadFrame))
      for (let frame = 0; frame < probabilities.length; frame++) {
        const offset = from + frame * vadFrame
        input.copyWithin(0, vadFrame)
        for (let i = 0; i < vadFrame; i++) {
          const value = offset + i < to ? samples[offset + i] : 0
          input[contextSize + i] = Number.isFinite(value) ? value : 0
        }
        const output = await session.run({ input: audio, state, sr: rate })
        state.dispose()
        state = output.stateN
        probabilities[frame] = output.output.data[0]
        output.output.dispose()
        processed++
        if (processed % reportEvery === 0) status('Detecting speech', 0.08 + (0.26 * processed) / total)
      }
      state.dispose()
      spans.push(...speechSpans(probabilities, from, to))
    }
    return spans
  } finally {
    audio.dispose()
    rate.dispose()
    await session.release()
  }
}

async function readEmbeddings(samples, candidates, status, load) {
  const parts = await Promise.all([
    load('campplus-v1.onnx.0', 16777216),
    load('campplus-v1.onnx.1', 11503948),
  ])
  const bytes = new Uint8Array(28281164)
  bytes.set(parts[0])
  bytes.set(parts[1], 16777216)
  const session = await sessionFrom(bytes)
  const embeddings = []
  try {
    for (const [i, { cue, windows }] of candidates.entries()) {
      status('Comparing voices', 0.45 + (0.49 * i) / candidates.length)
      const sum = new Float64Array(192)
      let weight = 0
      for (const win of windows) {
        const { values, frames } = filterbank(samples.subarray(win.from, win.to))
        const tensor = new ort.Tensor('float32', values, [1, frames, 80])
        try {
          const { embedding } = await session.run({ x: tensor })
          const vector = unitVector(embedding.data)
          embedding.dispose()
          if (!vector) continue
          for (let j = 0; j < sum.length; j++) sum[j] += vector[j] * win.weight
          weight = Math.max(weight, win.weight)
        } finally {
          tensor.dispose()
        }
      }
      const vector = unitVector(sum)
      if (vector) embeddings.push({ index: cue.index, vector, weight })
    }
    return embeddings
  } finally {
    await session.release()
  }
}

export async function analyze(samples, cues, count, status, load = asset) {
  const intervals = cueIntervals(cues, samples.length)
  let labels = cues.map(() => 0)
  if (intervals.length) {
    status('Loading voice detector', 0)
    const active = await detectVoice(samples, scanIntervals(intervals, samples.length), status, load)
    const candidates = intervals.flatMap((cue) => {
      const windows = voiceWindows(cue, active)
      return windows.length ? [{ cue, windows }] : []
    })
    if (count === 1 || candidates.length < 2) {
      for (const { cue } of candidates) labels[cue.index] = 1
    } else {
      status('Loading speaker model', 0.35)
      const embeddings = await readEmbeddings(samples, candidates, status, load)
      status('Grouping matching voices', 0.95)
      labels = clusterVoices(embeddings, count, cues.length)
    }
  }
  status('Speaker identification complete', 1)
  return labels
}

// A dedicated worker is terminated by the caller on cancellation. Its one
// thread and disabled proxy also prevent runtime-spawned workers.
if (typeof self !== 'undefined' && typeof document === 'undefined') {
  self.onmessage = async ({ data: { samples, cues, count } }) => {
    const status = (label, fraction) => self.postMessage({ type: 'progress', label, fraction })
    try {
      const labels = await analyze(samples, cues, count, status)
      self.postMessage({ type: 'done', labels })
    } catch (error) {
      const message = error instanceof Error ? error.message : ''
      self.postMessage({ type: 'error', message })
    }
  }
}
