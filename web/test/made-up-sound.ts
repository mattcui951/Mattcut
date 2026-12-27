/** Renders sound without a browser, with the rounding of Chromium: linear between samples, offsets to a whole sample, starts and stops up to the next one. */
class MadeUpBuffer {
  readonly numberOfChannels: number
  readonly length: number
  readonly sampleRate: number
  private readonly channels: Float32Array[]
  constructor({ numberOfChannels = 1, length, sampleRate }: AudioBufferOptions) {
    this.numberOfChannels = numberOfChannels
    this.length = length
    this.sampleRate = sampleRate
    this.channels = Array.from({ length: numberOfChannels }, () => new Float32Array(length))
  }
  get duration() { return this.length / this.sampleRate }
  getChannelData(channel: number) { return this.channels[channel] }
  copyToChannel(samples: Float32Array, channel: number, at = 0) { this.channels[channel].set(samples.subarray(0, this.length - at), at) }
}

type Point = { time: number; value: number; ramp: boolean }
class Gain {
  readonly points: Point[] = []
  readonly gain = {
    setValueAtTime: (value: number, time: number) => this.points.push({ time, value, ramp: false }),
    linearRampToValueAtTime: (value: number, time: number) => this.points.push({ time, value, ramp: true }),
  }
  connect<T>(to: T) { return to }
  disconnect() {}
  at(time: number) {
    const next = this.points.findIndex((point) => point.time > time)
    const before = next < 0 ? this.points.at(-1)! : this.points[Math.max(0, next - 1)], after = this.points[next]
    if (!after?.ramp || after === before) return before.value
    return before.value + ((after.value - before.value) * (time - before.time)) / (after.time - before.time)
  }
}
class Source {
  buffer!: MadeUpBuffer
  playbackRate = { value: 1 }
  loop = false
  loopEnd = 0
  onended: unknown
  gain!: Gain
  when = 0
  offset = 0
  until = 0
  connect(gain: Gain) { return (this.gain = gain) }
  disconnect() {}
  start(when: number, offset: number) {
    if (when < 0 || offset < 0) throw new RangeError('A sound cannot start before the beginning.')
    this.when = when
    this.offset = offset
  }
  stop(until: number) { this.until = until }
}

const decoded = new Map<string, MadeUpBuffer>()
class MadeUpContext {
  readonly destination = {}
  private readonly sources: Source[] = []
  constructor(readonly channels: number, readonly length: number, readonly sampleRate: number) {}
  createBufferSource() {
    const source = new Source()
    this.sources.push(source)
    return source
  }
  createGain() { return new Gain() }
  async decodeAudioData(bytes: ArrayBuffer) {
    const found = decoded.get(new TextDecoder().decode(bytes))
    if (!found) throw new DOMException('Unable to decode audio data', 'EncodingError')
    return found
  }
  async startRendering() {
    const { sampleRate, length } = this
    const result = new MadeUpBuffer({ numberOfChannels: this.channels, length, sampleRate })
    const frame = (time: number) => Math.ceil(Math.round(time * sampleRate * 1024) / 1024)
    for (const { buffer, playbackRate, loop, loopEnd, gain, when, offset, until } of this.sources) {
      const step = (playbackRate.value * buffer.sampleRate) / sampleRate
      const first = Math.round(offset * buffer.sampleRate), round = loop ? Math.round(loopEnd * buffer.sampleRate) : Infinity
      const from = Array.from({ length: buffer.numberOfChannels }, (_, i) => buffer.getChannelData(i))
      const read = (samples: Float32Array, position: number) => {
        const at = Math.floor(position), next = at + 1 >= round ? 0 : at + 1
        return (samples[at] ?? 0) + (position - at) * ((samples[next] ?? 0) - (samples[at] ?? 0))
      }
      for (let i = frame(when); i < Math.min(length, frame(until)); i++) {
        const far = first + (i - when * sampleRate) * step, position = loop ? far % round : far, level = gain.at(i / sampleRate)
        const heard = from.map((samples) => level * read(samples, position))
        for (let c = 0; c < this.channels; c++)
          result.getChannelData(c)[i] += this.channels === 1 ? heard.reduce((sum, one) => sum + one, 0) / heard.length : heard[Math.min(c, heard.length - 1)]
      }
    }
    return result
  }
}

/** Puts the made-up renderer in the place of the browser's. */
export const install = () => Object.assign(globalThis, { AudioBuffer: MadeUpBuffer, OfflineAudioContext: MadeUpContext })

/** A file whose sound is given by a formula for each channel. */
export function soundFile(name: string, seconds: number, ...channels: ((time: number) => number)[]) {
  const buffer = new MadeUpBuffer({ numberOfChannels: channels.length, length: seconds * 48000, sampleRate: 48000 })
  channels.forEach((level, i) => buffer.copyToChannel(Float32Array.from({ length: buffer.length }, (_, frame) => level(frame / 48000)), i))
  decoded.set(name, buffer)
  return new File([name], name)
}
/** Beeps of 0.3 seconds at 1000 Hz, one at each of these times. */
export const beeping = (...starts: number[]) => (time: number) =>
  starts.some((start) => time >= start && time < start + 0.3) ? 0.5 * Math.sin(2 * Math.PI * 1000 * time) : 0

/** Where the beeps of a sound begin, in seconds, and how high they are, in Hz. */
export function beepsIn(samples: Float32Array, sampleRate = 16000) {
  const found: { at: number; hz: number }[] = []
  let first = -1, last = -1, waves = 0
  const close = () => {
    if (first >= 0) found.push({ at: first / sampleRate, hz: (waves * sampleRate) / (last - first) })
  }
  for (let i = 1; i < samples.length; i++) {
    if (Math.abs(samples[i]) < 0.05) continue
    if (first < 0 || i - last > 0.1 * sampleRate) {
      close()
      first = i
      waves = 0
    } else if (samples[i] > 0 && samples.subarray(last, i).some((level) => level <= 0)) waves++
    last = i
  }
  close()
  return found
}
