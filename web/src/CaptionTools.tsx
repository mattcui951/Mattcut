import { useMemo, useRef, useState } from 'react'
import { captionReview } from './caption-track'
import { type TextCue, titleStyle } from './titles'
import { ListChecks, X } from 'lucide-react'
import { formatTxt, formatVtt } from './caption-files'
import { downloadBlob } from './portable'
import type { Project } from './project'

export function CaptionTools({
  p,
  edit,
  activeId,
  seek,
  time,
}: {
  p: Project
  edit: (p: Project) => boolean
  activeId: string
  seek: (t: number) => void
  time: number
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [query, find] = useState(''),
    [replacement, replace] = useState('')
  // The list can have 1,000 rows, so it exists only while the dialog is open.
  const [opened, setOpened] = useState(false)
  const [marked, mark] = useState<string[]>([])
  const [message, say] = useState('')
  const [translated, setTranslated] = useState(false)
  const captions = useMemo(
    () => (p.texts ?? []).filter((t) => t.kind === 'caption').sort((a, b) => a.start - b.start),
    [p.texts],
  )
  const review = useMemo(() => captionReview(captions), [captions])
  const [filter, setFilter] = useState<'all' | keyof typeof review>('all')
  const active = captions.find((c) => c.id === activeId)
  const line = (cue: TextCue) => (translated ? cue.translation?.text : cue.text)
  const visible = captions.filter(
    (t) => (filter === 'all' || review[filter].has(t.id)) && line(t)?.includes(query),
  )
  const ids = new Set(marked)
  const selected = visible.filter((c) => ids.has(c.id))
  if (!captions.length) return null
  function update(texts: TextCue[]) {
    if (edit({ ...p, texts })) say('Updated ' + selected.length + ' ' + (selected.length === 1 ? 'caption.' : 'captions.'))
  }
  function download(format: 'txt' | 'vtt') {
    const data = format === 'txt' ? formatTxt(captions) : formatVtt(captions)
    downloadBlob(
      new Blob([data], { type: format === 'txt' ? 'text/plain;charset=utf-8' : 'text/vtt;charset=utf-8' }),
      (p.name || 'MattCut') + '.' + format,
    )
  }
  return (
    <>
      <button
        className="soft"
        onClick={() => {
          seek(time)
          find('')
          setFilter('all')
          setTranslated(false)
          replace('')
          mark(captions.map((c) => c.id))
          say('')
          setOpened(true)
          dialog.current?.showModal()
        }}
      >
        <ListChecks size={16} />
        Manage captions ({captions.length})
      </button>
      <dialog
        className="modal batch"
        ref={dialog}
        onKeyDown={(e) => e.stopPropagation()}
        onClose={() => setOpened(false)}
        aria-label="Manage captions"
      >
        <header>
          <h2>Manage captions</h2>
          <button title="Done" onClick={() => dialog.current?.close()}>
            <X />
          </button>
        </header>
        <label>
          Review captions
          <select
            value={filter}
            onChange={(e) => {
              setFilter(e.target.value as typeof filter)
              say('')
              mark(captions.map((c) => c.id))
            }}
          >
            <option value="all">All captions ({captions.length})</option>
            <option value="overlaps">Overlapping times ({review.overlaps.size})</option>
            <option value="fillers">Possible English fillers ({review.fillers.size})</option>
            <option value="stale">Changed originals ({review.stale.size})</option>
          </select>
        </label>
        {filter === 'overlaps' && (
          <p className="tip">
            These captions share time on screen. Check the timing before changing intentional overlaps.
          </p>
        )}
        {filter === 'fillers' && (
          <p className="tip">
            Matches transcribed sounds like “um” and “uh”. No words or audio have been removed.
          </p>
        )}
        {captions.some((c) => c.translation) && (
          <label>
            Search in
            <select
              value={translated ? 'translation' : 'original'}
              onChange={(e) => {
                setTranslated(e.target.value === 'translation')
                mark(captions.map((c) => c.id))
                say('')
              }}
            >
              <option value="original">Original captions</option>
              <option value="translation">Translations</option>
            </select>
          </label>
        )}
        <div className="batch-fields">
          <label>
            Find
            <input
              type="search"
              value={query}
              onChange={(e) => {
                find(e.target.value)
                say('')
              }}
            />
          </label>
          <label>
            Replace with
            <input value={replacement} onChange={(e) => replace(e.target.value)} />
          </label>
        </div>
        <div className="batch-heading">
          <span>
            {selected.length} of {visible.length} selected
          </span>
          <button onClick={() => mark(visible.map((t) => t.id))}>Select all</button>
          <button onClick={() => mark([])}>Clear</button>
        </div>
        <div className="batch-list">
          {opened && visible.map((c) => (
            <label key={c.id}>
              <input
                type="checkbox"
                checked={ids.has(c.id)}
                onChange={() => {
                  if (ids.has(c.id)) ids.delete(c.id)
                  else ids.add(c.id)
                  mark([...ids])
                  say('')
                }}
              />
              <small>{c.start.toFixed(2)}s</small>
              <span dir="auto">
                {c.speaker ? c.speaker + ': ' : ''}
                {line(c)}
              </span>
            </label>
          ))}
          {!visible.length && <p>No matching captions.</p>}
        </div>
        <div className="batch-fields">
          <button
            className="primary"
            disabled={!query || !selected.length || query === replacement}
            onClick={() =>
              update(
                p.texts!.map((t) =>
                  !selected.includes(t)
                    ? t
                    : translated && t.translation
                      ? {
                          ...t,
                          translation: {
                            ...t.translation,
                            text: t.translation.text.replaceAll(query, () => replacement),
                          },
                        }
                      : { ...t, text: t.text.replaceAll(query, () => replacement) },
                ),
              )
            }
          >
            Replace selected
          </button>
          <button
            className="soft"
            disabled={!selected.length || !active}
            onClick={() => {
              if (!active) return
              const style = titleStyle(active)
              const selectedIds = new Set(selected.map((cue) => cue.id))
              update(p.texts!.map((cue) => (selectedIds.has(cue.id) ? { ...cue, ...style } : cue)))
            }}
          >
            Copy active style
          </button>
        </div>
        <p role="status" className="tip">
          {message || 'Find is case-sensitive. Select a caption in the editor to copy its style here.'}
        </p>
        <p className="tip">SRT, TXT and WebVTT export in UTF-8.</p>
        <div className="batch-fields">
          <button className="soft" onClick={() => download('txt')}>
            Export TXT
          </button>
          <button className="soft" onClick={() => download('vtt')}>
            Export WebVTT
          </button>
        </div>
      </dialog>
    </>
  )
}
