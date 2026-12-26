import { useEffect, useId, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'
import { closing, losesChanges, stillNotSaved } from './not-saved'
import type { Session } from './session'

const ways = {
  open: { act: 'open another project', without: 'Open without saving' },
  logout: { act: 'log out', without: 'Log out without saving' },
  close: { act: '', without: 'Close without saving' },
}
export type Leaving = keyof typeof ways

/**
 * Asks what to do with changes that could not be saved before another project opens, a person logs out or the window closes.
 * The question before the window closes comes already while the save goes on, and ends by itself once everything is saved.
 * `done` gets whether the changes are given up, or nothing when the person goes on editing.
 */
export function LeaveDialog({ way, name, session, saveFile, done }: { way: Leaving; name: string; session: Session; saveFile: () => Promise<void>; done: (lose?: boolean) => void }) {
  const dialog = useRef<HTMLDialogElement>(null), text = useId(), why = useId()
  const state = useSyncExternalStore(session.subscribe, () => session.saveState)
  const reason = useSyncExternalStore(session.subscribe, () => session.trouble?.reason)
  const [busy, setBusy] = useState(false), [problem, setProblem] = useState(''), [still, setStill] = useState(false)
  const [failed, setFailed] = useState(way !== 'close' || state === 'failed'), [waited, setWaited] = useState(false)
  useLayoutEffect(() => dialog.current!.showModal(), [])
  useEffect(() => {
    if (way !== 'close') return
    if (state === 'saved') done(false)
    else if (state === 'failed') setFailed(true)
    else if (!failed) setWaited(true)
  }, [state])
  async function act(work: () => Promise<void>, fail: (message: string) => void) {
    setBusy(true)
    setProblem('')
    setStill(false)
    try {
      await work()
    } catch (error) {
      fail(error instanceof Error ? error.message : String(error))
    }
    setBusy(false)
  }
  const title = way !== 'close' ? <p id={text}>{losesChanges(name, ways[way].act)}</p> : <h2 id={text}>{failed ? closing.failed : closing.saving}</h2>
  return (
    <dialog className="modal batch" data-leaving={way} ref={dialog} aria-labelledby={text} aria-describedby={why} onKeyDown={(e) => e.stopPropagation()} onClose={() => done()}>
      {title}
      {!failed && <p id={why}>{closing.byItself}</p>}
      {/* With another key it is a new element, which a screen reader reads out. */}
      {failed && reason && (still ? <p key="still" role="alert">{stillNotSaved(reason)}</p> : <p key="why" id={why} role={waited ? 'alert' : undefined}>{reason}</p>)}
      {failed && way === 'close' && <p>{closing.lost}</p>}
      {problem && <p role="alert">{problem}</p>}
      <div className="sequence-dialog-actions">
        {failed && (
          <>
            <button className="primary" autoFocus aria-disabled={busy} onClick={() => !busy && void act(() => session.saved().then(() => done(false)), () => setStill(true))}>
              Try again
            </button>
            <button className="soft" disabled={busy} onClick={() => void act(saveFile, setProblem)}>
              Save as file
            </button>
          </>
        )}
        <button className="soft" onClick={() => done()}>
          Keep editing
        </button>
        <button className="soft" disabled={busy} onClick={() => done(true)}>
          {ways[way].without}
        </button>
      </div>
    </dialog>
  )
}
