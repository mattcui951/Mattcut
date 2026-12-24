import type { ExportReply, ExportRequest } from './export-worker'
import type { Resolution, Scene } from './model'
import type { ExportOptions } from './render'
import type { Sound } from './render-export'

/** How long a cancelled worker may take to clean up before it is stopped. */
const cancelLimit = 800

/** The parts of a project that drawing needs, without what cannot be sent to a worker. */
export function exportScene(scene: Scene): Scene {
  const { overlays, background, canvasFill, fps, texts, segments, beats, transition, zoom, duration, ratio } = scene
  const clips = scene.clips.map(({ id, name, kind, duration, url, width, height }) => ({
    id, name, kind, duration, url: new URL(url, document.baseURI).href, thumb: '', width, height,
  }))
  return { overlays, background, canvasFill, fps, texts, clips, segments, beats, transition, zoom, duration, ratio }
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
    const worker = new Worker(new URL('./export-worker.ts', import.meta.url), { type: 'module' })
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
      else if (data.type === 'error') finish(() => reject(new Error(data.message)))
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
