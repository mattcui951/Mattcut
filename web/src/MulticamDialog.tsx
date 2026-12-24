import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { X } from 'lucide-react'
import type { Segment } from './model'
import type { Media } from './project'
import { compareSounds } from './sync-compare'

type Props = {
  angles: Segment[]
  clips: Media[]
  /** `lags` say where the files begin in the file of the first angle. Angles without one keep their place on the timeline. */
  done: (sound: string, lags: Map<string, number>) => void
  close: () => void
}
export function MulticamDialog({ angles, clips, done, close }: Props) {
  const dialog = useRef<HTMLDialogElement>(null), control = useRef<AbortController>(undefined), first = useRef<HTMLSelectElement>(null)
  const [bySound, setBySound] = useState(true)
  const [sound, setSound] = useState(angles[0].id)
  const [progress, setProgress] = useState<number>()
  const [found, setFound] = useState<Map<string, number>>()
  useLayoutEffect(() => {
    dialog.current!.showModal()
    first.current!.focus()
  }, [])
  useEffect(() => () => control.current?.abort(), [])
  const name = ({ clipId }: Segment) => clips.find(({ id }) => id === clipId)!.name
  const missing = found ? angles.slice(1).filter(({ id }) => !found.has(id)) : []

  function finish(lags: Map<string, number>) {
    done(sound, lags)
    dialog.current!.close()
  }
  function create() {
    if (!bySound || found) return finish(found ?? new Map())
    control.current = new AbortController()
    const { signal } = control.current
    setProgress(0)
    void compareSounds(angles, clips, setProgress, signal).catch(() => new Map<string, number>()).then((lags) => {
      if (signal.aborted) return
      setProgress(undefined)
      if (lags.size === angles.length - 1) finish(lags)
      else setFound(lags)
    })
  }

  return (
    <dialog className="modal batch" ref={dialog} aria-label="Make multicamera clip" onKeyDown={(e) => e.stopPropagation()} onClose={close}>
      <header>
        <h2>Make multicamera clip</h2>
        <button type="button" title="Close" onClick={() => dialog.current!.close()}>
          <X />
        </button>
      </header>
      <fieldset className="itemSettings" disabled={progress !== undefined}>
        <label>
          Line up by
          <select
            ref={first}
            value={bySound ? 'sound' : 'place'}
            onChange={(e) => {
              setBySound(e.target.value === 'sound')
              setFound(undefined)
            }}
          >
            <option value="sound">Sound</option>
            <option value="place">Place on the timeline</option>
          </select>
        </label>
        <label>
          Sound from
          <select value={sound} onChange={(e) => setSound(e.target.value)}>
            {angles.map((angle) => (
              <option key={angle.id} value={angle.id}>
                {name(angle)}
              </option>
            ))}
          </select>
        </label>
      </fieldset>
      {progress !== undefined && <progress max={1} value={progress} aria-label="Sync progress" />}
      {missing.length > 0 && (
        <div role="alert">
          {missing.map((angle) => (
            <p key={angle.id}>No matching sound was found for "{name(angle)}".</p>
          ))}
        </div>
      )}
      <button className="primary wide" disabled={progress !== undefined} onClick={create}>
        {missing.length ? 'Use its place on the timeline' : 'Create'}
      </button>
      <button className="soft wide" onClick={() => dialog.current!.close()}>
        Cancel
      </button>
    </dialog>
  )
}
