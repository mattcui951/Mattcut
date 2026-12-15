import type { Analysis, Beat } from './model'

const WAVEFORM_BUCKETS = 2_000
const ANALYSIS_RATE = 16_000

type Onset = { frame: number; value: number }
export type BeatRequest = { samples: Float32Array; sampleRate: number }
export type BeatResponse = { analysis: Analysis } | { error: string }

export function prepareSamples(channels: Float32Array[], sampleRate: number): BeatRequest {
  const stride = Math.max(1, Math.floor(sampleRate / ANALYSIS_RATE))
  const sourceLength = channels[0]?.length ?? 0
  const samples = new Float32Array(Math.ceil(sourceLength / stride))
  const mixedScale = 1 / channels.length

  for (const channel of channels) {
    for (let i = 0, source = 0; i < samples.length; i += 1, source += stride) {
      const end = Math.min(source + stride, sourceLength)
      let sum = 0
      for (let j = source; j < end; j += 1) sum += channel[j] || 0
      samples[i] += (sum * mixedScale) / (end - source)
    }
  }

  return { samples, sampleRate: sampleRate / stride }
}

function waveform(samples: Float32Array) {
  const count = Math.min(WAVEFORM_BUCKETS, samples.length)
  const peaks: number[] = []
  let maximum = 0

  for (let bucket = 0; bucket < count; bucket += 1) {
    const start = Math.floor((bucket * samples.length) / count)
    const end = Math.floor(((bucket + 1) * samples.length) / count)
    let peak = 0
    for (let i = start; i < end; i += 1) peak = Math.max(peak, Math.abs(samples[i] || 0))
    peaks.push(peak)
    maximum = Math.max(maximum, peak)
  }

  if (maximum > 0) {
    for (let i = 0; i < peaks.length; i += 1) peaks[i] /= maximum
  }

  return { peaks, maximum }
}

function sectionChanges(peaks: number[], duration: number): number[] {
  if (duration < 4 || peaks.length < 2) return []

  const perSecond = peaks.length / duration
  const window = Math.max(1, Math.round(1.25 * perSecond))
  const separation = 3 * perSecond
  const power = new Float64Array(peaks.length + 1)
  const changes: Onset[] = []
  for (let i = 0; i < peaks.length; i += 1) power[i + 1] = power[i] + peaks[i] ** 2

  for (let i = window; i <= peaks.length - window; i += 1) {
    const before = Math.sqrt((power[i] - power[i - window]) / window)
    const after = Math.sqrt((power[i + window] - power[i]) / window)
    const baseline = Math.max(before, after)
    const value = Math.abs(after - before) / (baseline + 0.04)
    if (baseline < 0.12 || value < 0.48) continue

    const last = changes.at(-1)
    if (!last || i - last.frame >= separation) changes.push({ frame: i, value })
    else if (value > last.value) changes[changes.length - 1] = { frame: i, value }
  }

  return changes.map(({ frame }) => frame / perSecond)
}

function spectrumFlux(samples: Float32Array, sampleRate: number, maximum: number) {
  const hop = Math.max(1, Math.round(sampleRate / 100))
  const frameCount = Math.ceil(samples.length / hop)
  const size = 2 ** Math.max(5, Math.min(10, Math.round(Math.log2(sampleRate * 0.032))))
  const half = size / 2
  const bassEnd = Math.min(half - 1, Math.max(1, Math.floor((170 * size) / sampleRate)))
  const midEnd = Math.min(half - 1, Math.max(bassEnd + 1, Math.floor((2_000 * size) / sampleRate)))
  const bassWeight = 1 / Math.sqrt(bassEnd)
  const midWeight = 1 / Math.sqrt(Math.max(1, midEnd - bassEnd))
  const highWeight = 0.65 / Math.sqrt(Math.max(1, half - 1 - midEnd))
  const spectralScale = 80 / (size * maximum)
  const flux = new Float32Array(frameCount)
  const bassFlux = new Float32Array(frameCount)
  const bassShare = new Float32Array(frameCount)
  const previous = new Float64Array(half)
  const real = new Float64Array(size)
  const imaginary = new Float64Array(size)
  const window = new Float64Array(size)
  const cosine = new Float64Array(half)
  const sine = new Float64Array(half)
  const reversed = new Uint32Array(size)

  for (let i = 0; i < size; i += 1) {
    reversed[i] = (reversed[i >>> 1] >>> 1) | ((i & 1) * half)
    window[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (size - 1))
  }
  for (let i = 0; i < half; i += 1) {
    cosine[i] = Math.cos((-2 * Math.PI * i) / size)
    sine[i] = Math.sin((-2 * Math.PI * i) / size)
  }

  for (let frame = 0; frame < frameCount; frame += 1) {
    const center = frame * hop
    for (let i = 0; i < size; i += 1) {
      real[reversed[i]] = (samples[center - half + i] || 0) * window[i]
    }
    imaginary.fill(0)

    for (let length = 2; length <= size; length *= 2) {
      const step = size / length
      for (let start = 0; start < size; start += length) {
        for (let i = 0; i < length / 2; i += 1) {
          const left = start + i
          const right = left + length / 2
          const twiddle = i * step
          const x = real[right] * cosine[twiddle] - imaginary[right] * sine[twiddle]
          const y = real[right] * sine[twiddle] + imaginary[right] * cosine[twiddle]
          real[right] = real[left] - x
          imaginary[right] = imaginary[left] - y
          real[left] += x
          imaginary[left] += y
        }
      }
    }

    let bass = 0
    let total = 0
    let lowPower = 0
    let power = 0
    for (let i = 1; i < half; i += 1) {
      const magnitudeSquared = real[i] ** 2 + imaginary[i] ** 2
      const compressed = Math.log1p(Math.sqrt(magnitudeSquared) * spectralScale)
      const increase = Math.max(0, compressed - previous[i])
      previous[i] = compressed
      power += magnitudeSquared

      if (i <= bassEnd) {
        bass += increase
        lowPower += magnitudeSquared
      } else {
        total += increase * (i <= midEnd ? midWeight : highWeight)
      }
    }

    bassFlux[frame] = bass * bassWeight
    flux[frame] = total + bassFlux[frame] * 1.15
    bassShare[frame] = power > 0 ? lowPower / power : 0
  }

  return { flux, bassFlux, bassShare, framesPerSecond: sampleRate / hop }
}

