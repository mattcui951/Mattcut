import { test } from 'node:test'
import assert from 'node:assert/strict'
import { blank } from '../src/project'
import { solo, speechWindows, toCaptions } from '../src/speech'
test('silence is skipped and the pause between phrases is preserved', () => {
  const samples = new Float32Array(16_000 * 6)
  assert.equal(speechWindows(samples).length, 0)
  samples.fill(0.1, 4_000, 32_000)
  samples.fill(0.2, 48_000, 80_000)
  const windows = speechWindows(samples)
  assert.equal(windows.length, 2)
  const cues = toCaptions(
    windows.map((window, i) => ({ window, chunks: [{ text: 'Line ' + i, timestamp: [0, null] }] })),
    6,
  )
  assert.deepEqual(
    cues.map((c) => c.kind),
    ['caption', 'caption'],
  )
  assert.ok(cues[0].end < 2.2 && cues[1].start > 2.9)
  assert.ok(cues[1].end < 5.2)
})
test('continuous audio is windowed without gaps and text cues never overlap', () => {
  const samples = new Float32Array(16_000 * 65).fill(0.7)
  const windows = speechWindows(samples)
  assert.equal(windows.length, 3)
  for (let i = 1; i < windows.length; i++) assert.equal(windows[i].start, windows[i - 1].end)
  assert.ok(windows.every((w) => w.to - w.from < 30 * 16_000))
  const cues = toCaptions(
    windows.map((window) => ({ window, chunks: [{ text: 'A dog. A cat.', timestamp: [0, null] }] })),
    65,
  )
  assert.equal(cues.length, 6)
  assert.ok(cues.every((c, i) => c.end > c.start && (i === 0 || c.start >= cues[i - 1].end)))
})
test('source isolation uses matching camera and audio, retaining speed and offsets', () => {
  const a = {
    id: 'a',
    clipId: '1',
    start: 2,
    end: 3,
    speed: 1.5,
    offset: 1,
    locked: false,
    mix: { mute: true },
  }
  const p = {
    ...blank(),
    segments: [a, { ...a, id: 'b', clipId: '2' }],
    audio: [
      {
        id: 'mic',
        file: new File(['x'], 'mic.wav'),
        start: 3,
        end: 4,
        name: 'Mic',
        offset: 0,
        mix: { mute: true },
      },
    ],
  }
  const only = solo(p, 'clip:1')
  assert.equal(only.segments.length, 1)
  assert.equal(only.segments[0].offset, 1)
  assert.equal(only.segments[0].speed, 1.5)
  assert.equal(only.segments[0].mix, undefined)
  assert.equal(only.audio?.length, 0)
  assert.equal(solo(p, 'audio:mic').segments.length, 0)
  assert.equal(solo(p, 'audio:mic').audio?.[0].start, 3)
  assert.equal(solo(p, 'mix'), p)
  assert.equal(p.segments[0].mix.mute, true)
})
