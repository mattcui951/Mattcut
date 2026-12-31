import { useId, useLayoutEffect, useRef } from 'react'

/** Stands in place of a project after the search for the last one failed, and goes only when one opens. */
export function UnreadProjects({ busy, retry }: { busy: boolean; retry: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null), title = useId(), text = useId()
  useLayoutEffect(() => dialog.current!.showModal(), [])
  return (
    <dialog className="modal batch" ref={dialog} aria-labelledby={title} aria-describedby={text} onKeyDown={(e) => e.stopPropagation()}
      // Chrome closes it on the second Escape all the same.
      onCancel={(e) => e.preventDefault()} onClose={() => dialog.current?.showModal()}>
      <h2 id={title}>Your projects could not be read</h2>
      <p id={text}>MattCut could not read the projects saved here. It has not changed or deleted anything.</p>
      <div className="sequence-dialog-actions">
        <button className="primary" autoFocus aria-disabled={busy} onClick={() => !busy && retry()}>
          Try again
        </button>
      </div>
    </dialog>
  )
}
