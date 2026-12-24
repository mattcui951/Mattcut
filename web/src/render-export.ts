import {
  AudioSample,
  AudioSampleSource,
  BufferTarget,
  CanvasSource,
  MovOutputFormat,
  Mp4OutputFormat,
  Output,
  Quality,
  WebMOutputFormat,
  canEncodeAudio,
  canEncodeVideo,
} from 'mediabunny'
import { defaultVideoBitrate, exportDimensions, type Resolution, type Scene } from './model'
import type { ExportOptions } from './render'
import { Composition, paint } from './render-composition'
import { abortable, MediaReadError, OfflineMedia } from './render-media'

const FRAME_RATES = [24, 25, 30, 60]
const AUDIO_RATE = 48_000
const AUDIO_QUALITY = new Quality({ bitrate: 160_000 })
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

function audioSample(buffer: AudioBuffer, start: number, end: number): AudioSample {
  const length = end - start
  const data = new Float32Array(length * buffer.numberOfChannels)
  for (let channel = 0; channel < buffer.numberOfChannels; channel++) {
    data.set(buffer.getChannelData(channel).subarray(start, end), channel * length)
  }
  return new AudioSample({
    data,
    format: 'f32-planar',
    numberOfChannels: buffer.numberOfChannels,
    sampleRate: buffer.sampleRate,
    timestamp: start / buffer.sampleRate,
  })
}

async function encode(
  encoder: Encoder,
  context: CanvasRenderingContext2D,
  composition: Composition,
  frameCount: number,
  fps: number,
  plan: ReturnType<typeof renderPlan>,
  track: AudioBuffer | null,
  audioLength: number,
  videoQuality: Quality,
  onProgress: (fraction: number) => void,
  signal: AbortSignal,
) {
  const local = new AbortController()
  const active = AbortSignal.any([signal, local.signal])
  const media = new OfflineMedia(plan.videoTimes, active)
  const target = new BufferTarget()
  const output = new Output({ format: new encoder.format(), target })
  let videoBytes = 0
  const video = new CanvasSource(context.canvas, {
    codec: encoder.video,
    quality: videoQuality,
    onEncodedPacket: (packet) => {
      videoBytes += packet.data.byteLength
    },
  })
  const audio =
    track && audioLength > 0
      ? new AudioSampleSource({
          codec: encoder.audio,
          quality: AUDIO_QUALITY,
          transform: { numberOfChannels: Math.min(track.numberOfChannels, 2), sampleRate: AUDIO_RATE },
        })
      : null
  output.addVideoTrack(video, { frameRate: fps })
  if (audio) output.addAudioTrack(audio)

  let audioCursor = 0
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
      paint(context, frame, current, previous, overlays)
      await abortable(video.add(time, 1 / fps), active)

      for (const layer of layers) {
        if (!layer) continue
        if (plan.lastSegmentFrame.get(layer.segment.id) === index) media.releaseSegment(layer.segment.id)
        if (plan.lastClipFrame.get(layer.clip.id) === index) media.releaseClip(layer.clip.id)
      }
      if (index % 5 === 0) onProgress(((index + 1) / frameCount) * 0.97)
      if (index % 20 === 0) await new Promise<void>((resolve) => window.setTimeout(resolve, 0))
    }

    video.close()
    onProgress(0.97)
    await abortable(output.finalize(), active)
    active.throwIfAborted()
    if (!target.buffer?.byteLength) throw new Error('The video encoder returned an empty file.')
    return {
      blob: new Blob([target.buffer], { type: output.format.mimeType }),
      videoBitrate: (videoBytes * 8 * fps) / frameCount,
    }
  } finally {
    local.abort()
    media.dispose()
    if (output.state !== 'finalized') await output.cancel().catch(() => undefined)
  }
}

export async function renderExport(
  scene: Scene,
  audio: AudioBuffer | null,
  height: Resolution,
  onProgress: (fraction: number) => void,
  signal: AbortSignal,
  { format = 'auto', bitrate = defaultVideoBitrate(height), onVideoBitrate }: ExportOptions = {},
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
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = outputHeight
  const context = canvas.getContext('2d', { alpha: false })
  if (!context) throw new Error('This browser could not create a video export canvas.')
  if (composition.backdrop) await abortable(composition.backdrop.ready, signal)

  const fps = scene.fps && FRAME_RATES.includes(scene.fps) ? scene.fps : 30
  const frameCount = Math.ceil(scene.duration * fps)
  const audioLength = audio ? Math.min(audio.length, Math.round(scene.duration * audio.sampleRate)) : 0
  const videoQuality = new Quality({ bitrate })
  const plan = renderPlan(composition, frameCount, fps)
  let progress = 0
  const report = (value: number) => {
    if (value <= progress) return
    progress = value
    onProgress(value)
  }

  onProgress(0)
  let encodeError: unknown
  for (const encoder of PROFILES[format]) {
    const canEncode = await abortable(
      Promise.all([
        canEncodeVideo(encoder.video, { width, height: outputHeight, quality: videoQuality, frameRate: fps }),
        audio && audioLength > 0
          ? canEncodeAudio(encoder.audio, {
              numberOfChannels: Math.min(audio.numberOfChannels, 2),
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
        context,
        composition,
        frameCount,
        fps,
        plan,
        audio,
        audioLength,
        videoQuality,
        report,
        signal,
      )
      onVideoBitrate?.(result.videoBitrate)
      report(1)
      return result.blob
    } catch (error) {
      signal.throwIfAborted()
      if (error instanceof MediaReadError) throw error
      encodeError = error
    }
  }

  const detail = encodeError instanceof Error ? ` ${encodeError.message}` : ''
  const selection = format === 'auto' ? 'Video' : format.toUpperCase()
  throw new Error(
    `${selection} export is unavailable at ${width} × ${outputHeight}, ${fps} fps and ${bitrate / 1000} kbps. Try a different export setting or browser.${detail}`,
  )
}
