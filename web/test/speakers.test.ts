import assert from 'node:assert/strict'
import { test } from 'node:test'
import { identifySpeakers } from '../src/speakers'
import {
  clusterVoices,
  cueIntervals,
  filterbank,
  scanIntervals,
  speechSpans,
  unitVector,
  voiceWindows,
} from '../public/speakers/diarization.js'

test('CAM++ filterbank uses 80 mean-normalized bins with Kaldi framing', () => {
  const samples = Float32Array.from({ length: 1600 }, (_, i) => (((i * 71) % 97) - 48) / 128)
  const { frames, values } = filterbank(samples)
  const shifted = filterbank(samples.map((sample) => sample + 0.25)).values
  assert.equal(frames, 8)
  assert.equal(values.length, frames * 80)
  assert.ok(values.some((value) => Math.abs(value) > 0.25))
  for (let bin = 0; bin < 80; bin++) {
    let sum = 0
    for (let frame = 0; frame < frames; frame++) {
      const i = frame * 80 + bin
      assert.ok(Math.abs(values[i] - shifted[i]) < 1e-5)
      sum += values[i]
    }
    assert.ok(Math.abs(sum) < 1e-5)
  }
})

test('cue windows remain inside valid cue times and ignore weak or missing voice activity', () => {
  const cues = cueIntervals(
    [
      { start: 1, end: 1.5 },
      { start: -0.4, end: 0.5 },
      { start: NaN, end: 3 },
    ],
    20000,
  )
  assert.deepEqual(cues, [
    { from: 0, to: 8000, index: 1 },
    { from: 16000, to: 20000, index: 0 },
  ])
  assert.deepEqual(scanIntervals(cues, 20000), [
    { from: 0, to: 10048 },
    { from: 13952, to: 20000 },
  ])
  const spans = speechSpans([0.01, 0.95, 0.01, 0.05, 0.01, 0.01, 0.8, 0.9, 0.4, 0.8], 0, 5120)
  assert.deepEqual(spans, [{ from: 3072, to: 5120 }])
  assert.deepEqual(voiceWindows(cues[0], spans), [{ from: 2048, to: 6144, weight: 2048 }])
  assert.deepEqual(voiceWindows(cues[1], spans), [])
  assert.deepEqual(voiceWindows({ from: 3040, to: 3200 }, spans), [])
})

test('auto and explicit clustering reconnect returning speakers in chronological order', () => {
  const entry = (index: number, voice: number[], weight = 16000) => ({
    index,
    vector: unitVector(Float32Array.from(voice)),
    weight,
  })
  const entries = [entry(2, [1, 0]), entry(1, [0, 1]), entry(4, [0.94, 0.12]), entry(0, [0.1, 0.99], 3200)]
  assert.deepEqual(clusterVoices(entries, 0, 5), [2, 2, 1, 0, 1])
  assert.deepEqual(clusterVoices(entries, 2, 5), [2, 2, 1, 0, 1])
  assert.deepEqual(clusterVoices(entries, 1, 5), [1, 1, 1, 0, 1])
  assert.deepEqual(clusterVoices([entry(0, [1, 0]), entry(1, [0.98, 0.02])], 0, 2), [1, 1])
  assert.deepEqual(clusterVoices([entry(0, [1, 0]), entry(1, [1, 0])], 2, 2), [1, 2])
  assert.deepEqual(clusterVoices([], 0, 2), [0, 0])
})

test('identifySpeakers forwards results and terminates the worker on cancellation', async () => {
  const instances: TestWorker[] = []
  class TestWorker {
    onmessage?: (event: { data: unknown }) => void
    terminated = false
    constructor(path: string, options: WorkerOptions) {
      assert.equal(path, '/mattcut/speakers/identify.js')
      assert.equal(options.type, 'module')
      instances.push(this)
    }
    postMessage(data: { samples: Float32Array; count: number }) {
      assert.ok(data.samples instanceof Float32Array)
      if (data.count === 1)
        queueMicrotask(() => {
          this.onmessage?.({ data: { type: 'progress', label: 'Done', fraction: 1 } })
          this.onmessage?.({ data: { type: 'done', labels: [1] } })
        })
    }
    terminate() {
      this.terminated = true
    }
  }
  const worker = Object.getOwnPropertyDescriptor(globalThis, 'Worker')
  Object.defineProperty(globalThis, 'Worker', { configurable: true, value: TestWorker })
  try {
    const samples = Float32Array.of(0.2)
    const cues = [{ start: 0, end: 1 }]
    const controller = new AbortController()
    const progress: unknown[] = []
    assert.deepEqual(
      await identifySpeakers(samples, cues, 1, controller.signal, (value) => progress.push(value)),
      [1],
    )
    assert.deepEqual(progress, [{ label: 'Done', fraction: 1 }])
    assert.equal(samples.length, 1)
    assert.ok(instances[0].terminated)
    const pending = identifySpeakers(samples, cues, 0, controller.signal, () =>
      assert.fail('Unexpected progress'),
    )
    const reason = new DOMException('Canceled', 'AbortError')
    controller.abort(reason)
    await assert.rejects(pending, (error) => error === reason)
    assert.ok(instances[1].terminated)
    await assert.rejects(
      identifySpeakers(samples, cues, 0, controller.signal, () => {}),
      (error) => error === reason,
    )
    assert.equal(instances.length, 2)
  } finally {
    if (worker) Object.defineProperty(globalThis, 'Worker', worker)
    else Reflect.deleteProperty(globalThis, 'Worker')
  }
})
