import { prepareSamples } from './beat-worker'
import type { BeatResponse } from './beat-worker'
import type { Analysis, Beat, Clip, CutOptions, Segment } from './model'

export { analyze } from './beat-worker'

const MIN_DURATION = 1e-7
const STRONG_BEAT = 0.65

export function analyzeInWorker(buffer: AudioBuffer): Promise<Analysis> {
  return new Promise((resolve, reject) => {
    const channels = Array.from({ length: buffer.numberOfChannels }, (_, index) =>
      buffer.getChannelData(index),
    )
    const request = prepareSamples(channels, buffer.sampleRate)
    const worker = new Worker(new URL('./beat-worker.ts', import.meta.url), { type: 'module' })

    worker.onmessage = ({ data }: MessageEvent<BeatResponse>) => {
      worker.terminate()
      if ('analysis' in data) resolve(data.analysis)
      else reject(new Error(data.error))
    }
    worker.onerror = (event) => {
      worker.terminate()
      reject(new Error(event.message || 'Audio analysis failed.'))
    }
    worker.onmessageerror = () => {
      worker.terminate()
      reject(new Error('Could not read the audio analysis result.'))
    }

    try {
      worker.postMessage(request, [request.samples.buffer])
    } catch (error) {
      worker.terminate()
      reject(error)
    }
  })
}

function seededRandom(seed: number): () => number {
  let state = seed >>> 0
  return () => {
    state = (state + 0x6d2b79f5) | 0
    let value = Math.imul(state ^ (state >>> 15), state | 1)
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61)
    return ((value ^ (value >>> 14)) >>> 0) / 4_294_967_296
  }
}

function selectionMarkers(beats: Beat[], duration: number, options: CutOptions): number[] {
  const ordered = beats
    .filter(({ time }) => Number.isFinite(time) && time >= 0 && time < duration)
    .sort((a, b) => a.time - b.time)
  const markers: number[] = []
  for (let i = 0; i < ordered.length; i += 1) {
    const beat = ordered[i]
    const selected = i % options.every === 0 && (!options.strongOnly || beat.strength >= STRONG_BEAT)
    if ((beat.manual || selected) && beat.time > (markers.at(-1) ?? -1)) markers.push(beat.time)
  }
  return markers
}

function keepLocks(previous: Segment[], clipIds: Set<string>, compounds: Set<string>, duration: number): Segment[] {
  const ordered = previous
    .filter(
      (segment) =>
        ((segment.locked && clipIds.has(segment.clipId)) || compounds.has(segment.clipId)) &&
        segment.start >= 0 &&
        segment.end <= duration &&
        segment.end > segment.start &&
        Number.isFinite(segment.offset) &&
        segment.offset >= 0,
    )
    .sort((a, b) => a.start - b.start)
  const accepted: Segment[] = []
  for (const segment of ordered) {
    if (segment.start >= (accepted.at(-1)?.end ?? 0)) accepted.push(segment)
  }
  return accepted
}

function partitionFits(duration: number, min: number, max: number): boolean {
  if (duration === 0) return true
  const needed = Math.ceil((duration - MIN_DURATION) / max)
  return Math.max(1, needed) * min <= duration + MIN_DURATION
}

function chooseClip(clips: Clip[], length: number, adjacent: string[], random: () => number): Clip {
  const longEnough = clips.filter((clip) => clip.kind === 'image' || clip.duration + MIN_DURATION >= length)
  const eligible = longEnough.length ? longEnough : clips
  const different = eligible.filter((clip) => !adjacent.includes(clip.id))
  const choices = different.length ? different : eligible
  return choices[Math.floor(random() * choices.length)]
}

export function planCuts(
  clips: Clip[],
  duration: number,
  beats: Beat[],
  options: CutOptions,
  previous: Segment[],
): Segment[] {
  if (!Number.isFinite(duration) || duration <= 0) return []

  const playable = clips.filter(
    (clip) => clip.kind === 'image' || (clip.kind === 'video' && Number.isFinite(clip.duration) && clip.duration > 0),
  )
  if (playable.length === 0) return []

  const max =
    Number.isFinite(options.maxDuration) && options.maxDuration > MIN_DURATION ? options.maxDuration : 4
  const min =
    Number.isFinite(options.minDuration) && options.minDuration > MIN_DURATION
      ? Math.min(options.minDuration, max)
      : Math.min(0.2, max)
  const markers = selectionMarkers(beats, duration, options)
  // Beat Cut never moves a compound clip.
  const compounds = clips.filter(({ kind }) => kind === 'compound').map(({ id }) => id)
  const locks = keepLocks(previous, new Set(playable.map(({ id }) => id)), new Set(compounds), duration)
  const usedIds = new Set(locks.map(({ id }) => id))
  const random = seededRandom(options.seed)
  const result: Segment[] = []
  let cursor = 0
  let marker = 0
  let serial = 0

  const fillGap = (end: number, nextClipId?: string) => {
    const span = end - cursor
    if (span <= 0) return

    // A locked boundary can leave a gap that no number of cuts fits exactly.
    // Lower the minimum for that gap so it stays contiguous and avoids a sliver.
    const fewestCuts = Math.max(1, Math.ceil((span - MIN_DURATION) / max))
    const gapMinimum = Math.min(min, span / fewestCuts)
    while (cursor < end) {
      const cutEarliest = cursor + gapMinimum
      const cutLatest = cursor + max
      while (marker < markers.length && markers[marker] < cutEarliest - MIN_DURATION) marker += 1

      let cut = end
      for (let candidate = marker; candidate < markers.length; candidate += 1) {
        const time = markers[candidate]
        if (time >= end - MIN_DURATION || time > cutLatest + MIN_DURATION) break
        if (time > cursor && partitionFits(end - time, gapMinimum, max)) {
          cut = time
          marker = candidate + 1
          break
        }
      }

      if (cut === end && end > cutLatest + MIN_DURATION) {
        const afterCut = Math.ceil((end - cutLatest - MIN_DURATION) / max)
        const reserved = afterCut * gapMinimum
        cut = Math.min(cutLatest, end - reserved)
      }

      const length = cut - cursor
      const adjacent = [result.at(-1)?.clipId, cut === end ? nextClipId : undefined].filter(
        (id): id is string => id !== undefined,
      )
      const clip = chooseClip(playable, length, adjacent, random)
      const offset = clip.kind === 'video' ? random() * Math.max(0, clip.duration - length) : 0
      let id: string
      do {
        id = `cut-${serial}`
        serial += 1
      } while (usedIds.has(id))

      result.push({ id, clipId: clip.id, start: cursor, end: cut, offset, locked: false })
      cursor = cut
    }
  }

  for (const lock of locks) {
    fillGap(lock.start, lock.clipId)
    result.push(lock)
    cursor = lock.end
  }
  fillGap(duration)

  return result
}
