// Without other modules, because the worker loads this file.

/** The rate at which sound is compared. */
export const monoRate = 8000
const loudnessRate = 100
/** How far around the first guess the exact place is searched, in samples. */
const reach = monoRate / 4
const apart = monoRate / 20
const block = 16384

/** Brings one channel of sound to `monoRate`, piece by piece, so that a long file never has to fit into memory. */
export class Resampler {
  private readonly step: number
  private readonly half: number
  private readonly fine = 32
  private readonly weights: Float32Array
  private kept: Float32Array = new Float32Array(0)
  /** Where `kept` begins, in samples of the source. */
  private from = 0
  private out = new Float32Array(monoRate * 60)
  private count = 0

  constructor(rate: number) {
    this.step = rate / monoRate
    // A windowed sinc over eight samples of the result on each side.
    this.half = Math.ceil(8 * Math.max(1, this.step))
    const cutoff = (0.9 * Math.min(1, 1 / this.step))
    this.weights = Float32Array.from({ length: this.half * this.fine + 1 }, (_, i) => {
      const x = i / this.fine, turn = Math.PI * cutoff * x
      return cutoff * (turn ? Math.sin(turn) / turn : 1) * (0.5 + 0.5 * Math.cos((Math.PI * x) / this.half))
    })
  }
  /** The source samples given so far. */
  get given() { return this.from + this.kept.length }

  add(samples: Float32Array) {
    const all = new Float32Array(this.kept.length + samples.length)
    all.set(this.kept)
    all.set(samples, this.kept.length)
    this.kept = all
    this.run(this.given - this.half)
  }
  finish(): Float32Array<ArrayBuffer> {
    this.run(this.given)
    return this.out.slice(0, this.count)
  }
  private run(until: number) {
    const { kept, half, weights, fine, step, from } = this
    for (; this.count * step < until; this.count++) {
      const middle = this.count * step
      const first = Math.max(from, Math.ceil(middle - half)), last = Math.min(this.given - 1, Math.floor(middle + half))
      let sum = 0
      for (let i = first; i <= last; i++) sum += kept[i - from] * weights[Math.round(Math.abs(i - middle) * fine)]
      if (this.count === this.out.length) {
        const longer = new Float32Array(this.out.length * 2)
        longer.set(this.out)
        this.out = longer
      }
      this.out[this.count] = sum
    }
    const drop = Math.max(0, Math.floor(this.count * step) - half - from)
    this.kept = kept.slice(drop)
    this.from += drop
  }
}

/** A complex Fourier transform in place. The length is a power of two. */
function transformer(size: number) {
  const cos = Float64Array.from({ length: size / 2 }, (_, i) => Math.cos((2 * Math.PI * i) / size))
  const sin = Float64Array.from({ length: size / 2 }, (_, i) => -Math.sin((2 * Math.PI * i) / size))
  return (re: Float64Array, im: Float64Array) => {
    for (let i = 1, j = 0; i < size; i++) {
      let bit = size >> 1
      for (; j & bit; bit >>= 1) j ^= bit
      j ^= bit
      if (i < j) {
        ;[re[i], re[j]] = [re[j], re[i]]
        ;[im[i], im[j]] = [im[j], im[i]]
      }
    }
    for (let length = 2; length <= size; length *= 2) {
      const middle = length / 2, stride = size / length
      for (let start = 0; start < size; start += length)
        for (let k = 0, t = 0; k < middle; k++, t += stride) {
          const a = start + k, b = a + middle
          const x = re[b] * cos[t] - im[b] * sin[t], y = re[b] * sin[t] + im[b] * cos[t]
          re[b] = re[a] - x
          im[b] = im[a] - y
          re[a] += x
          im[a] += y
        }
    }
  }
}
const powerOfTwo = (least: number) => 2 ** Math.ceil(Math.log2(Math.max(2, least)))

