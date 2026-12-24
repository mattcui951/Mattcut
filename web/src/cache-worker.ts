// Makes one working copy or one rendered part, and writes it into the store.
import { cacheFolder } from './cache-names'
import { ExportError, openExportFile } from './export-file'
import { makeCopy } from './make-copy'
import type { Resolution, Scene } from './model'
import { renderExport } from './render-export'
import { MediaReadError, readBitmap, type Readers } from './render-media'
import type { WorkerReply } from './work'

export type CacheRequest =
  | { type: 'copy'; name: string; file: File; duration: number; bitrate: number; bytes: number }
  | { type: 'part'; name: string; scene: Scene; height: Resolution; bitrate: number; frames: [first: number, end: number]; bytes: number }
  | { type: 'pause' }
  | { type: 'resume' }

const readers: Readers = {
  image: readBitmap,
  video: () => {
    throw Error('Only the page can read this video.')
  },
}
let paused: Promise<void> | undefined
let go: () => void = () => undefined
let rested = performance.now()
/** Runs before each picture. Waits while the page asks for it, and lets the messages of the page in now and then. */
async function turn() {
  if (performance.now() - rested > 100) {
    await new Promise((later) => setTimeout(later))
    rested = performance.now()
  }
  while (paused) await paused
}
const reply = (message: WorkerReply<number>) => globalThis.postMessage(message)
const report = (progress: number) => reply({ progress })

globalThis.addEventListener('message', async ({ data }: MessageEvent<CacheRequest>) => {
  if (data.type === 'pause') {
    paused ??= new Promise((done) => {
      go = done
    })
    return
  }
  if (data.type === 'resume') {
    paused = undefined
    go()
    return
  }
  const open = () => openExportFile(data.name, data.bytes, cacheFolder)
  try {
    const { signal } = new AbortController()
    const blob = data.type === 'copy'
      ? await makeCopy(data, open, turn, report)
      : await renderExport(data.scene, null, data.height, report, signal, { format: 'part', bitrate: data.bitrate, frames: data.frames },
          { canvas: new OffscreenCanvas(1, 1), readers, open, turn })
    reply({ done: blob.size })
  } catch (error) {
    // The page has its own words for a source that cannot be used. An unreadable background picture has no message either.
    const known = data.type === 'part' ? !(error instanceof MediaReadError) : error instanceof ExportError
    reply({ error: known && error instanceof Error ? error.message : '' })
  }
})
