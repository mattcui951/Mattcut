import {
  ALL_FORMATS,
  CanvasSink,
  Input,
  UrlSource,
  type InputVideoTrack,
  type WrappedCanvas,
} from 'mediabunny'
import type { Clip } from './model'
import { disposeVideo, loopTime, videoElement, type Layer, type Picture } from './render-composition'

type ReadVideo = { frame: (time: number) => Promise<Picture>; dispose: () => void }
type VideoTrack = { track: InputVideoTrack; firstTimestamp: number }

export class MediaReadError extends Error {
  constructor(clip: Clip, cause: unknown) {
    super(`Could not read “${clip.name}”. Try reimporting it as an MP4, WebM, JPEG, or PNG.`, { cause })
  }
}

export async function abortable<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  let abort: () => void = () => undefined
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        abort = () => reject(signal.reason)
        if (signal.aborted) abort()
        else signal.addEventListener('abort', abort, { once: true })
      }),
    ])
  } finally {
    signal.removeEventListener('abort', abort)
  }
}

function readImage(clip: Clip, signal: AbortSignal): Promise<HTMLImageElement> {
  const image = new Image()
  image.crossOrigin = 'anonymous'
  image.decoding = 'async'
  image.src = clip.url
  return abortable(image.decode(), signal).then(
    () => image,
    (error) => {
      image.removeAttribute('src')
      throw error
    },
  )
}

function waitForVideo(video: HTMLVideoElement, ready: () => boolean, signal: AbortSignal): Promise<void> {
  if (video.error) return Promise.reject(new Error(video.error.message))
  if (ready()) return Promise.resolve()
  return new Promise<void>((resolve, reject) => {
    const events = ['loadedmetadata', 'loadeddata', 'canplay', 'seeked']
    const finish = (error?: unknown) => {
      window.clearTimeout(timeout)
      for (const event of events) video.removeEventListener(event, onReady)
      video.removeEventListener('error', onError)
      signal.removeEventListener('abort', onAbort)
      if (error === undefined) resolve()
      else reject(error)
    }
    const onReady = () => {
      if (ready()) finish()
    }
    const onError = () => finish(new Error(video.error?.message || 'Video could not be decoded.'))
    const onAbort = () => finish(signal.reason)
    const timeout = window.setTimeout(
      () => finish(new Error('Timed out while seeking the source video.')),
      12_000,
    )
    for (const event of events) video.addEventListener(event, onReady)
    video.addEventListener('error', onError, { once: true })
    if (signal.aborted) onAbort()
    else signal.addEventListener('abort', onAbort, { once: true })
  })
}

function nativeVideo(clip: Clip, signal: AbortSignal): ReadVideo {
  const video = videoElement()
  video.src = clip.url
  return {
    async frame(time) {
      await waitForVideo(video, () => video.readyState >= HTMLMediaElement.HAVE_METADATA, signal)
      const target = loopTime(time, video.duration)
      if (Math.abs(video.currentTime - target) > 0.0001) video.currentTime = target
      await waitForVideo(
        video,
        () => !video.seeking && video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA,
        signal,
      )
      return video
    },
    dispose: () => disposeVideo(video),
  }
}

export class OfflineMedia {
  private readonly images = new Map<string, Promise<HTMLImageElement>>()
  private readonly inputs = new Map<string, { input: Input; info: Promise<VideoTrack | null> }>()
  private readonly videos = new Map<string, ReadVideo>()

  constructor(
    private readonly videoTimes: Map<string, number[]>,
    private readonly signal: AbortSignal,
  ) {}

  private track(clip: Clip): Promise<VideoTrack | null> {
    const existing = this.inputs.get(clip.id)
    if (existing) return existing.info
    const input = new Input({
      formats: ALL_FORMATS,
      source: new UrlSource(new URL(clip.url, document.baseURI), {
        maxCacheSize: 4 * 1024 * 1024,
        getRetryDelay: (retries) => (retries < 1 ? 0.1 : null),
      }),
    })
    const info = (async () => {
      const track = await input.getPrimaryVideoTrack()
      if (!track || !(await track.canDecode())) return null
      return { track, firstTimestamp: await track.getFirstTimestamp() }
    })().catch(() => null)
    this.inputs.set(clip.id, { input, info })
    return info
  }

  private video(layer: Layer): ReadVideo {
    const { clip, segment } = layer
    const existing = this.videos.get(segment.id)
    if (existing) return existing
    let frames: AsyncGenerator<WrappedCanvas | null, void, unknown> | undefined
    let fallback: ReadVideo | undefined
    const reader: ReadVideo = {
      frame: async (time) => {
        if (!fallback && !frames) {
          const videoTrack = await abortable(this.track(clip), this.signal)
          if (videoTrack) {
            const { track, firstTimestamp } = videoTrack
            const timestamps = this.videoTimes.get(segment.id) ?? []
            const sink = new CanvasSink(track, { poolSize: 1, alpha: true })
            frames = sink.canvasesAtTimestamps(
              timestamps.map((value) => Math.max(firstTimestamp, loopTime(value, clip.duration))),
            )
          }
        }
        if (frames) {
          try {
            const result = await abortable(frames.next(), this.signal)
            if (result.value) return result.value.canvas
          } catch {
            this.signal.throwIfAborted()
          }
          void frames.return().catch(() => undefined)
          frames = undefined
        }
        fallback ??= nativeVideo(clip, this.signal)
        return fallback.frame(time)
      },
      dispose: () => {
        void frames?.return().catch(() => undefined)
        fallback?.dispose()
      },
    }
    this.videos.set(segment.id, reader)
    return reader
  }

  async get(layer: Layer | undefined): Promise<Picture | undefined> {
    if (!layer) return undefined
    const { clip } = layer
    try {
      this.signal.throwIfAborted()
      if (clip.kind === 'video') return await this.video(layer).frame(layer.time)
      let image = this.images.get(clip.id)
      if (!image) {
        image = readImage(clip, this.signal)
        this.images.set(clip.id, image)
      }
      return await image
    } catch (error) {
      this.signal.throwIfAborted()
      throw new MediaReadError(clip, error)
    }
  }

  releaseSegment(segmentId: string): void {
    this.videos.get(segmentId)?.dispose()
    this.videos.delete(segmentId)
  }

  releaseClip(clipId: string): void {
    this.inputs.get(clipId)?.input.dispose()
    this.inputs.delete(clipId)
    void this.images.get(clipId)?.then(
      (image) => image.removeAttribute('src'),
      () => undefined,
    )
    this.images.delete(clipId)
  }

  dispose(): void {
    for (const id of this.videos.keys()) this.releaseSegment(id)
    for (const id of this.inputs.keys()) this.releaseClip(id)
    for (const id of this.images.keys()) this.releaseClip(id)
  }
}
