import {
  AudioSample,
  AudioSampleSource,
  BufferTarget,
  CanvasSource,
  MovOutputFormat,
  Mp4OutputFormat,
  Output,
  Quality,
  StreamTarget,
  WebMOutputFormat,
  canEncodeAudio,
  canEncodeVideo,
} from 'mediabunny'
import {
  defaultVideoBitrate,
  encoders,
  exportDimensions,
  resolutions,
  type EncoderChoice,
  type Resolution,
  type Scene,
} from './model'
import type { ExportOptions, VideoFormat } from './render'
import { Compositor } from './compositor'
import { ExportError, openExportFile } from './export-file'
import { Composition } from './render-composition'
import { abortable, NeedsMainThread, OfflineMedia, type Readers } from './render-media'

/** Decoded sound as plain arrays, so that it can be handed to a worker. */
export type Sound = { sampleRate: number; length: number; channels: Float32Array[] }
/** What differs between the export worker and the main thread. Without an id the result stays in memory. */
export type Surroundings = { canvas: HTMLCanvasElement | OffscreenCanvas; readers: Readers; id?: string }

const FRAME_RATES = [24, 25, 30, 60]
const AUDIO_RATE = 48_000
const AUDIO_BITRATE = 160_000
const AUDIO_QUALITY = new Quality({ bitrate: AUDIO_BITRATE })
const MP4 = { format: Mp4OutputFormat, video: 'avc', audio: 'aac' } as const
const WEBM = { format: WebMOutputFormat, video: 'vp9', audio: 'opus' } as const
const WEBM_VP8 = { ...WEBM, video: 'vp8' } as const
const MOV = { format: MovOutputFormat, video: 'avc', audio: 'aac' } as const
const PROFILES = {
  auto: [MP4, WEBM, WEBM_VP8],
  mp4: [MP4],
  webm: [WEBM, WEBM_VP8],
  mov: [MOV, { ...MOV, audio: 'pcm-s16' }],
} as const
type Encoder = (typeof PROFILES)[keyof typeof PROFILES][number]

/** The sizes that no encoder of this browser can do in the format. */
export async function unsupportedSizes(ratio: Scene['ratio'], fps: number, format: VideoFormat | 'auto') {
  const supported = await Promise.all(
    resolutions.map(async (size) => {
      const quality = new Quality({ bitrate: defaultVideoBitrate(size) })
      const options = { ...exportDimensions(ratio, size), quality, frameRate: fps }
      const checks = PROFILES[format].map(({ video }) => canEncodeVideo(video, options).catch(() => false))
      return (await Promise.all(checks)).some(Boolean)
    }),
  )
  return resolutions.filter((_size, index) => !supported[index])
}

function renderPlan(composition: Composition, frameCount: number, fps: number) {
  const videoTimes = new Map<string, number[]>()
  const lastSegmentFrame = new Map<string, number>()
  const lastClipFrame = new Map<string, number>()
  for (let index = 0; index < frameCount; index++) {
    const { current, previous, overlays } = composition.frame(index / fps)
    for (const layer of [current, previous, ...overlays]) {
      if (!layer) continue
      const { segment, clip } = layer
      lastClipFrame.set(clip.id, index)
      if (clip.kind !== 'video') continue
      const times = videoTimes.get(segment.id)
      if (times) times.push(layer.time)
      else videoTimes.set(segment.id, [layer.time])
      lastSegmentFrame.set(segment.id, index)
    }
  }
  return { videoTimes, lastSegmentFrame, lastClipFrame }
}

function audioSample({ channels, sampleRate }: Sound, start: number, end: number): AudioSample {
  const length = end - start
  const data = new Float32Array(length * channels.length)
  channels.forEach((channel, index) => data.set(channel.subarray(start, end), index * length))
  return new AudioSample({
    data,
    format: 'f32-planar',
    numberOfChannels: channels.length,
    sampleRate,
    timestamp: start / sampleRate,
  })
}

