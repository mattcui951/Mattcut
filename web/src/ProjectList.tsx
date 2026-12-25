import { useRef, useState } from 'react'
import { Check, ChevronRight, Copy, FolderOpen, Trash2, Undo2 } from 'lucide-react'
import { deleteProject, duplicateProject, undelete, type Draft } from './project'

const nameOf = (draft: Draft) => draft.name || 'Untitled edit'
const when = new Intl.DateTimeFormat('en', { dateStyle: 'medium', timeStyle: 'short' })

/** The saved projects with what can be done to them, and those that were deleted. */
export function ProjectList({ drafts, current, inFolder, open, own, removeForGood, leave, refresh }: {
  drafts: Draft[]
  current: string
  /** A drafts folder is connected. */
  inFolder: boolean
  open: (id: string) => void
  /** Works on a project while no command can. */
  own: (id: string, work: () => Promise<void>) => Promise<void>
  removeForGood: (ids: string[]) => Promise<void>
  /** Opens another project in place of the deleted one. */
  leave: () => Promise<void>
  refresh: () => Promise<void>
}) {
  const root = useRef<HTMLDivElement>(null)
  const [note, setNote] = useState('')
  /** The deleted project that is about to go for good, or 'all' of them. */
  const [asking, ask] = useState('')
  const [busy, setBusy] = useState(false)
  const deleted = drafts.filter((draft) => draft.deleted), originals = drafts.filter((draft) => draft.original && !draft.deleted)

  async function act(work: () => Promise<unknown>, done = '') {
    setBusy(true)
    setNote('')
    ask('')
    try {
      await work()
      setNote(done)
    } catch (error) {
      setNote(error instanceof DOMException && error.name === 'QuotaExceededError' ? 'There is not enough free space for this.'
        : error instanceof Error ? error.message : 'Could not complete this action.')
    }
    await refresh().catch(() => {})
    setBusy(false)
    // The button that was pressed may be gone.
    root.current?.focus()
  }
  const remove = (id: string) => own(id, async () => {
    await deleteProject(id)
    if (id === current) await leave()
  })
  const question = (ids: string[]) => (
    <p className="ask" role="alert">
      This cannot be undone.
      <button className="soft" disabled={busy} onClick={() => void act(() => removeForGood(ids))}>
        Delete forever
      </button>
      <button className="soft" autoFocus onClick={() => ask('')}>
        Cancel
      </button>
    </p>
  )
  const row = (draft: Draft) => {
    const name = nameOf(draft)
    return (
      <div key={draft.id} className="draft">
        <button onClick={() => open(draft.id)}>
          <FolderOpen />
          <span>
            {name}
            <small>{when.format(draft.updated)}</small>
          </span>
          {draft.id === current ? <Check /> : <ChevronRight />}
        </button>
        <button title="Duplicate" aria-label={`Duplicate ${name}`} disabled={busy} onClick={() => void act(() => duplicateProject(draft.id, current))}>
          <Copy />
        </button>
        <button title="Delete" aria-label={`Delete ${name}`} disabled={busy} onClick={() => void act(() => remove(draft.id), 'Moved to Recently deleted.')}>
          <Trash2 />
        </button>
      </div>
    )
  }

  return (
    <div ref={root} tabIndex={-1} className="projects">
      {note && <p role="status">{note}</p>}
      <div className="recent">{drafts.filter((draft) => !draft.original && !draft.deleted).map(row)}</div>
      {originals.length > 0 && (
        <details className="recent originals">
          <summary>Originals from before the update</summary>
          {originals.map(row)}
        </details>
      )}
      {deleted.length > 0 && (
        <details className="recent originals deleted">
          <summary>Recently deleted</summary>
          <p>
            Projects are removed for good after 30 days.
            {inFolder && ' Files in your draft folder stay there.'}
          </p>
          {deleted.map((draft) => (
            <div key={draft.id} className="draft">
              <span>
                {nameOf(draft)}
                <small>{when.format(draft.updated)}</small>
              </span>
              {asking === draft.id ? question([draft.id]) : (
                <>
                  <button className="soft" aria-label={`Restore ${nameOf(draft)}`} disabled={busy} onClick={() => void act(() => own(draft.id, () => undelete(draft.id)))}>
                    <Undo2 />
                    Restore
                  </button>
                  <button className="soft" aria-label={`Delete ${nameOf(draft)} forever`} disabled={busy} onClick={() => ask(draft.id)}>
                    <Trash2 />
                    Delete forever
                  </button>
                </>
              )}
            </div>
          ))}
          {asking === 'all' ? question(deleted.map(({ id }) => id)) : (
            <button className="soft wide" disabled={busy} onClick={() => ask('all')}>
              Empty
            </button>
          )}
        </details>
      )}
    </div>
  )
}
