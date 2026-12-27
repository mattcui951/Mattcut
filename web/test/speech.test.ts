import { test } from 'node:test'
import assert from 'node:assert/strict'
import { blank } from '../src/project'
import { mono, NoSpeechError, solo, speechWindows, toCaptions } from '../src/speech'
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
test('a lone caption covers a nearby audible tail without stretching distant or multi-chunk captions', () => {
  const window = { from: 0, to: 35_200, start: 0, end: 32_000 }
  const single = { text: 'Please bring your ticket.', timestamp: [0, 1.65] as [number, number] }
  const early = { ...single, timestamp: [0, 1] as [number, number] }
  const later = { text: 'Thank you.', timestamp: [1.7, 1.9] as [number, number] }
  assert.equal(toCaptions([{ window, chunks: [single] }], 2.2)[0].end, 2)
  assert.equal(toCaptions([{ window, chunks: [single] }], 1.9)[0].end, 1.9)
  assert.equal(toCaptions([{ window, chunks: [early] }], 2.2)[0].end, 1)
  assert.equal(toCaptions([{ window, chunks: [single, later] }], 2.2)[0].end, 1.65)
  const adjacent = { from: 28_800, to: 48_000, start: window.end, end: 48_000 }
  assert.equal(toCaptions([{ window, chunks: [single] }, { window: adjacent, chunks: [] }], 3)[0].end, 1.65)
})
test('a caption never ends inside a number, a time or a decimal number', () => {
  const window = { from: 0, to: 160_000, start: 0, end: 160_000 }
  const lines = (text: string) => toCaptions([{ window, chunks: [{ text, timestamp: [0, 10] }] }], 10).map((cue) => cue.text)
  assert.deepEqual(lines('At 9.30 the sun comes out. It is 3.5 miles.'), ['At 9.30 the sun comes out.', 'It is 3.5 miles.'])
  assert.deepEqual(lines('At 9 a.m. he left.'), ['At 9 a.m.', 'he left.'])
  assert.deepEqual(lines('It was 2020. We left at 9. Then 30 came!'), ['It was 2020.', 'We left at 9.', 'Then 30 came!'])
  assert.deepEqual(lines('你好。3个人，3.5度。明天见！'), ['你好。', '3个人，3.5度。', '明天见！'])
  // The last space within the length of a line lies inside the number.
  assert.deepEqual(lines('The whole city counted its people again and found as many as 10 000 of them.'),
    ['The whole city counted its people again and found as many as', '10 000 of them.'])
  assert.deepEqual(lines('They all agreed to meet at the station by the river at exactly 9 a.m. on Monday.'),
    ['They all agreed to meet at the station by the river at exactly', '9 a.m.', 'on Monday.'])
  const chinese = '山'.repeat(54) + '12345' + '水'.repeat(20)
  assert.deepEqual(lines(chinese), ['山'.repeat(54), '12345' + '水'.repeat(20)])
})
test('unavailable audio has a distinct error and cancellation keeps its reason', async () => {
  const signal = new AbortController().signal
  await assert.rejects(mono(blank(), 'mix', signal), NoSpeechError)
  const reason = new DOMException('Canceled', 'AbortError')
  await assert.rejects(mono(blank(), 'mix', AbortSignal.abort(reason)), (error) => error === reason)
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