async function encode(
  encoder: Encoder,
  compositor: Compositor,
  { canvas, readers, id }: Surroundings,
  composition: Composition,
  frameCount: number,
  fps: number,
  plan: ReturnType<typeof renderPlan>,
  track: Sound | null,
  audioLength: number,
  videoQuality: Quality,
  hardwareAcceleration: EncoderChoice,
  expectedBytes: number,
  onProgress: (fraction: number) => void,
  signal: AbortSignal,
) {
  const local = new AbortController()
  const active = AbortSignal.any([signal, local.signal])
  const media = new OfflineMedia(plan.videoTimes, active, readers)
  const file = id && (await openExportFile(id, new encoder.format().fileExtension, expectedBytes))
  // Leaves room for the index at the start, so that the file plays before it is fully loaded.
  const reserve = !!file && encoder.format !== WebMOutputFormat
  const memory = new BufferTarget()
  const output = new Output({
    format: new encoder.format(reserve ? { fastStart: 'reserve' } : {}),
    target: file ? new StreamTarget(file.writable, { chunked: true }) : memory,
  })
  let videoBytes = 0
  const video = new CanvasSource(canvas, {
    codec: encoder.video,
    quality: videoQuality,
    hardwareAcceleration,
    onEncodedPacket: (packet) => {
      videoBytes += packet.data.byteLength
    },
  })
  const audio =
    track && audioLength > 0
      ? new AudioSampleSource({
          codec: encoder.audio,
          quality: AUDIO_QUALITY,
          transform: { numberOfChannels: Math.min(track.channels.length, 2), sampleRate: AUDIO_RATE },
        })
      : null
  output.addVideoTrack(video, { frameRate: fps, maximumPacketCount: reserve ? frameCount : undefined })
  // Mediabunny's advice: at most one packet per 10 ms of sound, plus a third.
  const audioPackets = track && Math.ceil((audioLength / track.sampleRate) * 100 * 1.33) + 10
  if (audio) output.addAudioTrack(audio, { maximumPacketCount: reserve ? audioPackets! : undefined })

  let audioCursor = 0
  let finished = false
  try {
    await abortable(output.start(), active)
    for (let index = 0; index < frameCount; index++) {
      active.throwIfAborted()
      const time = index / fps
      if (track && audio && audioCursor < audioLength && audioCursor / track.sampleRate < (index + 1) / fps) {
        const audioEnd = Math.min(audioLength, audioCursor + Math.round(track.sampleRate / 2))
        const sample = audioSample(track, audioCursor, audioEnd)
        try {
          await abortable(audio.add(sample), active)
        } finally {
          sample.close()
        }
        audioCursor = audioEnd
        if (audioCursor === audioLength) audio.close()
      }

      const frame = composition.frame(time)
      const layers = [frame.current, frame.previous, ...frame.overlays]
      const [current, previous, ...overlays] = await Promise.all(layers.map((layer) => media.get(layer)))
      try {
        compositor.paint(frame, current, previous, overlays)
      } catch (error) {
        throw new ExportError(error instanceof Error ? error.message : String(error))
      }
      if (compositor.lost) throw new ExportError('The graphics card was reset during export. Try again.')
      await abortable(video.add(time, 1 / fps), active)

      for (const layer of layers) {
        if (!layer) continue
        if (plan.lastSegmentFrame.get(layer.segment.id) === index) media.releaseSegment(layer.segment.id)
        if (plan.lastClipFrame.get(layer.clip.id) === index) media.releaseClip(layer.clip.id)
      }
      if (index % 5 === 0) onProgress(((index + 1) / frameCount) * 0.97)
      if (index % 20 === 0) await new Promise<void>((resolve) => setTimeout(resolve, 0))
    }

    video.close()
    onProgress(0.97)
    await abortable(output.finalize(), active)
    active.throwIfAborted()
    const type = output.format.mimeType
    const blob = file ? await file.finish(type) : new Blob(memory.buffer ? [memory.buffer] : [], { type })
    if (!blob.size) throw new Error('The video encoder returned an empty file.')
    finished = true
    return {
      blob,
      videoBitrate: (videoBytes * 8 * fps) / frameCount,
    }
  } finally {
    local.abort()
    media.dispose()
    if (output.state !== 'finalized') await output.cancel().catch(() => undefined)
    if (file && !finished) await file.remove()
  }
}

