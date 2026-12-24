import {
  useId,
  useImperativeHandle,
  useRef,
  useState,
  type CSSProperties,
  type MouseEvent,
  type Ref,
} from 'react'
import { createPortal } from 'react-dom'
import { Bookmark, ChevronLeft, ChevronRight } from 'lucide-react'
import { adjacentMarker, defaultMarkerColor, markerNear, markerPalette } from './markers'
import { seconds, type Project } from './project'
import './markers.css'

type MarkerDraft = { time: number; name: string; color: string }
export type MarkerMenuHandle = { open: (source: HTMLElement, time: number) => void }

type Props = {
  p: Project
  time: number
  times: number[]
  edit: (next: Project, time?: number) => boolean
  jump: (time: number) => void
  report: (message: string) => void
  ref: Ref<MarkerMenuHandle>
}

export function MarkerMenu({ p, time, times, edit, jump, report, ref }: Props) {
  const menuId = useId()
  const menu = useRef<HTMLDivElement>(null)
  const [draft, setDraft] = useState<MarkerDraft | null>(null)
  const [position, setPosition] = useState<CSSProperties>()
  const opening = useRef<HTMLElement | null>(null)
  const playhead = draft?.time ?? time
  const previous = adjacentMarker(times, playhead, -1)
  const next = adjacentMarker(times, playhead, 1)
  const exists = draft !== null && times.includes(draft.time)

  function start(event: MouseEvent<HTMLButtonElement>) {
    prepare(event.currentTarget, markerNear(times, time, p.fps ?? 30) ?? time)
  }

  function prepare(source: HTMLElement, markerTime: number) {
    const bounds = source.getBoundingClientRect()
    const above = bounds.top >= window.innerHeight - bounds.bottom
    setPosition({
      '--marker-anchor-x': bounds.left + 'px',
      '--marker-room': Math.max(40, (above ? bounds.top : window.innerHeight - bounds.bottom) - 14) + 'px',
      top: above ? 'auto' : bounds.bottom + 6,
      bottom: above ? window.innerHeight - bounds.top + 6 : 'auto',
    } as CSSProperties)
    opening.current = source
    const detail = p.markerDetails?.find((item) => item.time === markerTime)
    setDraft({ time: markerTime, name: detail?.name ?? '', color: detail?.color ?? defaultMarkerColor })
  }

  useImperativeHandle(ref, () => ({
    open(source, markerTime) {
      prepare(source, markerTime)
      menu.current?.showPopover()
    },
  }))

  function finish() {
    menu.current?.hidePopover()
    opening.current?.focus({ preventScroll: true })
  }

  function navigate(markerTime: number | undefined) {
    if (markerTime === undefined) return
    finish()
    jump(markerTime)
  }

  function remove(markerTime?: number) {
    finish()
    edit({
      ...p,
      markers: markerTime === undefined ? [] : (p.markers ?? []).filter((value) => value !== markerTime),
      markerDetails:
        markerTime === undefined ? [] : p.markerDetails?.filter((detail) => detail.time !== markerTime),
    })
    report(markerTime === undefined ? 'Timeline markers cleared.' : 'Timeline marker removed.')
  }

  return (
    <>
      <button
        type="button"
        popoverTarget={menuId}
        aria-label="Timeline markers"
        title="Timeline markers (Shift+M to toggle at playhead)"
        onClick={start}
        disabled={!p.duration}
      >
        <Bookmark />
      </button>
      {createPortal(
        <div
          ref={menu}
          id={menuId}
          popover="auto"
          className="marker-menu"
          role="dialog"
          aria-label="Timeline markers"
          style={position}
          onKeyDown={(event) => event.stopPropagation()}
        >
          <div className="marker-navigation" aria-label="Marker navigation" role="group">
            <button
              type="button"
              disabled={previous === undefined}
              title="Previous marker (Alt+Up)"
              onClick={() => navigate(previous)}
            >
              <ChevronLeft size={15} /> Previous
            </button>
            <button
              type="button"
              disabled={next === undefined}
              title="Next marker (Alt+Down)"
              onClick={() => navigate(next)}
            >
              Next <ChevronRight size={15} />
            </button>
          </div>
          {draft && (
            <form
              onSubmit={(event) => {
                event.preventDefault()
                const name = draft.name.trim()
                finish()
                edit(
                  {
                    ...p,
                    markers: exists ? p.markers : [...(p.markers ?? []), draft.time].sort((a, b) => a - b),
                    markerDetails: [
                      ...(p.markerDetails ?? []).filter((item) => item.time !== draft.time),
                      { ...draft, name },
                    ].sort((a, b) => a.time - b.time),
                  },
                  draft.time,
                )
                report(exists ? 'Timeline marker updated.' : 'Timeline marker added.')
              }}
            >
              <div className="marker-heading">
                <label htmlFor={menuId + '-name'}>Marker name</label>
                <time>{seconds(draft.time)}</time>
              </div>
              <input
                id={menuId + '-name'}
                type="text"
                value={draft.name}
                onChange={(event) => setDraft({ ...draft, name: event.target.value })}
                placeholder="Marker"
                maxLength={80}
              />
              <fieldset>
                <legend>Color</legend>
                <div className="marker-colors">
                  {markerPalette.map(({ name, color }) => (
                    <label key={color} title={name} style={{ '--marker-color': color } as CSSProperties}>
                      <input
                        type="radio"
                        name={menuId + '-color'}
                        value={color}
                        checked={draft.color === color}
                        onChange={() => setDraft({ ...draft, color })}
                      />
                      <i aria-hidden="true" />
                      <span>{name}</span>
                    </label>
                  ))}
                </div>
              </fieldset>
              <div className="marker-actions">
                {exists && (
                  <button type="button" onClick={() => remove(draft.time)}>
                    Remove marker
                  </button>
                )}
                <button type="submit">{exists ? 'Save marker' : 'Add marker'}</button>
              </div>
            </form>
          )}
          {times.length > 0 && (
            <button className="marker-clear" type="button" onClick={() => remove()}>
              Clear all markers
            </button>
          )}
        </div>,
        document.body,
      )}
    </>
  )
}
