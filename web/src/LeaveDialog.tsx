import { useId, useLayoutEffect, useRef, useState } from 'react'
import { losesChanges } from './not-saved'

/** Asks what to do with changes that could not be saved before another project opens. `done` gets whether they are given up, or nothing when the project stays open. */
export function LeaveDialog({ name, save, saveFile, done }: { name: string; save: () => Promise<void>; saveFile: () => Promise<void>; done: (lose?: boolean) => void }) {
  const dialog = useRef<HTMLDialogElement>(null), text = useId()
  const [busy, setBusy] = useState(false), [problem, setProblem] = useState('')
  useLayoutEffect(() => dialog.current!.showModal(), [])
  async function act(work: () => Promise<void>) {
    setBusy(true)
    setProblem('')
    try {
      await work()
    } catch (error) {
      setProblem(error instanceof Error ? error.message : String(error))
    }
    setBusy(false)
  }
  return (
    <dialog className="modal batch" ref={dialog} aria-labelledby={text} onKeyDown={(e) => e.stopPropagation()} onClose={() => done()}>
      <p id={text}>{losesChanges(name)}</p>
      {problem && <p role="alert">{problem}</p>}
      <div className="sequence-dialog-actions">
        <button className="primary" autoFocus aria-disabled={busy} onClick={() => !busy && void act(async () => done(await save().then(() => false)))}>
          Try again
        </button>
        <button className="soft" disabled={busy} onClick={() => void act(saveFile)}>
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