export async function renderExport(
  scene: Scene,
  audio: Sound | null,
  height: Resolution,
  onProgress: (fraction: number) => void,
  signal: AbortSignal,
  { format = 'auto', bitrate = defaultVideoBitrate(height), encoder: acceleration = 'no-preference', onVideoBitrate }: ExportOptions,
  surroundings: Surroundings,
): Promise<Blob> {
  signal.throwIfAborted()
  if (!Number.isInteger(bitrate) || bitrate < 100_000 || bitrate > 100_000_000)
    throw new Error('Enter a target bitrate from 100 to 100,000 kbps.')
  const composition = new Composition(scene)
  if (
    !Number.isFinite(scene.duration) ||
    scene.duration <= 0 ||
    !(composition.shots.length || composition.overlays.length || scene.texts?.length)
  ) {
    throw new Error('Add at least one clip or title to the timeline before exporting.')
  }

  const { width, height: outputHeight } = exportDimensions(scene.ratio, height)
  const { canvas } = surroundings
  canvas.width = width
  canvas.height = outputHeight
  if (composition.backdrop) {
    await abortable(composition.backdrop.ready, signal)
    if (!composition.backdrop.picture && typeof document === 'undefined') throw new NeedsMainThread()
  }

  const fps = scene.fps && FRAME_RATES.includes(scene.fps) ? scene.fps : 30
  const frameCount = Math.ceil(scene.duration * fps)
  const audioLength = audio ? Math.min(audio.length, Math.round(scene.duration * audio.sampleRate)) : 0
  const videoQuality = new Quality({ bitrate })
  const expectedBytes = (((bitrate + (audioLength ? AUDIO_BITRATE : 0)) * scene.duration) / 8) * 1.1
  const plan = renderPlan(composition, frameCount, fps)
  let progress = 0
  const report = (value: number) => {
    if (value <= progress) return
    progress = value
    onProgress(value)
  }

  let compositor: Compositor
  try {
    compositor = new Compositor(canvas)
  } catch (error) {
    // Some browsers offer WebGL 2 on the page only.
    throw typeof document === 'undefined' ? new NeedsMainThread() : error
  }

  onProgress(0)
  let encodeError: unknown
  try {
    for (const encoder of PROFILES[format]) {
      const canEncode = await abortable(
        Promise.all([
          canEncodeVideo(encoder.video, {
            width,
            height: outputHeight,
            quality: videoQuality,
            frameRate: fps,
            hardwareAcceleration: acceleration,
          }),
          audio && audioLength > 0
            ? canEncodeAudio(encoder.audio, {
                numberOfChannels: Math.min(audio.channels.length, 2),
                sampleRate: AUDIO_RATE,
                quality: AUDIO_QUALITY,
              })
            : Promise.resolve(true),
        ])
          .then((supported) => supported.every(Boolean))
          .catch(() => false),
        signal,
      )
      if (!canEncode) continue

      try {
        const result = await encode(
          encoder,
          compositor,
          surroundings,
          composition,
          frameCount,
          fps,
          plan,
          audio,
          audioLength,
          videoQuality,
          acceleration,
          expectedBytes,
          report,
          signal,
        )
        onVideoBitrate?.(result.videoBitrate)
        report(1)
        return result.blob
      } catch (error) {
        signal.throwIfAborted()
        if (error instanceof ExportError) throw error
        encodeError = error
      }
    }
  } finally {
    compositor.dispose()
    // Browsers keep few graphics contexts. Give this one back now instead of at the next cleanup.
    canvas.getContext('webgl2')?.getExtension('WEBGL_lose_context')?.loseContext()
  }

  const detail = encodeError instanceof Error ? ` ${encodeError.message}` : ''
  const selection = format === 'auto' ? 'Video' : format.toUpperCase()
  const choice = acceleration === 'no-preference' ? '' : ` with the encoder set to ${encoders[acceleration]}`
  throw new Error(
    `${selection} export is unavailable at ${width} × ${outputHeight}, ${fps} fps and ${bitrate / 1000} kbps${choice}. Try a different export setting or browser.${detail}`,
  )
}
