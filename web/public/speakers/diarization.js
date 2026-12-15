export const sampleRate = 16000
export const vadFrame = 512
const featureBins = 80
const fftSize = 512
const frameSize = 400
const frameShift = 160
const mel = (hz) => 1127 * Math.log1p(hz / 700)
const melLow = mel(20)
const melStep = (mel(sampleRate / 2) - melLow) / (featureBins + 1)
const filters = Array.from({ length: featureBins }, (_, i) => {
  const start = melLow + i * melStep
  const weights = []
  for (let k = 0; k < fftSize / 2; k++) {
    const position = (mel((k * sampleRate) / fftSize) - start) / melStep
    if (position > 0 && position < 2) weights.push([k, Math.min(position, 2 - position)])
  }
  return weights
})
const povey = Float64Array.from(
  { length: frameSize },
  (_, i) => (0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (frameSize - 1))) ** 0.85,
)
const fftReverse = Uint16Array.from({ length: fftSize }, (_, i) => {
  let reversed = 0
  for (let bit = fftSize; bit > 1; bit /= 2) {
    reversed = 2 * reversed + (i & 1)
    i >>= 1
  }
  return reversed
})
const fftCos = Float64Array.from({ length: fftSize / 2 }, (_, i) => Math.cos((2 * Math.PI * i) / fftSize))
const fftSin = Float64Array.from({ length: fftSize / 2 }, (_, i) => -Math.sin((2 * Math.PI * i) / fftSize))

// CAM++ uses Kaldi's dither-free 80-bin fbank on normalized PCM, followed by
// per-utterance mean subtraction. Frame length and shift are 25 ms and 10 ms.
export function filterbank(samples) {
  const frames = Math.max(0, 1 + Math.floor((samples.length - frameSize) / frameShift))
  const values = new Float32Array(frames * featureBins)
  const means = new Float64Array(featureBins)
  const real = new Float64Array(fftSize)
  const imag = new Float64Array(fftSize)
  const powers = new Float64Array(fftSize / 2)
  for (let frame = 0; frame < frames; frame++) {
    const offset = frame * frameShift
    let mean = 0
    for (let i = 0; i < frameSize; i++) mean += samples[offset + i]
    mean /= frameSize
    real.fill(0)
    imag.fill(0)
    for (let i = 0; i < frameSize; i++) {
      const current = samples[offset + i] - mean
      const previous = samples[offset + Math.max(0, i - 1)] - mean
      real[fftReverse[i]] = (current - 0.97 * previous) * povey[i]
    }
    for (let width = 2; width <= fftSize; width *= 2) {
      const half = width / 2
      for (let begin = 0; begin < fftSize; begin += width) {
        for (let i = 0; i < half; i++) {
          const a = begin + i
          const b = a + half
          const k = (i * fftSize) / width
          const re = real[b] * fftCos[k] - imag[b] * fftSin[k]
          const im = real[b] * fftSin[k] + imag[b] * fftCos[k]
          real[b] = real[a] - re
          imag[b] = imag[a] - im
          real[a] += re
          imag[a] += im
        }
      }
    }
    for (let k = 0; k < powers.length; k++) powers[k] = real[k] ** 2 + imag[k] ** 2
    for (let bin = 0; bin < featureBins; bin++) {
      let energy = 0
      for (const [k, weight] of filters[bin]) energy += powers[k] * weight
      const value = Math.log(Math.max(2 ** -23, energy))
      values[frame * featureBins + bin] = value
      means[bin] += value
    }
  }
  for (let i = 0; i < values.length; i++) values[i] -= means[i % featureBins] / frames
  return { values, frames }
}

export function cueIntervals(cues, length) {
  return cues
    .flatMap(({ start, end }, index) => {
      const from = Math.max(0, Math.floor(start * sampleRate))
      const to = Math.min(length, Math.ceil(end * sampleRate))
      return Number.isFinite(start) && Number.isFinite(end) && to > from ? [{ from, to, index }] : []
    })
    .sort((a, b) => a.from - b.from || a.index - b.index)
}

// Scan the union of cue ranges, with context for the VAD's recurrent state.
export function scanIntervals(cues, length) {
  const result = []
  for (const cue of cues) {
    const from = Math.max(0, cue.from - 4 * vadFrame)
    const to = Math.min(length, cue.to + 4 * vadFrame)
    const last = result.at(-1)
    if (last && from <= last.to) last.to = Math.max(last.to, to)
    else result.push({ from, to })
  }
  return result
}

// Use hysteresis to bridge weak syllables and reject isolated VAD spikes.
export function speechSpans(probabilities, from, to) {
  const spans = []
  let first = -1
  let last = -1
  let strong = 0
  const finish = () => {
    if (strong >= 3)
      spans.push({ from: from + first * vadFrame, to: Math.min(to, from + (last + 1) * vadFrame) })
    first = last = -1
    strong = 0
  }
  for (const [i, probability] of probabilities.entries()) {
    if (probability >= 0.45) {
      if (first < 0) first = i
      last = i
      strong++
    } else if (first >= 0) {
      if (probability >= 0.28) last = i
      if (i - last >= 4) finish()
    }
  }
  finish()
  return spans
}

