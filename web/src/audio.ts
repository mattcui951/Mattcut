import type { TrackItem, TrackKind } from './model'
import { innerTimelines, shownClips } from './compounds'
import type { Media, Project, TimelineData } from './project'
import { toNatural, type Stretch, type Voice } from './natural'
import { heard } from './tracks'
import type { WrappedAudioBuffer } from 'mediabunny'

export type Mix = { volume?: number; mute?: boolean; fadeIn?: number; fadeOut?: number }

export type AudioItem = TrackItem & {
  id: string
  name: string
  file: File
  start: number
  end: number
  offset: number
  mix?: Mix
  speed?: number
  sourceDuration?: number
  loopDuration?: number
}

/** An `exact` source meets the parts next to it to the sample. */
type AudioRange = Pick<AudioItem, 'start' | 'end' | 'offset' | 'mix' | 'speed' | 'loopDuration'> & { exact?: boolean }
/** `place` is how far the track lies from the main one. For the speech model, `by` is the speed of the stretch, by which the sound is slower. */
type PreparedAudio = AudioRange & { buffer: AudioBuffer; place: number; music?: boolean; by?: number }
type Report = (message: string) => void

const sampleRate = 48000
const fileBuffers = new WeakMap<File, Promise<AudioBuffer>>()
const cameraBuffers = new WeakMap<File, Promise<AudioBuffer | null>>()
const between = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value))
const finite = (value: number | undefined, fallback: number) =>
  value != null && Number.isFinite(value) ? value : fallback
const level = (mix?: Mix) => (mix?.mute ? 0 : between(finite(mix?.volume, 1), 0, 2))
const rate = (speed?: number) => between(finite(speed, 1), 0.1, 16)

async function nativeDecode(data: Blob | ArrayBuffer) {
  const context = new OfflineAudioContext(2, 1, sampleRate)
  return context.decodeAudioData(data instanceof ArrayBuffer ? data : await data.arrayBuffer())
}

async function assembleAudio(buffers: AsyncIterable<WrappedAudioBuffer>, origin: number, duration: number) {
  let result: AudioBuffer | undefined
  for await (const { buffer, timestamp } of buffers) {
    const frame = Math.round((timestamp - origin) * buffer.sampleRate)
    result ??= new AudioBuffer({
      numberOfChannels: buffer.numberOfChannels,
      sampleRate: buffer.sampleRate,
      length: Math.max(1, frame + buffer.length, Math.ceil(duration * buffer.sampleRate)),
    })
    const start = Math.max(0, frame)
    const from = Math.max(0, -frame)
    const stop = Math.min(buffer.length, result.length - frame)
    if (start >= result.length || stop <= from) continue
    for (let channel = 0; channel < result.numberOfChannels; channel++) {
      result.copyToChannel(buffer.getChannelData(channel).subarray(from, stop), channel, start)
    }
  }
  return result
}

