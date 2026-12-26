import { useId, useLayoutEffect, useRef, useState } from 'react'
import { losesChanges, stillNotSaved } from './not-saved'

/** Asks what to do with changes that could not be saved, for this `reason`, before another project opens. `done` gets whether they are given up, or nothing when the project stays open. */
export function LeaveDialog({ name, reason, save, saveFile, done }: { name: string; reason?: string; save: () => Promise<void>; saveFile: () => Promise<void>; done: (lose?: boolean) => void }) {
  const dialog = useRef<HTMLDialogElement>(null), text = useId(), why = useId()
  const [busy, setBusy] = useState(false), [problem, setProblem] = useState(''), [still, setStill] = useState(false)
  useLayoutEffect(() => dialog.current!.showModal(), [])
  async function act(work: () => Promise<void>, failed: (message: string) => void) {
    setBusy(true)
    setProblem('')
    setStill(false)
    try {
      await work()
    } catch (error) {
      failed(error instanceof Error ? error.message : String(error))
    }
    setBusy(false)
  }
  return (
    <dialog className="modal batch" ref={dialog} aria-labelledby={text} aria-describedby={why} onKeyDown={(e) => e.stopPropagation()} onClose={() => done()}>
      <p id={text}>{losesChanges(name)}</p>
      {/* With another key it is a new element, which a screen reader reads out. */}
      {reason && (still ? <p key="still" role="alert">{stillNotSaved(reason)}</p> : <p key="why" id={why}>{reason}</p>)}
      {problem && <p role="alert">{problem}</p>}
      <div className="sequence-dialog-actions">
        <button className="primary" autoFocus aria-disabled={busy} onClick={() => !busy && void act(async () => done(await save().then(() => false)), () => setStill(true))}>
          Try again
        </button>
        <button className="soft" disabled={busy} onClick={() => void act(saveFile, setProblem)}>
          Save as file
        </button>
        <button className="soft" onClick={() => done()}>
          Keep editing
        </button>
        <button className="soft" disabled={busy} onClick={() => done(true)}>
          Open without saving
        </button>
      </div>
    </dialog>
  )
}
