import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import type { AudioItem } from '../src/audio'
import type { Segment } from '../src/model'
import { overlapSources, recognizeOverlap } from '../src/overlap'
import { blank, emptyAnalysis, type Media } from '../src/project'
import { NoSpeechError } from '../src/speech'
import type { TextCue } from '../src/titles'

const file = (name: string) => new File([], name)
const track = (id: string, source = file(id + '.wav')): AudioItem =>
  ({ id, file: source, name: id, start: 0, end: 5, offset: 0 })
const video = (id: string, source = file(id + '.mp4')): Media =>
  ({ id, file: source, kind: 'video', name: id, duration: 10, url: '', thumb: '', width: 1, height: 1 })
const cut = (id: string, clipId: string): Segment =>
  ({ id, clipId, start: 1, end: 4, offset: 0.5, locked: false, speed: 1.25 })
const cue = (id: string, start = 1, end = 3): TextCue =>
  ({ id, text: id, start, end, kind: 'caption' })
const ignore = () => {}

test('discover audible recordings across imported audio, video and overlays without duplicating shared files', () => {
  const camera = video('camera')
  const overlay = video('overlay')
  const mic = track('mic')
  const project = {
    ...blank(), duration: 8,
    clips: [camera, overlay, video('unused'), { ...video('offline'), offline: true }],
    audio: [
      mic, { ...track('continued', mic.file), start: 6, end: 7 },
      { ...track('muted'), mix: { mute: true } }, { ...track('zero'), mix: { volume: 0 } },
      { ...track('outside'), start: 8, end: 10 }, track('detached', camera.file),
    ],
    segments: [cut('primary', 'camera'), cut('offline', 'offline')],
    overlays: [cut('overlay', 'overlay')],
  }
  assert.deepEqual(overlapSources(project).map(({ id }) => id), ['audio:mic', 'audio:detached', 'clip:overlay'])
})

test('isolated source callbacks retain timeline edits and keep exactly coincident cue ranges intact', async () => {
  const camera = video('camera')
  const stage = cut('live', camera.id)
  const mic = track('mic')
  const continuation = { ...track('continued', mic.file), start: 5, end: 7 }
  const project = {
    ...blank(), duration: 10, clips: [camera],
    audio: [
      { ...mic, mix: { volume: 0.25 } }, continuation,
      { ...track('muted'), mix: { mute: true } }, track('unselected'),
    ],
    segments: [stage, { ...cut('muted-camera', camera.id), mix: { mute: true } }],
  }
  const results = await recognizeOverlap(project, { mode: 'tracks', sources: ['clip:camera', 'audio:mic'] },
    new AbortController().signal, ignore, async (isolated, route) => {
      assert.equal(route, 'mix')
      assert.equal(isolated.duration, project.duration)
      assert.equal(isolated.song, null)
      if (isolated.audio?.length) {
        assert.deepEqual(isolated.audio, [{ ...mic, mix: undefined }, { ...continuation, mix: undefined }])
        assert.deepEqual(isolated.segments, [])
        return [cue('mic'), cue('continued', 5, 7)]
      }
      assert.deepEqual(isolated.segments, [{ ...stage, mix: undefined }])
      assert.deepEqual(isolated.audio, [])
      return [{ ...cue('camera'), speaker: 'old label', hideSpeaker: true }]
    })
  assert.deepEqual(results.map(({ id, speaker, start, end, hideSpeaker }) => ({ id, speaker, start, end, hideSpeaker })), [
    { id: 'mic', speaker: 'Speaker 1', start: 1, end: 3, hideSpeaker: false },
    { id: 'camera', speaker: 'Speaker 2', start: 1, end: 3, hideSpeaker: false },
    { id: 'continued', speaker: 'Speaker 1', start: 5, end: 7, hideSpeaker: false },
  ])
})

test('track mode requires independent recordings and preserves source numbering if one is silent', async () => {
  const signal = new AbortController().signal
  const mic = track('mic')
  const project = { ...blank(), duration: 10, audio: [mic, track('same', mic.file)] }
  await assert.rejects(recognizeOverlap(project, { mode: 'tracks' }, signal, ignore, async () => {
    assert.fail('No transcription should occur with only one recording.')
  }), /at least two audible, separate recordings/)

  project.audio.push(track('other'))
  const result = await recognizeOverlap(project, { mode: 'tracks' }, signal, ignore, async (isolated) => {
    if (isolated.audio?.[0].id === 'mic') throw new NoSpeechError('Silence')
    return [cue('other')]
  })
  assert.equal(result[0].speaker, 'Speaker 2')

  const failure = Error('Model unavailable')
  await assert.rejects(recognizeOverlap(project, { mode: 'tracks' }, signal, ignore, async () => {
    throw failure
  }), failure)
})

