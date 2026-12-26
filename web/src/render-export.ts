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
  frameAt,
  frameRate,
  resolutions,
  type EncoderChoice,
  type Resolution,
  type Scene,
} from './model'
import type { ExportOptions, VideoFormat } from './render'
import { Compositor } from './compositor'
import { ExportError, type ExportFile } from './export-file'
import { keyFrameInterval } from './make-copy'
import { Composition, mediaLayers, type Layer } from './render-composition'
import { abortable, NeedsMainThread, OfflineMedia, type Readers } from './render-media'

/** Decoded sound as plain arrays, so that it can be handed to a worker. */
export type Sound = { sampleRate: number; length: number; channels: Float32Array[] }
/** What differs between the export worker and the main thread. */
export type Surroundings = {
  canvas: HTMLCanvasElement | OffscreenCanvas
  readers: Readers
  /** Opens the file for the result, which otherwise stays in memory. */
  open?: (extension: string, bytes: number) => Promise<ExportFile | undefined>
  /** Runs before each frame, and can make it wait. */
  turn?: () => Promise<void>
}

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
  part: [MP4, WEBM_VP8],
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

function renderPlan(composition: Composition, first: number, end: number, fps: number) {
  const videoTimes = new Map<string, number[]>()
  const lastReaderFrame = new Map<string, number>()
  const lastClipFrame = new Map<string, number>()
  for (let index = first; index < end; index++) {
    for (const { key, clip, time } of mediaLayers(composition.frame(index / fps))) {
      lastClipFrame.set(clip.id, index)
      if (clip.kind !== 'video') continue
      const times = videoTimes.get(key)
      if (times) times.push(time)
      else videoTimes.set(key, [time])
      lastReaderFrame.set(key, index)
    }
  }
  return { videoTimes, lastReaderFrame, lastClipFrame }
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

/** Reads what a time of the project shows and draws it. Gives the layers that were read. */
async function draw(compositor: Compositor, composition: Composition, media: OfflineMedia, time: number): Promise<Layer[]> {
  const frame = composition.frame(time)
  const layers = mediaLayers(frame)
  const read = await Promise.all(layers.map((layer) => media.get(layer)))
  const pictures = new Map(layers.map((layer, i) => [layer, read[i]]))
  const pictureOf = (layer: Layer | undefined) => layer && pictures.get(layer)
  try {
    compositor.paint(frame, pictureOf(frame.current), pictureOf(frame.previous), frame.overlays.map(pictureOf), pictureOf)
  } catch (error) {
    throw new ExportError(error instanceof Error ? error.message : String(error))
  }
  if (compositor.lost) throw new ExportError('The graphics card was reset during export. Try again.')
  return layers
}

/** Gives the canvas the size of the export, and waits for the picture behind the video. */
async function prepareCanvas(composition: Composition, canvas: Surroundings['canvas'], { width, height }: { width: number; height: number }, signal: AbortSignal) {
  canvas.width = width
  canvas.height = height
  if (composition.backdrop) {
    await abortable(composition.backdrop.ready, signal)
    if (!composition.backdrop.picture && typeof document === 'undefined') throw new NeedsMainThread()
  }
}
function startCompositor(canvas: Surroundings['canvas']): Compositor {
  try {
    return new Compositor(canvas)
  } catch (error) {
    // Some browsers offer WebGL 2 on the page only.
    throw typeof document === 'undefined' ? new NeedsMainThread('Could not complete this action.') : error
  }
}
function endCompositor(compositor: Compositor, canvas: Surroundings['canvas']) {
  compositor.dispose()
  // Browsers keep few graphics contexts. Give this one back now instead of at the next cleanup.
  canvas.getContext('webgl2')?.getExtension('WEBGL_lose_context')?.loseContext()
}

export type PictureType = 'image/png' | 'image/jpeg'
/** The picture that an export of this height has at a time. */
export async function renderPicture(scene: Scene, height: Resolution, time: number, type: PictureType, signal: AbortSignal, { canvas, readers }: Surroundings): Promise<Blob> {
  const composition = new Composition(scene), fps = frameRate(scene), index = frameAt(scene, time)
  await prepareCanvas(composition, canvas, exportDimensions(scene.ratio, height), signal)
  const media = new OfflineMedia(renderPlan(composition, index, index + 1, fps).videoTimes, signal, readers)
  try {
    const compositor = startCompositor(canvas)
    try {
      await draw(compositor, composition, media, index / fps)
      const options = { type, quality: 0.92 }
      if ('convertToBlob' in canvas) return await canvas.convertToBlob(options)
      return await new Promise((done, failed) => canvas.toBlob((blob) => (blob ? done(blob) : failed(Error('The picture could not be made.'))), options.type, options.quality))
    } finally {
      endCompositor(compositor, canvas)
    }
  } finally {
    media.dispose()
  }
}

async function encode(
  encoder: Encoder,
  compositor: Compositor,
  { canvas, readers, open, turn }: Surroundings,
  composition: Composition,
  [first, end]: [first: number, end: number],
  keyFrames: number | undefined,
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
  const frameCount = end - first
  const local = new AbortController()
  const active = AbortSignal.any([signal, local.signal])
  const media = new OfflineMedia(plan.videoTimes, active, readers)
  const file = await open?.(new encoder.format().fileExtension, expectedBytes)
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
    keyFrameInterval: keyFrames,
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
    for (let index = first; index < end; index++) {
      await turn?.()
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

      const layers = await draw(compositor, composition, media, time)
      await abortable(video.add((index - first) / fps, 1 / fps), active)

      for (const layer of layers) {
        if (plan.lastReaderFrame.get(layer.key) === index) media.releaseVideo(layer.key)
        if (plan.lastClipFrame.get(layer.clip.id) === index) media.releaseClip(layer.clip.id)
      }
      if (index % 5 === 0) onProgress(((index - first + 1) / frameCount) * 0.97)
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
  { format = 'auto', bitrate = defaultVideoBitrate(height), encoder: acceleration = 'no-preference', frames, onVideoBitrate }: ExportOptions,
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

  const size = exportDimensions(scene.ratio, height), { width, height: outputHeight } = size
  const { canvas } = surroundings
  await prepareCanvas(composition, canvas, size, signal)

  const fps = frameRate(scene)
  const frameCount = Math.ceil(scene.duration * fps)
  const range: [number, number] = frames ? [frames[0], Math.min(frames[1], frameCount)] : [0, frameCount]
  const audioLength = audio ? Math.min(audio.length, Math.round(scene.duration * audio.sampleRate)) : 0
  const videoQuality = new Quality({ bitrate })
  const seconds = frames ? (range[1] - range[0]) / fps : scene.duration
  const expectedBytes = (((bitrate + (audioLength ? AUDIO_BITRATE : 0)) * seconds) / 8) * 1.1
  const plan = renderPlan(composition, ...range, fps)
  let progress = 0
  const report = (value: number) => {
    if (value <= progress) return
    progress = value
    onProgress(value)
  }

  const compositor = startCompositor(canvas)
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
          range,
          format === 'part' ? keyFrameInterval : undefined,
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
        if (error instanceof ExportError) {
          if (typeof error.cause === 'string' && encodeError) error.cause += ` Before that: ${encodeError instanceof Error ? encodeError.message : String(encodeError)}`
          throw error
        }
        encodeError = error
      }
    }
  } finally {
    endCompositor(compositor, canvas)
  }

  const detail = encodeError instanceof Error ? ` ${encodeError.message}` : ''
  const selection = format === 'auto' || format === 'part' ? 'Video' : format.toUpperCase()
  const choice = acceleration === 'no-preference' ? '' : ` with the encoder set to ${encoders[acceleration]}`
  throw new Error(
    `${selection} export is unavailable at ${width} × ${outputHeight}, ${fps} fps and ${bitrate / 1000} kbps${choice}. Try a different export setting or browser.${detail}`,
  )
}
