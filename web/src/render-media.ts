import {
  ALL_FORMATS,
  CanvasSink,
  Input,
  UrlSource,
  type InputVideoTrack,
  type WrappedCanvas,
} from 'mediabunny'
import { ExportError } from './export-file'
import type { Clip } from './model'
import { loopTime, type HeldPicture, type Layer, type Picture as AnyPicture } from './render-composition'

type Picture = Exclude<AnyPicture, HeldPicture>
type Source = Pick<Layer, 'clip' | 'time' | 'key'>

export type ReadVideo = { frame: (time: number) => Promise<Picture>; dispose: () => void }
export type ReadImage = { picture: Picture; close: () => void }
/** How to read images, and videos that Mediabunny cannot decode. The page and the worker each have their own way. */
export type Readers = {
  image: (clip: Clip, signal: AbortSignal) => Promise<ReadImage>
  video: (clip: Clip, signal: AbortSignal) => ReadVideo
}
type VideoTrack = { track: InputVideoTrack; firstTimestamp: number }

/** The worker cannot read a source or draw. The page starts the export again on the main thread. */
export class NeedsMainThread extends ExportError {}

export class MediaReadError extends ExportError {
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

/** The picture track of a file with the colours that browsers assume for it, or nothing where it cannot be decoded. */
export async function readableTrack(input: Input): Promise<InputVideoTrack | null> {
  const track = await input.getPrimaryVideoTrack()
  if (!track || !(await track.canDecode())) return null
  // Small videos often carry no colour details. Browsers then play those below 720 lines as Rec. 601 while
  // Mediabunny assumes Rec. 709, and the export would not match the preview.
  const config = await track.getDecoderConfig()
  if (config && config.colorSpace?.matrix == null && (await track.getCodedHeight()) < 720) {
    const sd = 'smpte170m'
    config.colorSpace = Object.assign(config.colorSpace ?? {}, { matrix: sd, primaries: sd, transfer: sd, fullRange: false } as const)
  }
  return track
}

/** Reads a picture in a worker, which has no image elements. */
export async function readBitmap(clip: Clip, signal: AbortSignal): Promise<ReadImage> {
  const response = await fetch(clip.url, { signal })
  if (!response.ok) throw new Error(`Status ${response.status}`)
  // The compositor takes bitmaps as they are, with colour already multiplied by transparency.
  const picture = await abortable(createImageBitmap(await response.blob(), { premultiplyAlpha: 'premultiply' }), signal)
  return { picture, close: () => picture.close() }
}

export class OfflineMedia {
  private readonly images = new Map<string, Promise<ReadImage>>()
  private readonly inputs = new Map<string, { input: Input; info: Promise<VideoTrack | null> }>()
  private readonly videos = new Map<string, ReadVideo>()

  constructor(
    private readonly videoTimes: Map<string, number[]>,
    private readonly signal: AbortSignal,
    private readonly readers: Readers,
  ) {}

  private track(clip: Clip): Promise<VideoTrack | null> {
    const existing = this.inputs.get(clip.id)
    if (existing) return existing.info
    const input = new Input({
      formats: ALL_FORMATS,
      source: new UrlSource(clip.url, {
        maxCacheSize: 4 * 1024 * 1024,
        getRetryDelay: (retries) => (retries < 1 ? 0.1 : null),
      }),
    })
    const info = (async () => {
      const track = await readableTrack(input)
      return track && { track, firstTimestamp: await track.getFirstTimestamp() }
    })().catch(() => null)
    this.inputs.set(clip.id, { input, info })
    return info
  }

  private video(layer: Source): ReadVideo {
    const { clip, key } = layer
    const existing = this.videos.get(key)
    if (existing) return existing
    let frames: AsyncGenerator<WrappedCanvas | null, void, unknown> | undefined
    let fallback: ReadVideo | undefined
    const reader: ReadVideo = {
      frame: async (time) => {
        if (!fallback && !frames) {
          const videoTrack = await abortable(this.track(clip), this.signal)
          if (videoTrack) {
            const { track, firstTimestamp } = videoTrack
            const timestamps = this.videoTimes.get(key) ?? []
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
        fallback ??= this.readers.video(clip, this.signal)
        return fallback.frame(time)
      },
      dispose: () => {
        void frames?.return().catch(() => undefined)
        fallback?.dispose()
      },
    }
    this.videos.set(key, reader)
    return reader
  }

  async get(layer: Source | undefined): Promise<Picture | undefined> {
    if (!layer) return undefined
    const { clip } = layer
    try {
      this.signal.throwIfAborted()
      if (clip.kind === 'video') return await this.video(layer).frame(layer.time)
      let image = this.images.get(clip.id)
      if (!image) {
        image = this.readers.image(clip, this.signal)
        this.images.set(clip.id, image)
      }
      return (await image).picture
    } catch (error) {
      this.signal.throwIfAborted()
      if (error instanceof NeedsMainThread) throw error
      throw new MediaReadError(clip, error)
    }
  }

  releaseVideo(key: string): void {
    this.videos.get(key)?.dispose()
    this.videos.delete(key)
  }

  releaseClip(clipId: string): void {
    this.inputs.get(clipId)?.input.dispose()
    this.inputs.delete(clipId)
    void this.images.get(clipId)?.then(
      (image) => image.close(),
      () => undefined,
    )
    this.images.delete(clipId)
  }

  dispose(): void {
    for (const id of this.videos.keys()) this.releaseVideo(id)
    for (const id of this.inputs.keys()) this.releaseClip(id)
    for (const id of this.images.keys()) this.releaseClip(id)
  }
}

/** One picture of a video in the video's own size, as a PNG. */
export async function readFrame(clip: Clip, time: number, readers: Readers, signal: AbortSignal): Promise<Blob> {
  const media = new OfflineMedia(new Map([['frame', [time]]]), signal, readers)
  try {
    const picture = (await media.get({ clip, time, key: 'frame' }))!
    const [width, height] = 'videoWidth' in picture ? [picture.videoWidth, picture.videoHeight] : [picture.width, picture.height]
    const canvas = new OffscreenCanvas(width, height)
    canvas.getContext('2d')!.drawImage(picture, 0, 0)
    return await canvas.convertToBlob({ type: 'image/png' })
  } finally {
    media.dispose()
  }
}