async function demuxAudio(file: File, cameraDuration?: number): Promise<AudioBuffer | null> {
  const {
    ALL_FORMATS,
    AudioBufferSink,
    BlobSource,
    BufferTarget,
    EncodedAudioPacketSource,
    EncodedPacketSink,
    Input,
    Mp4OutputFormat,
    Output,
  } = await import('mediabunny')
  const input = new Input({ source: new BlobSource(file), formats: ALL_FORMATS })
  try {
    const track = await input.getPrimaryAudioTrack()
    if (!track) return null
    const firstTimestamp = await track.getFirstTimestamp()
    // A camera's sound begins with its picture, at time 0 of the file. What the codec stores before that is not heard.
    const origin = cameraDuration == null ? firstTimestamp : 0
    const lead = Math.max(0, origin - firstTimestamp)

    try {
      if (await track.canDecode()) {
        const end = await track.computeDuration()
        const result = await assembleAudio(
          new AudioBufferSink(track).buffers(),
          origin,
          Math.max(end - origin, cameraDuration ?? 0),
        )
        if (result) return result
      }
    } catch {
      // Continue through native AAC decoding if the WebCodecs decoder failed at runtime.
    }

    // AudioDecoder is optional in Safari and may lack platform AAC support in Chrome. The
    // browser's native decoder can read the same AAC packets in an audio-only MP4 container.
    const config = await track.getDecoderConfig()
    if ((await track.getCodec()) !== 'aac' || !config)
      throw Error('Audio codec is unavailable in this browser.')
    const target = new BufferTarget()
    const output = new Output({ format: new Mp4OutputFormat(), target })
    const source = new EncodedAudioPacketSource('aac')
    output.addAudioTrack(source)
    try {
      await output.start()
      let first = true, stored = 0
      for await (const packet of new EncodedPacketSink(track).packets()) {
        await source.add(
          // With its own time the browser knows what lies before the start.
          packet.clone({ timestamp: lead ? packet.timestamp : Math.max(0, packet.timestamp - firstTimestamp) }),
          first ? { decoderConfig: config } : undefined,
        )
        first = false
        stored += packet.duration
      }
      source.close()
      await output.finalize()
      if (!target.buffer?.byteLength) throw Error('The audio track is empty.')
      const decoded = await nativeDecode(target.buffer)
      // What is missing from the length was already cut from the front.
      const left = between(lead - (stored - decoded.duration), 0, lead)
      return alignCamera(decoded, cameraDuration, lead ? -left : firstTimestamp - origin)
    } finally {
      if (output.state !== 'finalized') await output.cancel().catch(() => undefined)
    }
  } finally {
    input.dispose()
  }
}

/** Gives the sound the length of its video, later by `delay` seconds, or without its beginning when that is negative. */
function alignCamera(buffer: AudioBuffer, duration?: number, delay = 0) {
  const offset = Math.round(delay * buffer.sampleRate)
  const length = Math.max(offset + buffer.length, Math.ceil((duration ?? 0) * buffer.sampleRate))
  if (!offset && length === buffer.length) return buffer
  const result = new AudioBuffer({
    numberOfChannels: buffer.numberOfChannels,
    length,
    sampleRate: buffer.sampleRate,
  })
  for (let channel = 0; channel < buffer.numberOfChannels; channel++) {
    result.copyToChannel(buffer.getChannelData(channel).subarray(Math.max(0, -offset)), channel, Math.max(0, offset))
  }
  return result
}

export function decodeAudioFile(file: File): Promise<AudioBuffer> {
  const cached = fileBuffers.get(file)
  if (cached) return cached
  const pending = nativeDecode(file).catch(async () => {
    const buffer = await demuxAudio(file)
    if (!buffer) throw Error('No readable audio track.')
    return buffer
  })
  fileBuffers.set(file, pending)
  return pending
}

export function decodeCameraAudio(file: File, duration: number): Promise<AudioBuffer | null> {
  const cached = cameraBuffers.get(file)
  if (cached) return cached
  const pending = demuxAudio(file, duration).catch(async (error: unknown) => {
    try {
      // Reading the whole file, the browser leaves out what lies before the start by itself.
      return alignCamera(await nativeDecode(file), duration)
    } catch {
      throw error
    }
  })
  cameraBuffers.set(file, pending)
  return pending
}

type CompoundSound = { parts: unknown[]; sound: Promise<AudioBuffer | null>; problems: string[] }
const compoundSounds = new WeakMap<TimelineData, Map<number, CompoundSound>>()
/**
 * The mix of a compound's timeline. It is made once, and again when something inside changes.
 * It begins `phase` samples before the timeline, so that its samples meet those of the timeline around it and nothing is smoothed twice.
 */
