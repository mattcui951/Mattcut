import { useLayoutEffect, useRef } from 'react'
import { X } from 'lucide-react'

/** Names every file that could not be added, or only in part, and why. */
export function ImportProblems({ problems, close }: { problems: string[]; close: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null)
  useLayoutEffect(() => dialog.current!.showModal(), [])
  return (
    <dialog className="modal batch problems" ref={dialog} aria-label="Some files could not be added" onKeyDown={(e) => e.stopPropagation()} onClose={close}>
      <header>
        <h2>Some files could not be added</h2>
        <button type="button" title="Close" onClick={() => dialog.current!.close()}>
          <X />
        </button>
      </header>
      <ul>
        {problems.map((problem, i) => (
          <li key={i}>{problem}</li>
        ))}
      </ul>
    </dialog>
  )
}
