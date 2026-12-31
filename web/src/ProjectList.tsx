import { Fragment, useEffect, useRef, useState } from 'react'
import { Check, ChevronRight, Copy, FolderOpen, History, Trash2, Undo2 } from 'lucide-react'
import { notDuplicated } from './not-saved'
import { unreadTitle } from './UnreadProjects'
import { deleteProject, duplicateProject, undelete, versions, type Draft } from './project'
import type { Version } from './versions'

const nameOf = (draft: Draft) => draft.name || 'Untitled edit'
const when = new Intl.DateTimeFormat('en', { dateStyle: 'medium', timeStyle: 'short' })

/** The saved projects with what can be done to them, and those that were deleted. */
export function ProjectList({ drafts, unread, current, inFolder, open, own, removeForGood, restoreVersion, leave, save, refresh }: {
  drafts: Draft[]
  /** The last search for them failed. */
  unread: boolean
  current: string
  /** A drafts folder is connected. */
  inFolder: boolean
  open: (id: string) => void
  /** Works on a project while no command can. */
  own: (id: string, work: () => Promise<void>) => Promise<void>
  removeForGood: (ids: string[]) => Promise<void>
  /** Opens the project and puts a version back. `at` is its time as the list shows it. */
  restoreVersion: (id: string, version: string, at: string) => Promise<void>
  /** Opens another project in place of the deleted one. */
  leave: () => Promise<void>
  /** Saves the open project. */
  save: () => Promise<void>
  refresh: () => Promise<void>
}) {
  const root = useRef<HTMLDivElement>(null)
  const [note, setNote] = useState('')
  /** The deleted project that is about to go for good, or 'all' of them. */
  const [asking, ask] = useState('')
  const [busy, setBusy] = useState(false)
  /** The projects that have versions, and the versions of the one whose list is open. */
  const [kept, setKept] = useState(new Set<string>()), [shown, show] = useState<{ id: string; list: Version[] }>()
  useEffect(() => {
    void versions?.projects().then(setKept, () => {})
  }, [drafts])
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
    await refresh()
    setBusy(false)
    // The button that was pressed may be gone.
    root.current?.focus()
  }
  const remove = (id: string) => own(id, async () => {
    await deleteProject(id)
    if (id === current) await leave()
  })
  const duplicate = async (id: string) => {
    if (id === current) await save().catch(() => { throw Error(notDuplicated) })
    await duplicateProject(id, current)
  }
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
    const name = nameOf(draft), list = shown?.id === draft.id ? shown.list : undefined
    return (
      <Fragment key={draft.id}>
        <div className="draft">
          <button onClick={() => open(draft.id)}>
            <FolderOpen />
            <span>
              {name}
              <small>{when.format(draft.updated)}</small>
            </span>
            {draft.id === current ? <Check /> : <ChevronRight />}
          </button>
          {kept.has(draft.id) && (
            <button title="Versions" aria-label={`Versions of ${name}`} aria-expanded={!!list} disabled={busy}
              onClick={() => (list ? show(undefined) : void versions!.list(draft.id).then((list) => show({ id: draft.id, list }), () => setNote('Could not complete this action.')))}>
              <History />
            </button>
          )}
          <button title="Duplicate" aria-label={`Duplicate ${name}`} disabled={busy} onClick={() => void act(() => duplicate(draft.id))}>
            <Copy />
          </button>
          <button title="Delete" aria-label={`Delete ${name}`} disabled={busy} onClick={() => void act(() => remove(draft.id), 'Moved to Recently deleted.')}>
            <Trash2 />
          </button>
        </div>
        {list?.map(({ id, time, why }) => (
          <div key={id} className="draft version">
            <span>
              {when.format(time)}
              <small>{why === 'command' ? 'Before changes by command' : 'Before a restore'}</small>
            </span>
            <button className="soft" aria-label={`Restore ${name} of ${when.format(time)}`} disabled={busy} onClick={() => void act(() => restoreVersion(draft.id, id, when.format(time)))}>
              <Undo2 />
              Restore
            </button>
          </div>
        ))}
      </Fragment>
    )
  }

  return (
    <div ref={root} tabIndex={-1} className="projects">
      {note && <p role="status">{note}</p>}
      {unread && <p role="status">{unreadTitle}</p>}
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