function compoundSound(p: Project, clip: Media, phase: number): CompoundSound | undefined {
  const sequence = p.otherSequences?.find(({ id }) => id === clip.sequence)
  if (!sequence) return
  const { timeline, ...info } = sequence
  const inside: Project = { ...p, ...timeline, activeSequence: { ...info, index: 0 } }
  const shown = shownClips(inside)
  const parts = [
    info.multicam?.sound,
    ...innerTimelines(inside).flatMap((one) => [one.timeline, one.multicam?.sound]),
    ...p.clips.filter(({ id }) => shown.has(id)).map(({ file }) => file),
  ]
  const all = compoundSounds.get(timeline) ?? new Map<number, CompoundSound>(), [any] = all.values()
  if (any && !(any.parts.length === parts.length && parts.every((part, i) => part === any.parts[i]))) all.clear()
  const known = all.get(phase)
  if (known) return known
  const problems: string[] = []
  const made = { parts, problems, sound: mixdown(inside, (message) => problems.push(message), phase / sampleRate) }
  compoundSounds.set(timeline, all.set(phase, made))
  // A failure can pass, so the next use tries again.
  made.sound.catch(() => all.delete(phase))
  return made
}

/** How far a time lies behind the last sample, in samples. */
function phaseOf(time: number) {
  const part = Number(((time * sampleRate) % 1).toFixed(3))
  return part < 0 ? part + 1 : part % 1
}

/** `lead` is the time by which the mix begins before the timeline. */
export async function prepareAudio(p: Project, report?: Report, lead = 0): Promise<PreparedAudio[]> {
  const pending: Promise<PreparedAudio | null>[] = []
  const told = new Set<string>()
  const tell = (message: string) => {
    if (!told.has(message)) report?.(message)
    told.add(message)
  }
  const add = (range: AudioRange & { place: number }, name: string, decode: () => Promise<AudioBuffer | null>) => {
    if (!level(range.mix) || range.end <= range.start || range.start >= p.duration) return
    pending.push(
      decode()
        .then((buffer) => buffer && { ...range, buffer })
        .catch(() => {
          tell(`Could not read audio from ${name}.`)
          return null
        }),
    )
  }
  if (p.song && level(p.musicMix) && !p.activeSequence?.multicam) {
    const { buffer } = p.song
    pending.push(
      Promise.resolve({
        start: 0,
        end: Math.min(p.duration, buffer.duration),
        offset: 0,
        mix: p.musicMix,
        buffer,
        place: 0,
        music: true,
      }),
    )
  }
  const clips = new Map(p.clips.map((clip) => [clip.id, clip]))
  const { segments, overlays, audio } = heard({ ...p, sound: p.activeSequence?.multicam?.sound })
  // Of two tracks at the same distance from the main one, the one above it comes first.
  const row = (kind: TrackKind, track?: string) => p.tracks.filter((one) => one.kind === kind).findIndex(({ id }) => id === track) + 1
  const shots = [
    ...segments.map((segment) => ({ ...segment, place: 0 })),
    ...overlays.map((segment) => ({ ...segment, place: row('overlay', segment.track) })),
  ]
  for (const segment of shots) {
    const clip = clips.get(segment.clipId)
    const file = clip?.file
    if (clip?.kind === 'compound') {
      // At another speed the samples cannot meet.
      const phase = (segment.speed ?? 1) === 1 ? phaseOf(lead + segment.start - segment.offset) : 0
      add({ ...segment, offset: segment.offset + phase / sampleRate, exact: true }, clip.name, async () => {
        const made = compoundSound(p, clip, phase), buffer = await made?.sound
        made?.problems.forEach(tell)
        return buffer ?? null
      })
    }
    if (clip?.kind !== 'video' || !file) continue
    add({ ...segment, loopDuration: clip.duration }, file.name, () => decodeCameraAudio(file, clip.duration))
  }
  for (const item of audio) {
    const { file, loopDuration } = item
    add({ ...item, place: row('audio', item.track) + 0.5 }, file.name, () => (loopDuration ? decodeCameraAudio(file, loopDuration) : decodeAudioFile(file)))
  }
  return (await Promise.all(pending)).filter((source): source is PreparedAudio => Boolean(source))
}

/**
 * Browsers round the offset of a sound to a whole sample, but take a start between two samples as it is.
 * Gives a start and an offset, in seconds, that together keep the place between two samples.
 */