test('canceling the first source stops the job before another source begins', async () => {
  const project = { ...blank(), duration: 5, audio: [track('first'), track('second')] }
  const job = new AbortController()
  const reason = Error('Canceled by user')
  let started = 0
  await assert.rejects(recognizeOverlap(project, { mode: 'tracks' }, job.signal, ignore, async () => {
    started++
    job.abort(reason)
    return [cue('partial')]
  }), reason)
  assert.equal(started, 1)
})

class TestBuffer {
  readonly channels: Float32Array[]
  readonly numberOfChannels: number
  readonly length: number
  readonly sampleRate: number

  constructor({ numberOfChannels, length, sampleRate }: AudioBufferOptions) {
    this.numberOfChannels = numberOfChannels ?? 1
    this.length = length
    this.sampleRate = sampleRate
    this.channels = Array.from({ length: this.numberOfChannels }, () => new Float32Array(length))
  }

  get duration() { return this.length / this.sampleRate }
  getChannelData(channel: number) { return this.channels[channel] }
  copyToChannel(samples: Float32Array, channel: number) { this.channels[channel].set(samples) }
}

function mockOfflineAudio(t: TestContext, rendered: TestBuffer) {
  const originals = ['AudioBuffer', 'OfflineAudioContext'].map((key) =>
    [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const,
  )
  class TestContext {
    destination = {}
    createBufferSource() { return { playbackRate: { value: 1 }, connect: (gain: unknown) => gain, start: ignore, stop: ignore } }
    createGain() { return { connect: ignore, gain: { setValueAtTime: ignore, linearRampToValueAtTime: ignore } } }
    async startRendering() { return rendered }
  }
  Object.defineProperty(globalThis, 'AudioBuffer', { configurable: true, value: TestBuffer })
  Object.defineProperty(globalThis, 'OfflineAudioContext', { configurable: true, value: TestContext })
  t.after(() => {
    for (const [key, descriptor] of originals) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor)
      else Reflect.deleteProperty(globalThis, key)
    }
  })
}

test('stereo routing supplies one isolated mono buffer per channel and rejects dual mono and single-channel sources', async (t) => {
  const stereo = new TestBuffer({ numberOfChannels: 2, length: 32_000, sampleRate: 16_000 })
  stereo.channels[0].fill(0.5, 2_000, 10_000)
  stereo.channels[1].fill(-0.25, 3_000, 11_000)
  mockOfflineAudio(t, stereo)
  const project = {
    ...blank(), duration: 2, audio: [track('unrelated')],
    song: { name: 'Stereo interview', buffer: stereo as unknown as AudioBuffer, analysis: emptyAnalysis },
  }
  const signal = new AbortController().signal
  const input = { mode: 'stereo', source: 'song' } as const
  const channels: Float32Array[] = []
  const cues = await recognizeOverlap(project, input, signal, ignore, async (isolated, route) => {
    assert.equal(route, 'song')
    assert.deepEqual(isolated.audio, [])
    const buffer = isolated.song!.buffer
    assert.equal(buffer.numberOfChannels, 1)
    assert.equal(buffer.sampleRate, 16_000)
    channels.push(buffer.getChannelData(0))
    return [cue(isolated.song!.name, 0.15, 0.6)]
  })
  assert.deepEqual(channels, stereo.channels)
  assert.deepEqual(cues.map(({ speaker, start, end }) => [speaker, start, end]), [
    ['Speaker 1', 0.15, 0.6], ['Speaker 2', 0.15, 0.6],
  ])

  const fail = async () => assert.fail('No transcription should occur with shared channel audio.')
  stereo.channels[1].set(stereo.channels[0].map((sample) => -0.5 * sample))
  await assert.rejects(recognizeOverlap(project, input, signal, ignore, fail), /channels carry the same audio/)
  stereo.channels[1].fill(0)
  await assert.rejects(recognizeOverlap(project, input, signal, ignore, fail), /channel is silent/)
  const mono = new TestBuffer({ numberOfChannels: 1, length: 32_000, sampleRate: 16_000 })
  project.song.buffer = mono as unknown as AudioBuffer
  await assert.rejects(recognizeOverlap(project, input, signal, ignore, fail), /Choose a stereo recording/)
})
