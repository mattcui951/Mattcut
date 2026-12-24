import { useId, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { ArrowLeft, Check, ChevronDown, Copy, Pencil, Plus, Rows3, Trash2 } from 'lucide-react'
import type { Project } from './project'
import {
  createSequence,
  currentSequence,
  deleteSequence,
  duplicateSequence,
  nextSequenceName,
  renameSequence,
  sequenceList,
  sequenceNameLimit,
  switchSequence,
} from './sequences'
import './sequences.css'

type Props = {
  p: Project
  time: number
  edit: (p: Project, t?: number) => boolean
  report: (message: string) => void
  /** Goes back from an open compound clip. */
  leave: () => void
}
type Action = 'create' | 'rename' | 'duplicate' | 'delete'

const labels = {
  create: ['New timeline', 'Create timeline'],
  rename: ['Rename timeline', 'Save name'],
  duplicate: ['Duplicate timeline', 'Duplicate timeline'],
  delete: ['Delete timeline', 'Delete timeline'],
}

export function Sequences({ p, time, edit, report, leave }: Props) {
  const popupId = useId()
  const titleId = useId()
  const deleteNoteId = useId()
  const trigger = useRef<HTMLButtonElement>(null)
  const menu = useRef<HTMLDivElement>(null)
  const dialog = useRef<HTMLDialogElement>(null)
  const initialFocus = useRef<HTMLInputElement>(null)
  const active = currentSequence(p)
  const choices = sequenceList(p)
  const from = p.otherSequences?.find(({ id }) => id === active.path?.at(-1)?.sequence)?.name ?? choices[0]?.name
  const [action, setAction] = useState<Action | null>(null)
  const [name, setName] = useState('')

  function positionMenu() {
    if (!trigger.current || !menu.current) return
    const { left, top, bottom } = trigger.current.getBoundingClientRect()
    const roomBelow = window.innerHeight - bottom
    const above = top > roomBelow
    const style = menu.current.style
    style.left = Math.min(Math.max(left, 8), Math.max(8, window.innerWidth - 258)) + 'px'
    style.top = above ? 'auto' : bottom + 6 + 'px'
    style.bottom = above ? window.innerHeight - top + 6 + 'px' : 'auto'
    style.setProperty('--sequence-menu-height', Math.max(top, roomBelow) - 14 + 'px')
  }
  useLayoutEffect(() => {
    window.addEventListener('resize', positionMenu)
    return () => window.removeEventListener('resize', positionMenu)
  }, [])
  useLayoutEffect(() => {
    if (!action) return
    dialog.current?.showModal()
    initialFocus.current?.select()
  }, [action])

  function focusTrigger() {
    requestAnimationFrame(() => {
      const button = trigger.current ?? document.querySelector<HTMLButtonElement>('.sequence-trigger, .sequence-rename')
      button?.focus({ preventScroll: true })
    })
  }

  function launch(next: Action) {
    menu.current?.hidePopover()
    const suffix = ' copy'
    setName(
      next === 'create'
        ? nextSequenceName(p)
        : next === 'duplicate'
          ? active.name.slice(0, sequenceNameLimit - suffix.length) + suffix
          : active.name,
    )
    setAction(next)
  }

  function apply() {
    try {
      switch (action) {
        case 'create':
          edit(createSequence(p, name, time), 0)
          break
        case 'rename':
          edit(renameSequence(p, name), time)
          break
        case 'duplicate':
          edit(duplicateSequence(p, name, time), time)
          break
        case 'delete': {
          const next = deleteSequence(p)
          edit(next, currentSequence(next).playhead)
          break
        }
      }
      dialog.current?.close()
      focusTrigger()
    } catch (error) {
      report(error instanceof Error ? error.message : 'Could not update the timeline.')
    }
  }

  return (
    <>
      {active.compound ? (
        <>
          <button type="button" className="sequence-trigger sequence-back" title={'Back to ' + from} onClick={leave}>
            <ArrowLeft size={15} aria-hidden="true" />
            <span className="sequence-name">Back to {from}</span>
          </button>
          <b className="sequence-open" title={active.name}>{active.name}</b>
          <button ref={trigger} type="button" className="sequence-rename" title="Rename" aria-label="Rename" onClick={() => launch('rename')}>
            <Pencil size={14} />
          </button>
        </>
      ) : (<button
        ref={trigger}
        type="button"
        className="sequence-trigger"
        popoverTarget={popupId}
        title={'Switch or manage timelines. Current timeline: ' + active.name}
        aria-label={'Timelines. Current timeline: ' + active.name}
        onClick={positionMenu}
      >
        <Rows3 size={15} aria-hidden="true" />
        <span className="sequence-name">{active.name}</span>
        <ChevronDown size={13} aria-hidden="true" />
      </button>)}
      {createPortal(
        <>
          {!active.compound && <div
            id={popupId}
            ref={menu}
            popover="auto"
            className="sequence-menu"
            aria-label="Switch or manage timelines"
            onKeyDown={(event) => event.stopPropagation()}
          >
            <div className="sequence-options" role="group" aria-label="Timelines">
              {choices.map(({ id, name }) => (
                <button
                  type="button"
                  key={id}
                  aria-current={id === active.id ? 'true' : undefined}
                  onClick={() => {
                    menu.current?.hidePopover()
                    const next = switchSequence(p, id, time)
                    edit(next, currentSequence(next).playhead)
                    focusTrigger()
                  }}
                  title={name}
                >
                  <span className="sequence-name">{name}</span>
                  {id === active.id && <Check size={15} aria-hidden="true" />}
                </button>
              ))}
            </div>
            <div className="sequence-actions" role="group" aria-label="Timeline actions">
              <button type="button" onClick={() => launch('create')}>
                <Plus size={15} /> New timeline
              </button>
              <button type="button" onClick={() => launch('rename')}>
                <Pencil size={15} /> Rename timeline
              </button>
              <button type="button" onClick={() => launch('duplicate')}>
                <Copy size={15} /> Duplicate timeline
              </button>
              <button type="button" disabled={choices.length < 2} onClick={() => launch('delete')}>
                <Trash2 size={15} /> Delete timeline
              </button>
            </div>
          </div>}
          {action && (
            <dialog
              ref={dialog}
              className="modal sequence-dialog"
              aria-labelledby={titleId}
              aria-describedby={action === 'delete' ? deleteNoteId : undefined}
              onClose={() => {
                setAction(null)
                focusTrigger()
              }}
              onKeyDown={(event) => event.stopPropagation()}
            >
              <form
                onSubmit={(event) => {
                  event.preventDefault()
                  apply()
                }}
              >
                <h2 id={titleId}>{labels[action][0]}</h2>
                {action === 'delete' ? (
                  <p id={deleteNoteId}>
                    Delete <strong>{active.name}</strong> and its edits? Source files stay in Media.
                  </p>
                ) : (
                  <label>
                    Timeline name
                    <input
                      ref={initialFocus}
                      autoFocus
                      required
                      maxLength={sequenceNameLimit}
                      value={name}
                      onChange={(event) => setName(event.target.value)}
                    />
                  </label>
                )}
                <div className="sequence-dialog-actions">
                  <button
                    type="button"
                    autoFocus={action === 'delete'}
                    onClick={() => dialog.current?.close()}
                  >
                    Cancel
                  </button>
                  <button type="submit" className="primary" disabled={action !== 'delete' && !name.trim()}>
                    {labels[action][1]}
                  </button>
                </div>
              </form>
            </dialog>
          )}
        </>,
        document.body,
      )}
    </>
  )
}
