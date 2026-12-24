import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { X } from 'lucide-react'
import type { Media } from './project'
import type { Sounding } from './sync'
import { compareSounds } from './sync-compare'

/** Compares the sound of some items with the first one and gives back where their files begin in its file. */
export function SyncDialog({ items, clips, done, close }: { items: Sounding[]; clips: Media[]; done: (lags: Map<string, number>) => void; close: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [progress, setProgress] = useState(0)
  useLayoutEffect(() => dialog.current!.showModal(), [])
  useEffect(() => {
    const control = new AbortController(), { signal } = control
    void compareSounds(items, clips, setProgress, signal).then(done).catch(() => {}).finally(() => !signal.aborted && dialog.current?.close())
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