function onsetPeaks(flux: Float32Array, framesPerSecond: number): Onset[] {
  const smooth = new Float32Array(flux.length)
  const sums = new Float64Array(flux.length + 1)
  const squares = new Float64Array(flux.length + 1)
  let maximum = 0

  for (let i = 0; i < flux.length; i += 1) {
    const value = (flux[i - 1] ?? 0) * 0.2 + flux[i] * 0.6 + (flux[i + 1] ?? 0) * 0.2
    smooth[i] = value
    sums[i + 1] = sums[i] + value
    squares[i + 1] = squares[i] + value * value
    maximum = Math.max(maximum, value)
  }

  const peaks: Onset[] = []
  const radius = Math.max(8, Math.round(0.25 * framesPerSecond))
  const separation = Math.max(1, Math.round(0.09 * framesPerSecond))
  const floor = Math.max(0.022, maximum * 0.035)

  for (let i = 0; i < smooth.length; i += 1) {
    const value = smooth[i]
    if (value < floor || value <= (smooth[i - 1] ?? -1) || value < (smooth[i + 1] ?? -1)) continue

    const left = Math.max(0, i - radius)
    const right = Math.min(smooth.length, i + radius + 1)
    const mean = (sums[right] - sums[left]) / (right - left)
    const variance = (squares[right] - squares[left]) / (right - left) - mean * mean
    if (value < mean * 1.5 + 0.45 * Math.sqrt(Math.max(0, variance))) continue

    const prior = peaks.at(-1)
    if (!prior || i - prior.frame >= separation) peaks.push({ frame: i, value })
    else if (value > prior.value) peaks[peaks.length - 1] = { frame: i, value }
  }

  return peaks
}

function referenceStrength(onsets: Onset[]): number {
  const ordered = onsets.map(({ value }) => value).sort((a, b) => a - b)
  return ordered[Math.floor((ordered.length - 1) * 0.9)] || 1
}

function tempoPeriod(
  onsets: Onset[],
  frameCount: number,
  framesPerSecond: number,
  reference: number,
): number {
  if (onsets.length < 3) return 0

  const minimum = Math.round((framesPerSecond * 60) / 220)
  const maximum = Math.min(Math.round((framesPerSecond * 60) / 55), Math.floor(frameCount / 2))
  if (minimum > maximum) return 0

  const pulse = new Float32Array(frameCount)
  const width = Math.max(2, Math.round(0.035 * framesPerSecond))
  for (const { frame, value } of onsets) {
    const strength = Math.sqrt(Math.min(1, value / reference))
    for (let delta = -width; delta <= width; delta += 1) {
      const index = frame + delta
      if (index < 0 || index >= frameCount) continue
      pulse[index] = Math.max(pulse[index], strength * (1 - Math.abs(delta) / (width + 1)))
    }
  }

  let power = 0
  for (const value of pulse) power += value * value
  const correlation = new Float32Array(Math.min(frameCount, maximum * 3 + 2))
  for (let lag = Math.floor(minimum / 2); lag < correlation.length; lag += 1) {
    let dot = 0
    for (let i = lag; i < frameCount; i += 1) dot += pulse[i] * pulse[i - lag]
    correlation[lag] = dot / power
  }

  let bestPeriod = 0
  let bestScore = 0
  for (let period = minimum; period <= maximum; period += 1) {
    const match = correlation[period]
    if (match < 0.17) continue
    const score =
      match +
      0.35 * (correlation[period * 2] ?? 0) +
      0.16 * (correlation[period * 3] ?? 0) -
      0.09 * correlation[Math.round(period / 2)]
    if (score > bestScore) {
      bestScore = score
      bestPeriod = period
    }
  }

  return bestPeriod
}

