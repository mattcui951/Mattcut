import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { X } from 'lucide-react'
import { decodeAudioFile, decodeCameraAudio } from './audio'
import type { Media } from './project'
import { isShot } from './selection'
import type { Sounding } from './sync'
import { monoRate } from './sync-match'
import type { Match, SyncRequest } from './sync-worker'
import { work } from './work'

const start = () => new Worker(new URL('./sync-worker.ts', import.meta.url), { type: 'module' })

/** Decodes on the main thread, as playback does, what the worker cannot read. */
async function readHere(file: File, camera?: Media) {
  const buffer = camera ? await decodeCameraAudio(file, camera.duration) : await decodeAudioFile(file)
  if (!buffer) return new Float32Array(0)
  const context = new OfflineAudioContext(1, Math.ceil(buffer.duration * monoRate), monoRate)
  const source = context.createBufferSource()
  source.buffer = buffer
  source.connect(context.destination)
  source.start()
  return (await context.startRendering()).getChannelData(0)
}

/** A phase peak has to stand this much above the others to count as a match. */
const clear = 1.5

/** Compares the sound of some items with the first one and gives back where their files begin in its file. */
export function SyncDialog({ items, clips, done, close }: { items: Sounding[]; clips: Media[]; done: (lags: Map<string, number>) => void; close: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [progress, setProgress] = useState(0)
  useLayoutEffect(() => dialog.current!.showModal(), [])
  useEffect(() => {
    const control = new AbortController(), { signal } = control
    const sounds = new Map<File, Float32Array<ArrayBuffer>>()
    const sources = items.map((item) => {
      const camera = isShot(item) ? clips.find(({ id }) => id === item.clipId)! : undefined
      return { camera, file: camera ? camera.file! : (item as Exclude<Sounding, { clipId: string }>).file }
    })
    async function compare() {
      for (const [i, { file, camera }] of sources.entries()) {
        const share = (part: number) => setProgress((i + part) / (sources.length + 1))
        if (!sounds.has(file)) {
          const sound = await work<Float32Array<ArrayBuffer>>(start(), { file } satisfies SyncRequest, share, signal).catch((error) => {
            if (signal.aborted) throw error
            return readHere(file, camera).catch(() => new Float32Array(0))
          })
          signal.throwIfAborted()
          sounds.set(file, sound)
        }
      }
      const files = [...sounds.keys()], first = sources[0].file
      const others = files.filter((file) => file !== first)
      const list = [first, ...others].map((file) => sounds.get(file)!)
      const matches = await work<Match[]>(start(), { sounds: list } satisfies SyncRequest,
        (part) => setProgress((sources.length + part) / (sources.length + 1)), signal, [...new Set(list.map(({ buffer }) => buffer))])
      const lags = new Map<string, number>()
      sources.slice(1).forEach(({ file }, i) => {
        const match = matches[others.indexOf(file)]
        // Two items of one file fit where they are the same.
        if (file === first) lags.set(items[i + 1].id, 0)
        else if (match.ratio >= clear) lags.set(items[i + 1].id, match.lag)
      })
      done(lags)
    }
    void compare().catch(() => {}).finally(() => !signal.aborted && dialog.current?.close())
    return () => control.abort()
  }, [])

  return (
    <dialog className="modal batch" ref={dialog} aria-label="Sync by sound" onKeyDown={(e) => e.stopPropagation()} onClose={close}>
      <header>
        <h2>Sync by sound</h2>
        <button type="button" title="Close" onClick={() => dialog.current!.close()}>
          <X />
        </button>
      </header>
      <progress max={1} value={progress} aria-label="Sync progress" />
      <button className="soft wide" onClick={() => dialog.current!.close()}>
        Cancel
      </button>
    </dialog>
  )
}