// Each cue is labeled once. Multiple windows sample the dominant voice in a
// long cue without borrowing audio from neighboring cues at a speaker change.
export function voiceWindows(cue, spans) {
  let low = 0
  let high = spans.length
  while (low < high) {
    const middle = (low + high) >>> 1
    if (spans[middle].to <= cue.from) low = middle + 1
    else high = middle
  }
  const voiced = []
  for (let i = low; i < spans.length && spans[i].from < cue.to; i++) {
    voiced.push({ from: Math.max(cue.from, spans[i].from), to: Math.min(cue.to, spans[i].to) })
  }
  if (!voiced.length) return []
  const width = 2.4 * sampleRate
  const from = Math.max(cue.from, voiced[0].from - 2 * vadFrame)
  const to = Math.min(cue.to, voiced.at(-1).to + 2 * vadFrame)
  if (to - from < 0.2 * sampleRate) return []
  const count = Math.min(3, Math.ceil((to - from) / width))
  // Place windows at equally spaced offsets in voiced time to avoid long pauses.
  const total = voiced.reduce((sum, span) => sum + span.to - span.from, 0)
  if (total < 0.1 * sampleRate) return []
  if (count === 1) return [{ from, to, weight: total }]
  const windows = new Map()
  for (let i = 0; i < count; i++) {
    let target = total * ((i + 0.5) / count)
    let center = from
    for (const span of voiced) {
      const length = span.to - span.from
      if (target <= length) {
        center = span.from + target
        break
      }
      target -= length
    }
    const start = Math.floor(Math.max(from, Math.min(to - width, center - width / 2)))
    const end = start + width
    const weight = voiced.reduce(
      (sum, span) => sum + Math.max(0, Math.min(end, span.to) - Math.max(start, span.from)),
      0,
    )
    if (weight >= 0.1 * sampleRate) windows.set(start, { from: start, to: end, weight })
  }
  return [...windows.values()]
}

const dot = (a, b) => a.reduce((sum, value, i) => sum + value * b[i], 0)

export function unitVector(vector) {
  const norm = Math.sqrt(dot(vector, vector))
  return Number.isFinite(norm) && norm > 1e-8 ? vector.map((value) => value / norm) : null
}

// Average-linkage cosine clustering supplies stable seeds for the complete
// recording. Bound its quadratic storage independently of caption count.
function clusterSeeds(seeds, count) {
  const groups = seeds.map((entry) => [entry])
  const n = seeds.length
  const similarities = seeds.map((entry, i) =>
    Float32Array.from(seeds.slice(0, i), (other) => dot(entry.vector, other.vector)),
  )
  const live = [...Array(n).keys()]
  const target = count || 1
  while (live.length > target) {
    let best = -Infinity
    let left = 0
    let right = 0
    for (let i = 1; i < live.length; i++) {
      const row = similarities[live[i]]
      for (let j = 0; j < i; j++) {
        const score = row[live[j]]
        if (score > best) {
          best = score
          left = j
          right = i
        }
      }
    }
    if (!count && live.length <= 8 && best < 0.46) break
    const a = live[left]
    const b = live[right]
    const sizeA = groups[a].length
    const sizeB = groups[b].length
    for (const k of live) {
      if (k === a || k === b) continue
      const scoreA = similarities[Math.max(a, k)][Math.min(a, k)]
      const scoreB = similarities[Math.max(b, k)][Math.min(b, k)]
      similarities[Math.max(a, k)][Math.min(a, k)] = (sizeA * scoreA + sizeB * scoreB) / (sizeA + sizeB)
    }
    groups[a].push(...groups[b])
    live.splice(right, 1)
  }
  return live.map((i) => groups[i])
}

function centerOf(group) {
  const sum = new Float64Array(group[0].vector.length)
  for (const { vector, weight } of group) {
    for (let i = 0; i < vector.length; i++) sum[i] += vector[i] * weight
  }
  return unitVector(sum) ?? group[0].vector
}

export function clusterVoices(entries, count, cueCount) {
  const labels = Array(cueCount).fill(0)
  if (!entries.length) return labels
  const good = entries.filter(({ weight }) => weight >= 0.5 * sampleRate)
  const candidates = good.length >= Math.max(2, count) ? good : entries
  const seeds =
    candidates.length <= 384
      ? candidates
      : Array.from({ length: 384 }, (_, i) => candidates[Math.round((i * (candidates.length - 1)) / 383)])
  let groups = clusterSeeds(seeds, count)
  if (groups.length > 1) {
    // Refine centroids with all available cues. Keep the previous groups if a
    // pass would collapse a requested speaker on indistinguishable samples.
    for (let iteration = 0; iteration < 4; iteration++) {
      const centers = groups.map(centerOf)
      const next = centers.map(() => [])
      for (const entry of entries) {
        let closest = 0
        let best = -Infinity
        for (const [i, center] of centers.entries()) {
          const score = dot(entry.vector, center)
          if (score > best) {
            best = score
            closest = i
          }
        }
        next[closest].push(entry)
      }
      if (next.some((group) => !group.length)) {
        const assigned = new Set(groups.flat())
        for (const [i, group] of next.entries()) {
          for (const entry of group) if (!assigned.has(entry)) groups[i].push(entry)
        }
        break
      }
      groups = next
    }
  } else {
    groups = [entries]
  }
  const order = new Map(entries.map((entry, i) => [entry, i]))
  const first = (group) => group.reduce((min, entry) => Math.min(min, order.get(entry)), Infinity)
  groups.sort((a, b) => first(a) - first(b))
  for (const [i, group] of groups.entries()) {
    for (const entry of group) labels[entry.index] = i + 1
  }
  return labels
}
