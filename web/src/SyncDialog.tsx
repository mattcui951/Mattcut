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

/** Playback reads the sound of a camera in its own way. It has the length of the video then. */
type Source = { file: File; camera?: number }

/** Decodes on the main thread, as playback does, what the worker cannot read. */
async function readHere({ file, camera }: Source) {
  const buffer = camera ? await decodeCameraAudio(file, camera) : await decodeAudioFile(file)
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
    const sources = items.map((item): Source => {
      if (!isShot(item)) return { file: item.file, camera: item.loopDuration }
      const clip = clips.find(({ id }) => id === item.clipId)!
      return { file: clip.file!, camera: clip.duration }
    })
    // Two items of one file are read once.
    const firsts = sources.map(({ file, camera }) => sources.findIndex((other) => other.file === file && !other.camera === !camera))
    const files = [...new Set(firsts)]
    async function compare() {
      const sounds: Float32Array<ArrayBuffer>[] = []
      const share = (part: number) => setProgress((sounds.length + part) / (files.length + 1))
      for (const index of files) {
        const { file, camera } = sources[index]
        const sound = await work<Float32Array<ArrayBuffer>>(start(), { file, camera: !!camera } satisfies SyncRequest, share, signal).catch((error) => {
          if (signal.aborted) throw error
          return readHere(sources[index]).catch(() => new Float32Array(0))
        })
        signal.throwIfAborted()
        sounds.push(sound)
      }
      const matches = await work<Match[]>(start(), { sounds } satisfies SyncRequest, share, signal, sounds.map(({ buffer }) => buffer))
      const lags = new Map<string, number>()
      items.slice(1).forEach(({ id }, i) => {
        // An item of the same file as the reference fits where they are the same.
        const place = files.indexOf(firsts[i + 1]), match = place ? matches[place - 1] : { lag: 0, ratio: clear }
        if (match.ratio >= clear) lags.set(id, match.lag)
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