export function betweenSamples(start: number, offset: number, speed: number, contextRate: number, bufferRate: number): [number, number] {
  const first = Math.ceil(start * contextRate - 0.001), step = (speed * bufferRate) / contextRate
  const position = (offset + (first / contextRate - start) * speed) * bufferRate
  const whole = Math.floor(position + 0.001), early = Math.max(0, position - whole) / step
  // No sound can start before the beginning.
  return early < 0.001 || early >= 1 || early > first ? [first / contextRate, Math.round(position) / bufferRate] : [(first - early) / contextRate, whole / bufferRate]
}

const speedOf = ({ speed, by = 1 }: PreparedAudio) => rate(speed) / by
const loopEndOf = ({ loopDuration, buffer }: PreparedAudio) => between(finite(loopDuration, 0), 0, buffer.duration)
const soundEnd = (source: PreparedAudio) =>
  loopEndOf(source)
    ? source.end
    : Math.min(source.end, source.start + (source.buffer.duration - Math.max(0, finite(source.offset, 0))) / speedOf(source))

export function scheduleAudio(
  context: BaseAudioContext,
  destination: AudioNode,
  sources: PreparedAudio[],
  when: number,
  playhead: number,
  endTime: number,
) {
  const stops: (() => void)[] = []
  for (const source of sources) {
    const speed = speedOf(source)
    const offset = Math.max(0, finite(source.offset, 0))
    const duration = source.end - source.start
    const begin = Math.max(source.start, playhead)
    const loopEnd = loopEndOf(source)
    const end = Math.min(endTime, soundEnd(source))
    if (end <= begin || duration <= 0) continue

    const node = context.createBufferSource()
    const gain = context.createGain()
    node.buffer = source.buffer
    node.playbackRate.value = speed
    if (loopEnd) {
      node.loop = true
      node.loopEnd = loopEnd
    }
    node.connect(gain).connect(destination)
    const disconnect = () => {
      node.onended = null
      node.disconnect()
      gain.disconnect()
    }
    node.onended = disconnect

    const volume = level(source.mix)
    let fadeIn = between(finite(source.mix?.fadeIn, 0), 0, duration)
    let fadeOut = between(finite(source.mix?.fadeOut, 0), 0, duration)
    if (fadeIn + fadeOut > duration) {
      const ratio = duration / (fadeIn + fadeOut)
      fadeIn *= ratio
      fadeOut *= ratio
    }
    const at = (time: number) => when + (time - playhead)
    const valueAt = (time: number) =>
      volume *
      Math.max(
        0,
        Math.min(
          1,
          fadeIn > 0 ? (time - source.start) / fadeIn : 1,
          fadeOut > 0 ? (source.end - time) / fadeOut : 1,
        ),
      )
    gain.gain.setValueAtTime(valueAt(begin), at(begin))
    for (const point of [source.start + fadeIn, source.end - fadeOut, end]) {
      if (point > begin && point <= end) gain.gain.linearRampToValueAtTime(valueAt(point), at(point))
    }
    const position = offset + (begin - source.start) * speed
    const startOffset = loopEnd ? position % loopEnd : position
    if (source.exact) node.start(...betweenSamples(at(begin), startOffset, speed, context.sampleRate, source.buffer.sampleRate))
    else node.start(at(begin), startOffset)
    node.stop(at(end))
    stops.push(() => {
      if (!node.onended) return
      node.stop()
      disconnect()
    })
  }
  return () => {
    for (const stop of stops) stop()
  }
}

/** What sounds in the mix of a compound, in the time of that mix. */
const insideMix = new WeakMap<AudioBuffer, Voice[]>()
const whole: Voice[] = [{ start: 0, end: Infinity, speed: 1, place: [] }]
/** Everything that sounds, also inside compounds. */
export const voices = (sources: PreparedAudio[]): Voice[] =>
  sources.flatMap((source) => {
    const speed = speedOf(source), end = soundEnd(source)
    const at = (time: number) => source.start + (time - Math.max(0, finite(source.offset, 0))) / speed
    return (insideMix.get(source.buffer) ?? whole)
      .map((voice) => ({
        start: Math.max(source.start, at(voice.start)),
        end: Math.min(end, at(voice.end)),
        speed: voice.speed * speed,
        place: [source.place, ...voice.place],
        music: source.music || voice.music,
      }))
      .filter((voice) => voice.end > voice.start)
  })

