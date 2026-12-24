import { ALL_FORMATS, AudioSampleSink, BlobSource, Input } from 'mediabunny'
import { matchSound, Resampler } from './sync-match'
import type { WorkerReply } from './work'

export type Match = { lag: number; ratio: number }
/** Reads the sound of a file at the low rate, or finds where other sounds begin in the first one. */
export type SyncRequest = { file: File; camera: boolean } | { sounds: Float32Array<ArrayBuffer>[] }
/** A gap or an overlap of the decoded pieces that is longer than this is real, and not the rounding of the container. */
const slip = 0.02

const reply = (message: WorkerReply<Float32Array<ArrayBuffer> | Match[]>, transfer: Transferable[] = []) => globalThis.postMessage(message, { transfer })
let told = 0
function progress(share: number) {
  if (performance.now() - told < 100) return
  told = performance.now()
  reply({ progress: share })
}

async function read(file: File, camera: boolean) {
  const input = new Input({ formats: ALL_FORMATS, source: new BlobSource(file) })
  const track = await input.getPrimaryAudioTrack()
  if (!track) return new Float32Array(0)
  if (!(await track.canDecode())) throw Error('unreadable')
  // The place of the sound in playback, see audio.ts: a camera's sound begins with the first packet of its file.
  const origin = camera ? Math.min(0, await input.getFirstTimestamp()) : 0
  const length = await track.computeDuration()
  let mono: Resampler | undefined
  for await (const sample of new AudioSampleSink(track).samples()) {
    const { sampleRate, numberOfFrames, numberOfChannels, timestamp } = sample
    mono ??= new Resampler(sampleRate)
    const sum = new Float32Array(numberOfFrames), plane = new Float32Array(numberOfFrames)
    for (let channel = 0; channel < numberOfChannels; channel++) {
      sample.copyTo(plane, { planeIndex: channel, format: 'f32-planar' })
      for (let i = 0; i < numberOfFrames; i++) sum[i] += plane[i] / numberOfChannels
    }
    sample.close()
    const gap = Math.round((timestamp - origin) * sampleRate) - mono.given
    const off = !mono.given || Math.abs(gap) > slip * sampleRate ? gap : 0
    if (off > 0) mono.add(new Float32Array(off))
    mono.add(off < 0 ? sum.subarray(Math.min(numberOfFrames, -off)) : sum)
    progress(timestamp / length)
  }
  return mono?.finish() ?? new Float32Array(0)
}

globalThis.addEventListener('message', async ({ data }: MessageEvent<SyncRequest>) => {
  try {
    if ('file' in data) {
      const sound = await read(data.file, data.camera)
      return reply({ done: sound }, [sound.buffer])
    }
    const [reference, ...others] = data.sounds
    reply({ done: others.map((other, i) => matchSound(reference, other, (share) => progress((i + share) / others.length))) })
  } catch (error) {
    reply({ error: (error as Error).message })
  }
})
