import type { Clip, Resolution, Scene } from './model'
import type { ExportOptions, VideoFormat } from './render'
import { renderExport, unsupportedSizes, type Sound } from './render-export'
import { abortable, NeedsMainThread, readFrame, type ReadImage, type Readers } from './render-media'

export type ExportRequest =
  | {
      type: 'start'
      scene: Scene
      audio: Sound | null
      height: Resolution
      options: Omit<ExportOptions, 'onVideoBitrate'>
      id?: string
    }
  | { type: 'cancel' }
  | { type: 'frame'; clip: Clip; time: number }
  | { type: 'sizes'; ratio: Scene['ratio']; fps: number; format: VideoFormat | 'auto' }
export type ExportReply =
  | { type: 'progress'; value: number }
  | { type: 'bitrate'; value: number }
  | { type: 'sizes'; unsupported: Resolution[] }
  | { type: 'done'; blob: Blob }
  | { type: 'error'; message: string }
  | { type: 'needs-main' }

async function readImage(clip: Clip, signal: AbortSignal): Promise<ReadImage> {
  try {
    const response = await fetch(clip.url, { signal })
    if (!response.ok) throw new Error(`Status ${response.status}`)
    // The compositor takes bitmaps as they are, with colour already multiplied by transparency.
    const picture = await abortable(createImageBitmap(await response.blob(), { premultiplyAlpha: 'premultiply' }), signal)
    return { picture, close: () => picture.close() }
  } catch {
    signal.throwIfAborted()
    throw new NeedsMainThread()
  }
}

const readers: Readers = {
  image: readImage,
  video: () => {
    throw new NeedsMainThread()
  },
}

const reply = (message: ExportReply) => globalThis.postMessage(message)
const controller = new AbortController()

globalThis.addEventListener('message', async ({ data }: MessageEvent<ExportRequest>) => {
  if (data.type === 'cancel') {
    controller.abort()
    return
  }
  if (data.type === 'sizes') {
    if (typeof VideoEncoder === 'undefined') reply({ type: 'needs-main' })
    else reply({ type: 'sizes', unsupported: await unsupportedSizes(data.ratio, data.fps, data.format) })
    return
  }
  try {
    if (data.type === 'frame') {
      reply({ type: 'done', blob: await readFrame(data.clip, data.time, readers, controller.signal) })
      return
    }
    const blob = await renderExport(
      data.scene,
      data.audio,
      data.height,
      (value) => reply({ type: 'progress', value }),
      controller.signal,
      { ...data.options, onVideoBitrate: (value) => reply({ type: 'bitrate', value }) },
      { canvas: new OffscreenCanvas(1, 1), readers, id: data.id },
    )
    reply({ type: 'done', blob })
  } catch (error) {
    if (error instanceof NeedsMainThread && !controller.signal.aborted) reply({ type: 'needs-main' })
    else reply({ type: 'error', message: error instanceof Error ? error.message : String(error) })
  }
})