/**
 * Renders the sound for the speech model up to a time of the timeline, each stretch at its original speed.
 * The speeds change before rendering, because a finished 16 kHz sound has already lost its high tones.
 */
export function renderNatural(sources: PreparedAudio[], table: Stretch[], channels: number, contextRate: number, end: number) {
  const context = new OfflineAudioContext(channels, Math.ceil(toNatural(table, end) * contextRate), contextRate)
  for (const [i, { start, natural, speed }] of table.entries()) {
    const until = Math.min(end, table[i + 1]?.start ?? end)
    const parts = sources
      .filter((source) => source.start < until && source.end > start)
      .map((source) => ({
        ...source,
        start: source.start * speed,
        end: source.end * speed,
        by: speed,
        mix: source.mix && { ...source.mix, fadeIn: finite(source.mix.fadeIn, 0) * speed, fadeOut: finite(source.mix.fadeOut, 0) * speed },
        // What goes on over a border continues between two samples, so that nothing clicks.
        exact: source.exact || (i > 0 && source.start < start),
      }))
    scheduleAudio(context, context.destination, parts, natural, start * speed, until * speed)
  }
  return context.startRendering()
}

export async function mixdown(p: Project, report?: Report, lead = 0): Promise<AudioBuffer | null> {
  if (!Number.isFinite(p.duration) || p.duration <= 0) return null
  const sources = await prepareAudio(p, report, lead)
  if (!sources.length) return null
  const context = new OfflineAudioContext(2, Math.ceil((lead + p.duration) * sampleRate), sampleRate)
  scheduleAudio(context, context.destination, sources, lead, 0, p.duration)
  const mix = await context.startRendering()
  insideMix.set(mix, voices(sources).map((voice) => ({ ...voice, start: voice.start + lead, end: voice.end + lead })))
  return mix
}

export function encodeWav(buffer: AudioBuffer): ArrayBuffer {
  const channels = Array.from({ length: buffer.numberOfChannels }, (_, channel) =>
    buffer.getChannelData(channel),
  )
  const stride = 2 * channels.length
  const dataBytes = buffer.length * stride
  const bytes = new ArrayBuffer(44 + dataBytes)
  const view = new DataView(bytes)
  const fourcc = (offset: number, value: string) => {
    for (let i = 0; i < value.length; i++) view.setUint8(offset + i, value.charCodeAt(i))
  }
  fourcc(0, 'RIFF')
  view.setUint32(4, 36 + dataBytes, true)
  fourcc(8, 'WAVE')
  fourcc(12, 'fmt ')
  view.setUint32(16, 16, true)
  view.setUint16(20, 1, true)
  view.setUint16(22, channels.length, true)
  view.setUint32(24, buffer.sampleRate, true)
  view.setUint32(28, buffer.sampleRate * stride, true)
  view.setUint16(32, stride, true)
  view.setUint16(34, 16, true)
  fourcc(36, 'data')
  view.setUint32(40, dataBytes, true)
  for (let frame = 0; frame < buffer.length; frame++) {
    for (let channel = 0; channel < channels.length; channel++) {
      const value = between(channels[channel][frame], -1, 1)
      view.setInt16(44 + frame * stride + 2 * channel, Math.round(value * (value < 0 ? 32768 : 32767)), true)
    }
  }
  return bytes
}

export function downloadWav(buffer: AudioBuffer, name: string): void {
  const url = URL.createObjectURL(new Blob([encodeWav(buffer)], { type: 'audio/wav' }))
  const link = document.createElement('a')
  link.href = url
  const filename = name.trim() || 'MattCut'
  link.download = /\.wav$/i.test(filename) ? filename : filename + '.wav'
  document.body.append(link)
  link.click()
  link.remove()
  window.setTimeout(() => URL.revokeObjectURL(url), 2000)
}
