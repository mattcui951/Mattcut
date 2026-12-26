import type { ExportReply, ExportRequest } from './export-worker'
import { innerTimelines } from './compounds'
import type { Clip, InnerTimeline, Resolution, Scene } from './model'
import type { ExportOptions, VideoFormat } from './render'
import type { PictureType, Sound } from './render-export'

/** How long a cancelled worker may take to clean up before it is stopped. */
const cancelLimit = 800

const plainClip = ({ id, name, kind, sequence, duration, url, width, height }: Clip): Clip =>
  ({ id, name, kind, sequence, duration, url: url && new URL(url, document.baseURI).href, thumb: '', width, height })
const drawn = ({ overlays, background, canvasFill, fps, texts, tracks, segments, beats, transition, zoom, duration, ratio }: InnerTimeline['timeline']) =>
  ({ overlays, background, canvasFill, fps, texts, tracks, segments, beats, transition, zoom, duration, ratio })

/** The parts of a project that drawing needs, without what cannot be sent to a worker. */
export function exportScene(scene: Scene): Scene {
  const otherSequences = innerTimelines(scene).map(({ id, timeline }) => ({ id, timeline: drawn(timeline) }))
  return { ...drawn(scene), clips: scene.clips.map(plainClip), otherSequences }
}

const startWorker = () => new Worker(new URL('./export-worker.ts', import.meta.url), { type: 'module' })

/** The sizes this browser cannot encode. Asked in a worker, because the browser can block while it answers. */
export async function findUnsupportedSizes(
  ratio: Scene['ratio'],
  fps: number,
  format: VideoFormat | 'auto',
  signal: AbortSignal,
) {
  const worker = startWorker()
  const answer = await new Promise<Resolution[] | undefined>((resolve) => {
    worker.onmessage = ({ data }: MessageEvent<ExportReply>) =>
      resolve(data.type === 'sizes' ? data.unsupported : undefined)
    worker.onerror = (event) => {
      event.preventDefault()
      resolve(undefined)
    }
    signal.addEventListener('abort', () => resolve([]), { once: true })
    worker.postMessage({ type: 'sizes', ratio, fps, format } satisfies ExportRequest)
  })
  worker.terminate()
  return answer ?? (await import('./render-export')).unsupportedSizes(ratio, fps, format)
}

/** Asks a worker for one picture. Gives nothing when the page has to make it itself. */
function pictureInWorker(request: ExportRequest, signal?: AbortSignal): Promise<Blob | undefined> {
  const worker = startWorker()
  return new Promise<Blob | undefined>((resolve, reject) => {
    signal?.addEventListener('abort', () => reject(signal.reason), { once: true })
    worker.onmessage = ({ data }: MessageEvent<ExportReply>) =>
      data.type === 'error' ? reject(Error(data.message)) : resolve(data.type === 'done' ? data.blob : undefined)
    // The worker could not start or stopped by itself.
    worker.onerror = (event) => {
      event.preventDefault()
      resolve(undefined)
    }
    worker.postMessage(request)
  }).finally(() => worker.terminate())
}
/** Reads one picture of a video as a PNG, in the same way as the export. */
export async function readFrame(source: Clip, time: number): Promise<Blob> {
  const clip = plainClip(source), blob = await pictureInWorker({ type: 'frame', clip, time })
  if (blob) return blob
  const [{ readFrame }, { elementReaders }] = await Promise.all([import('./render-media'), import('./media-elements')])
  return readFrame(clip, time, elementReaders, new AbortController().signal)
}

/** Draws the picture that an export of this height has at a time. */
export async function drawPicture(p: Scene, height: Resolution, time: number, picture: PictureType, signal: AbortSignal): Promise<Blob> {
  const scene = exportScene(p), blob = await pictureInWorker({ type: 'picture', scene, height, time, picture }, signal)
  signal.throwIfAborted()
  if (blob) return blob
  const [{ renderPicture }, { elementReaders }] = await Promise.all([import('./render-export'), import('./media-elements')])
  return renderPicture(scene, height, time, picture, signal, { canvas: document.createElement('canvas'), readers: elementReaders })
}

/** Runs the export in a worker. Gives nothing when it has to run on the main thread instead. */
export function exportInWorker(
  scene: Scene,
  audio: Sound | null,
  height: Resolution,
  onProgress: (fraction: number) => void,
  signal: AbortSignal,
  { onVideoBitrate, ...options }: ExportOptions = {},
  id?: string,
): Promise<Blob | undefined> {
  return new Promise((resolve, reject) => {
    const worker = startWorker()
    let timer: number | undefined
    const finish = (act: () => void) => {
      window.clearTimeout(timer)
      signal.removeEventListener('abort', cancel)
      worker.terminate()
      if (signal.aborted) reject(signal.reason)
      else act()
    }
    const cancel = () => {
      worker.postMessage({ type: 'cancel' } satisfies ExportRequest)
      timer = window.setTimeout(() => finish(() => undefined), cancelLimit)
    }
    worker.onmessage = ({ data }: MessageEvent<ExportReply>) => {
      if (data.type === 'progress') {
        if (!signal.aborted) onProgress(data.value)
      } else if (data.type === 'bitrate') onVideoBitrate?.(data.value)
      else if (data.type === 'done') finish(() => resolve(data.blob))
      else if (data.type === 'error') finish(() => reject(new Error(data.message, { cause: data.cause })))
      else finish(() => resolve(undefined))
    }
    // The worker could not start or stopped by itself.
    worker.onerror = (event) => {
      event.preventDefault()
      finish(() => resolve(undefined))
    }
    signal.addEventListener('abort', cancel, { once: true })
    worker.postMessage(
      { type: 'start', scene, audio, height, options, id } satisfies ExportRequest,
      audio ? audio.channels.map((channel) => channel.buffer) : [],
    )
  })
}