function trackBeats(onsets: Onset[], period: number, reference: number): Onset[] {
  if (period === 0) return []

  const result: Onset[] = []
  const scores = new Float64Array(onsets.length)
  const previous = new Int32Array(onsets.length).fill(-1)
  const tolerance = period * 0.19
  const maxGap = period * 3 + tolerance
  let blockStart = 0
  let best = 0

  for (let i = 0; i < onsets.length; i += 1) {
    if (i > 0 && onsets[i].frame - onsets[i - 1].frame > maxGap) {
      appendBeatChain(onsets, previous, best, result)
      blockStart = i
      best = i
    }

    const weight = 0.55 + 0.8 * Math.min(1, onsets[i].value / reference)
    scores[i] = weight
    for (let j = i - 1; j >= blockStart; j -= 1) {
      const distance = onsets[i].frame - onsets[j].frame
      if (distance > maxGap) break

      const steps = Math.round(distance / period)
      const error = Math.abs(distance - steps * period)
      if (steps < 1 || error > tolerance) continue

      const score = scores[j] + weight - 0.38 * (steps - 1) - 0.7 * (error / tolerance) ** 2
      if (score > scores[i]) {
        scores[i] = score
        previous[i] = j
      }
    }

    if (scores[i] > scores[best]) best = i
  }

  appendBeatChain(onsets, previous, best, result)
  return result
}

function appendBeatChain(onsets: Onset[], previous: Int32Array, end: number, result: Onset[]) {
  const chain: Onset[] = []
  for (let i = end; i >= 0; i = previous[i]) chain.push(onsets[i])
  if (chain.length < 3) return
  for (let i = chain.length - 1; i >= 0; i -= 1) result.push(chain[i])
}

function refineTempo(beats: Onset[], period: number, framesPerSecond: number): number {
  const intervals: number[] = []
  for (let i = 1; i < beats.length; i += 1) {
    const gap = beats[i].frame - beats[i - 1].frame
    const count = Math.round(gap / period)
    if (count > 0 && count <= 3 && Math.abs(gap - count * period) < period * 0.19) {
      intervals.push(gap / count)
    }
  }

  if (intervals.length === 0) return Math.round((600 * framesPerSecond) / period) / 10
  intervals.sort((a, b) => a - b)
  const middle = Math.floor(intervals.length / 2)
  const median = (intervals[middle] + intervals[Math.floor((intervals.length - 1) / 2)]) / 2
  const inliers = intervals.filter((interval) => Math.abs(interval - median) <= Math.max(1, period * 0.1))
  const estimate = inliers.length
    ? inliers.reduce((sum, interval) => sum + interval, 0) / inliers.length
    : median
  return Math.round((600 * framesPerSecond) / estimate) / 10
}

export function analyze(samples: Float32Array, sampleRate: number): Analysis {
  if (!Number.isFinite(sampleRate) || sampleRate <= 0 || samples.length === 0) {
    return { beats: [], bpm: 0, peaks: [], accents: [], sections: [] }
  }

  const duration = samples.length / sampleRate
  const { peaks, maximum } = waveform(samples)
  const empty = { beats: [], bpm: 0, peaks, accents: [], sections: [] }
  if (maximum < 1e-6) return empty

  const audio =
    sampleRate >= ANALYSIS_RATE * 2 ? prepareSamples([samples], sampleRate) : { samples, sampleRate }
  const { flux, bassFlux, bassShare, framesPerSecond } = spectrumFlux(
    audio.samples,
    audio.sampleRate,
    maximum,
  )
  const onsets = onsetPeaks(flux, framesPerSecond)
  const reference = referenceStrength(onsets)
  const period = tempoPeriod(onsets, flux.length, framesPerSecond, reference)
  const tracked = trackBeats(onsets, period, reference)
  const beats: Beat[] = tracked.map(({ frame, value }) => ({
    time: frame / framesPerSecond,
    strength: Math.min(1, value / reference),
  }))

  const kicks = onsetPeaks(bassFlux, framesPerSecond).filter(({ frame }) => {
    return Math.max(bassShare[frame] ?? 0, bassShare[frame + 1] ?? 0, bassShare[frame + 2] ?? 0) >= 0.18
  })
  const kickReference = referenceStrength(kicks)
  const accents = kicks
    .filter(({ value }) => value >= kickReference * 0.55)
    .map(({ frame }) => frame / framesPerSecond)
  const sections = sectionChanges(peaks, duration)

  return {
    beats,
    bpm: beats.length ? refineTempo(tracked, period, framesPerSecond) : 0,
    peaks,
    accents,
    sections,
  }
}

const worker =
  typeof document === 'undefined' && typeof globalThis.postMessage === 'function' ? globalThis : undefined
worker?.addEventListener('message', ({ data }: MessageEvent<BeatRequest>) => {
  try {
    worker.postMessage({ analysis: analyze(data.samples, data.sampleRate) } satisfies BeatResponse)
  } catch (error) {
    worker.postMessage({
      error: error instanceof Error ? error.message : String(error),
    } satisfies BeatResponse)
  }
})
