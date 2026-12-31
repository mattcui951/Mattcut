import { useId, useLayoutEffect, useRef } from 'react'

export const unreadTitle = 'Your projects could not be read'
/** Stands in place of a project after the search for the last one failed, and goes only when one opens. */
export function UnreadProjects({ busy, retry, startEmpty }: { busy: boolean; retry: () => void; startEmpty: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null), title = useId(), text = useId()
  useLayoutEffect(() => dialog.current!.showModal(), [])
  return (
    <dialog className="modal batch unread" ref={dialog} aria-labelledby={title} aria-describedby={text} onKeyDown={(e) => e.stopPropagation()}
      // Chrome closes it on the second Escape all the same.
      onCancel={(e) => e.preventDefault()} onClose={() => dialog.current?.showModal()}>
      <h2 id={title}>{unreadTitle}</h2>
      <p id={text}>MattCut could not read the projects saved here. It has not changed or deleted anything.</p>
      <div className="sequence-dialog-actions">
        <button className="primary" aria-disabled={busy} onClick={() => !busy && retry()}>
          Try again
        </button>
        <button className="soft" aria-disabled={busy} onClick={() => !busy && startEmpty()}>
          Continue without saved projects
        </button>
      </div>
    </dialog>
  )
}
