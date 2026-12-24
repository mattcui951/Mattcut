import { decodeAudioFile, decodeCameraAudio } from './audio'
import type { Media } from './project'
import { isShot } from './selection'
import type { Sounding } from './sync'
import { monoRate } from './sync-match'
import type { Match, SyncRequest } from './sync-worker'
import { work } from './work'

const start = () => new Worker(new URL('./sync-worker.ts', import.meta.url), { type: 'module' })

/** Playback reads the sound of a camera in its own way. It has the length of the video then. */
type Source = { file?: File; camera?: number }

/** Decodes on the main thread, as playback does, what the worker cannot read. */
async function readHere({ file, camera }: { file: File; camera?: number }) {
  const buffer = camera ? await decodeCameraAudio(file, camera) : await decodeAudioFile(file)
  if (!buffer) return new Float32Array(0)
  const context = new OfflineAudioContext(1, Math.ceil(buffer.duration * monoRate), monoRate)
  const source = context.createBufferSource()
  source.buffer = buffer
  source.connect(context.destination)
  source.start()
  return (await context.startRendering()).getChannelData(0)
}

/** A phase peak has to stand this much above the others to count as a match. */
const clear = 1.5

/** Compares the sound of some items with the first one and gives back where their files begin in its file. One without a match is left out. */
export async function compareSounds(items: Sounding[], clips: Media[], report: (progress: number) => void, signal: AbortSignal) {
  const sources = items.map((item): Source => {
    if (!isShot(item)) return { file: item.file, camera: item.loopDuration }
    const clip = clips.find(({ id }) => id === item.clipId)!
    return { file: clip.file, camera: clip.duration }
  })
  // Two items of one file are read once.
  const firsts = sources.map(({ file, camera }) => sources.findIndex((other) => other.file === file && !other.camera === !camera))
  const files = [...new Set(firsts)]
  const sounds: Float32Array<ArrayBuffer>[] = []
  const share = (part: number) => report((sounds.length + part) / (files.length + 1))
  for (const index of files) {
    const { file, camera } = sources[index]
    const sound = file
      ? await work<Float32Array<ArrayBuffer>>(start(), { file } satisfies SyncRequest, share, signal).catch((error) => {
          if (signal.aborted) throw error
          return readHere({ file, camera }).catch(() => new Float32Array(0))
        })
      : new Float32Array(0)
    signal.throwIfAborted()
    sounds.push(sound)
  }
  const matches = await work<Match[]>(start(), { sounds } satisfies SyncRequest, share, signal, sounds.map(({ buffer }) => buffer))
  const lags = new Map<string, number>()
  items.slice(1).forEach(({ id }, i) => {
    // An item of the same file as the reference fits where they are the same.
    const place = files.indexOf(firsts[i + 1]), match = place ? matches[place - 1] : { lag: 0, ratio: clear }
    if (match.ratio >= clear) lags.set(id, match.lag)
  })
  return lags
}