/** Adds conj(A) * B to a sum, where a and b went through one transform as the two halves of a complex number. */
function addCross(re: Float64Array, im: Float64Array, sumRe: Float64Array, sumIm: Float64Array) {
  const size = re.length
  for (let k = 0; k < size; k++) {
    const m = (size - k) % size
    const aRe = (re[k] + re[m]) / 2, aIm = (im[k] - im[m]) / 2, bRe = (im[k] + im[m]) / 2, bIm = (re[m] - re[k]) / 2
    sumRe[k] += aRe * bRe + aIm * bIm
    sumIm[k] += aRe * bIm - aIm * bRe
  }
}

/** How the loudness changes from one hundredth of a second to the next, with a total energy of 1. */
function loudnessChanges(sound: Float32Array) {
  const step = monoRate / loudnessRate, count = Math.floor(sound.length / step)
  const energy = new Float64Array(count)
  let mean = 0
  for (let i = 0; i < count; i++) {
    for (let n = i * step; n < (i + 1) * step; n++) energy[i] += sound[n] * sound[n]
    mean += energy[i] / count
  }
  if (!mean) return new Float64Array(0)
  // What is 60 dB below the mean counts as silence.
  const level = energy.map((one) => Math.log(one + mean * 1e-6))
  const changes = level.subarray(1).map((one, i) => one - level[i])
  const norm = Math.sqrt(changes.reduce((sum, one) => sum + one * one, 0))
  return norm ? changes.map((one) => one / norm) : new Float64Array(0)
}

/** The lag, in hundredths of a second, at which the changes of loudness agree best. */
function roughLag(a: Float64Array, b: Float64Array) {
  const size = powerOfTwo(a.length + b.length), transform = transformer(size)
  const re = new Float64Array(size), im = new Float64Array(size), sumRe = new Float64Array(size), sumIm = new Float64Array(size)
  re.set(a)
  im.set(b)
  transform(re, im)
  // The transform of conj(A) * B, read backward, is the correlation by lag.
  addCross(re, im, sumRe, sumIm)
  transform(sumRe, sumIm)
  let best = 0
  for (let i = 1; i < size; i++) if (sumRe[i] > sumRe[best]) best = i
  return best < a.length ? best : best - size
}

/**
 * Finds where the other sound begins in the reference, in seconds. The ratio says how far the phase peak
 * stands above the highest other one that is more than 50 ms away. It is 0 without sound.
 */
export function matchSound(reference: Float32Array, other: Float32Array, onProgress: (share: number) => void = () => {}): { lag: number; ratio: number } {
  const a = loudnessChanges(reference), b = loudnessChanges(other)
  if (!a.length || !b.length) return { lag: 0, ratio: 0 }
  const rough = (roughLag(a, b) * monoRate) / loudnessRate
  const size = block * 2, transform = transformer(size)
  const re = new Float64Array(size), im = new Float64Array(size), sumRe = new Float64Array(size), sumIm = new Float64Array(size)
  const first = Math.max(0, rough - reach), last = Math.min(reference.length, rough + other.length + reach)
  for (let at = first; at < last; at += block) {
    re.fill(0)
    im.fill(0)
    re.set(reference.subarray(at, Math.min(at + block, last)))
    const from = at - rough - reach
    im.set(other.subarray(Math.max(0, from), Math.max(0, from + block + 2 * reach)), Math.max(0, -from))
    transform(re, im)
    addCross(re, im, sumRe, sumIm)
    onProgress((at - first) / (last - first))
  }
  // Only the phase counts, so that every pitch has the same say.
  for (let k = 0; k < size; k++) {
    const length = Math.hypot(sumRe[k], sumIm[k])
    sumRe[k] = length ? sumRe[k] / length : 0
    // Turned around, so that the same transform goes back.
    sumIm[k] = length ? -sumIm[k] / length : 0
  }
  transform(sumRe, sumIm)
  // A microphone may be wired the other way around, so the sign does not count.
  const peaks = sumRe.subarray(0, 2 * reach + 1).map(Math.abs)
  let best = 0, second = 0
  for (let i = 1; i < peaks.length; i++) if (peaks[i] > peaks[best]) best = i
  for (let i = 0; i < peaks.length; i++) if (Math.abs(i - best) > apart) second = Math.max(second, peaks[i])
  return { lag: (rough + reach - best) / monoRate, ratio: second ? peaks[best] / second : 0 }
}
