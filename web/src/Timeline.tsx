import { Fragment, useRef, useState, useEffect, useLayoutEffect, useMemo, type CSSProperties, type PointerEvent, type ReactNode, type RefObject, type UIEvent } from 'react'
import {
  Scissors,
  Bookmark,
  FoldHorizontal,
  LockKeyhole,
  LockKeyholeOpen,
  Trash2,
  Plus,
  Minus,
  Maximize,
  Music2,
  Diamond,
  ChevronsLeft,
  ChevronsRight,
  Volume2,
  VolumeX,
  Magnet,
} from 'lucide-react'
import { atTime, clamp, clock, seconds, type Project } from './project'
import type { Segment } from './model'
import { Sequences } from './SequenceSwitcher'
import { MarkerMenu, type MarkerMenuHandle } from './MarkerMenu'
import { defaultMarkerColor } from './markers'
import { arrange } from './editing'
import { isLocked, mainLocked, tolerance, trackRows } from './tracks'
import { TimelineItem } from './TimelineItem'
import type { Command } from './ItemMenu'
import { followPointer } from './gesture'
import { withCommand } from './popover'
import { allItems, selectBox, selectRange, toggleSelected, wholeGroups, type AnyItem } from './selection'
import { TrackLabel } from './TrackLabel'
import './timeline.css'

const lists = { overlay: 'overlays', title: 'texts', caption: 'texts', audio: 'audio' } as const
const byStart = (a: AnyItem, b: AnyItem) => a.start - b.start

type Props = {
  report: (s: string) => void
  edit: (p: Project, t?: number) => boolean
  p: Project
  time: number
  /** The shot to edit: the primary item, or the shot under the playhead. */
  selected?: Segment
  chosen: string[]
  choose: (ids: string[]) => void
  playing: boolean
  seek: (t: number) => void
  jump: (t: number) => void
  split: Command
  lock: Command
  remove: Command
  menu: ReactNode
  openMenu: (anchor: Pick<DOMRect, 'left' | 'top' | 'bottom'>, id?: string) => void
  move: (n: 1 | -1) => void
  beat: () => void
  resize: (i: number, t: number) => void
  replace: (target: string, id: string) => void
}
export function Timeline({
  report,
  edit,
  p,
  time,
  selected,
  chosen,
  choose,
  playing,
  seek,
  jump,
  split,
  lock,
  remove,
  menu,
  openMenu,
  move,
  beat,
  resize,
  replace,
}: Props) {
  const [zoom, setZoom] = useState(1),
    [snap, setSnap] = useState(true)
  const [pending, setPending] = useState<{ i: number; t: number } | null>(null)
  const scroller = useRef<HTMLDivElement>(null),
    ruler = useRef<HTMLDivElement>(null)
  const markerMenu = useRef<MarkerMenuHandle>(null)
  const len = p.duration || 16
  const pos = (s: number) => (s / len) * 100 + '%'
  const visual = useMemo(() => new Map(p.clips.map((c) => [c.id, c])), [p.clips])
  const beats = p.beats.filter((b) => b.time < len)
  const markerTimes = useMemo(
    () => (p.markers ?? []).filter((t) => t >= 0 && t <= len).sort((a, b) => a - b),
    [p.markers, len],
  )
  const markerDetails = useMemo(
    () => new Map(p.markerDetails?.map((item) => [item.time, item])),
    [p.markerDetails],
  )
  const tick =
    [0.25, 0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 1800].find((n) => len / n / zoom < 18) ?? 3600
  const picked = useMemo(() => new Set(chosen), [chosen])
  const current = selected?.track ? selected : atTime(p.segments, time)
  // Moving a shot along the main track works on one shot at a time.
  const single = selected && !selected.track && (chosen.length ? chosen.length === 1 && chosen[0] === selected.id : true) ? selected : undefined
  const allLocked = lock.label === 'Unlock'
  const rows = useMemo(() => {
    const items = new Map<string, AnyItem[]>([['main', p.segments]])
    for (const item of [...(p.overlays ?? []), ...(p.texts ?? []), ...(p.audio ?? [])] as AnyItem[]) {
      const row = items.get(item.track!)
      if (row) row.push(item)
      else items.set(item.track!, [item])
    }
    return trackRows(p.tracks).map(({ track, name }) => ({ track, name, items: [...(items.get(track.id) ?? [])].sort(byStart) }))
  }, [p.tracks, p.segments, p.overlays, p.texts, p.audio])
  const mainRow = rows.findIndex(({ track }) => track.kind === 'main')
  const extra = rows.length - 1
  const labels = useRef<HTMLDivElement>(null)
  const follow = (other: RefObject<HTMLElement | null>) => (e: UIEvent<HTMLElement>) => {
    if (other.current) other.current.scrollTop = e.currentTarget.scrollTop
  }
  // The main track, and the music below it, are in view when a project opens.
  useLayoutEffect(() => {
    const el = scroller.current
    const [film, sound] = ['.filmrow', '.soundrow'].map((name) => el?.querySelector<HTMLElement>(name))
    if (!el || !film || !sound) return
    el.scrollTop = Math.min(sound.offsetTop + sound.offsetHeight - el.clientHeight, film.offsetTop - ruler.current!.offsetTop - 40)
  }, [])
  const [dragged, dragTo] = useState<{ id: string; start: number } | null>(null)
  const wave = useMemo(() => {
    const peaks = p.song?.analysis.peaks ?? []
    if (!peaks.length) return ''
    return peaks
      .map(
        (n, i) =>
          'M' + i + ' ' + (50 - Math.max(1, n * 46)).toFixed(1) + 'v' + Math.max(2, n * 92).toFixed(1),
      )
      .join('')
  }, [p.song])
  useEffect(() => {
    const el = scroller.current
    if (!el || !playing) return
    const x = (el.scrollWidth * time) / len
    if (x > el.scrollLeft + el.clientWidth || x < el.scrollLeft) el.scrollLeft = Math.max(0, x - 50)
  }, [playing, time, len])
  const segmentIndex = p.segments.findIndex((s) => s === single)
  const [box, setBox] = useState<{ left: number; top: number; width: number; height: number } | null>(null)
  function jumpToMarker(t: number) {
    seek(t)
    const el = scroller.current
    if (!el) return
    const x = (el.scrollWidth * t) / len
    if (x >= el.scrollLeft + el.clientWidth || x < el.scrollLeft) el.scrollLeft = x - el.clientWidth / 2
  }
  const pointerTime = (x: number) => {
    const rect = ruler.current!.getBoundingClientRect()
    return clamp(((x - rect.left) / rect.width) * len, 0, len)
  }
  function scrub(e: PointerEvent<HTMLElement>) {
    if (e.button !== 0 || !p.duration) return
    jump(pointerTime(e.clientX))
    const target = e.currentTarget
    target.setPointerCapture(e.pointerId)
    target.onpointermove = (m) => {
      if (target.hasPointerCapture(m.pointerId)) {
        jump(pointerTime(m.clientX))
      }
    }
    target.onlostpointercapture = () => {
      target.onpointermove = null
    }
  }
  function trim(e: PointerEvent<HTMLElement>, i: number) {
    e.stopPropagation()
    e.preventDefault()
    const el = e.currentTarget
    el.setPointerCapture(e.pointerId)
    const left = p.segments[i],
      right = p.segments[i + 1]
    const update = (x: number) => {
      let t = pointerTime(x)
      const closest = beats.reduce(
        (best, b) => (Math.abs(t - b.time) < Math.abs(t - best) ? b.time : best),
        Infinity,
      )
      if (snap && Math.abs(t - closest) < (12 * len) / ruler.current!.clientWidth) t = closest
      return clamp(t, left.start + 0.06, right.end - 0.06)
    }
    el.onpointermove = (m) => setPending({ i, t: update(m.clientX) })
    el.onpointerup = (m) => {
      resize(i, update(m.clientX))
      setPending(null)
    }
    el.onlostpointercapture = () => {
      el.onpointermove = null
      el.onpointerup = null
      setPending(null)
    }
  }
  /** Selects everything a rectangle touches. A click on an empty place clears the selection and moves the playhead. */
  function drawBox(e: PointerEvent<HTMLElement>) {
    const add = withCommand(e), touch = e.pointerType === 'touch'
    const bounds = () => ruler.current!.getBoundingClientRect()
    const from = { x: e.clientX - bounds().left, y: e.clientY - bounds().top }
    let rect = { left: 0, top: 0, width: 0, height: 0 }
    followPointer(e, 4, {
      move(m) {
        const { left, top } = bounds()
        const x = m.clientX - left, y = m.clientY - top
        rect = { left: Math.min(x, from.x), top: Math.min(y, from.y), width: Math.abs(x - from.x), height: Math.abs(y - from.y) }
        if (!touch) setBox(rect)
      },
      end(moved, up) {
        setBox(null)
        if (!up || (moved && touch)) return
        if (!moved) {
          if (add) return
          choose([])
          seek(pointerTime(up.clientX))
          return
        }
        const tracks = [...ruler.current!.querySelectorAll<HTMLElement>('[data-track]')]
          .filter((row) => row.offsetTop < rect.top + rect.height && row.offsetTop + row.offsetHeight > rect.top)
          .map((row) => row.dataset.track!)
        const perPixel = len / ruler.current!.clientWidth
        const touched = wholeGroups(p, selectBox(p, tracks, rect.left * perPixel, (rect.left + rect.width) * perPixel))
        choose(add ? [...chosen.filter((id) => !touched.includes(id)), ...touched] : touched)
      },
    })
  }
  function press(e: PointerEvent<HTMLElement>) {
    if (e.button !== 0) return
    const target = e.target as HTMLElement
    if (target.closest('.flag, .markers')) return
    if (target.closest('.ruler, .soundrow, .cursor')) {
      scrub(e)
      return
    }
    const item = itemAt(e)
    if (!item) {
      drawBox(e)
      return
    }
    if (target.closest('.handle')) trim(e, p.segments.indexOf(item as Segment))
    else if (withCommand(e)) choose(toggleSelected(p, chosen, item.id))
    else if (e.shiftKey) choose(selectRange(p, chosen.at(-1), item.id))
    else if (e.pointerType === 'touch' && !picked.has(item.id)) {
      // A finger scrolls. Only a tap selects.
      followPointer(e, 10, { move() {}, end: (moved, up) => up && !moved && pick(item, pointerTime(up.clientX)) })
    } else {
      if (!picked.has(item.id)) choose([item.id])
      seek(clamp(pointerTime(e.clientX), item.start, item.end - 0.001))
      if (!item.track) {
        followPointer(e, 4, { move() {}, end: (moved) => !moved && choose([item.id]) })
        return
      }
      moveItem(e, item)
    }
  }
  function itemAt(e: { target: EventTarget }) {
    const id = (e.target as HTMLElement).closest<HTMLElement>('[data-item]')?.dataset.item
    return id === undefined ? undefined : allItems(p).find((item) => item.id === id)
  }
  function pick(item: AnyItem, t: number) {
    choose([item.id])
    seek(clamp(t, item.start, item.end - 0.001))
  }
  function moveItem(e: PointerEvent<HTMLElement>, item: AnyItem) {
    const el = e.currentTarget,
      x = e.clientX
    if (isLocked(p, item)) {
      choose([item.id])
      return
    }
    const key = lists[p.tracks.find(({ id }) => id === item.track)!.kind as keyof typeof lists]
    el.setPointerCapture(e.pointerId)
    const target = (clientX: number) => {
      const scale = len / ruler.current!.clientWidth
      let next = item.start + (clientX - x) * scale
      if (snap) {
        const candidates = [
          0,
          ...p.segments.map((s) => s.start),
          ...(p.markers ?? []),
          ...beats.map((b) => b.time),
        ]
        const best = candidates.reduce((a, b) => (Math.abs(a - next) < Math.abs(b - next) ? a : b), 0)
        if (Math.abs(best - next) < 8 * scale) next = best
      }
      return Math.max(0, next)
    }
    el.onpointermove = (m) => dragTo({ id: item.id, start: target(m.clientX) })
    el.onpointerup = (m) => {
      if (Math.abs(m.clientX - x) > 3) {
        const start = target(m.clientX),
          end = start + item.end - item.start
        edit(
          { ...p, [key]: p[key]!.map((s) => (s.id === item.id ? { ...s, start, end } : s)) },
          start,
        )
      } else choose([item.id])
      dragTo(null)
    }
    el.onlostpointercapture = () => {
      dragTo(null)
      el.onpointermove = null
      el.onpointerup = null
    }
  }
  function toggleMagnet() {
    try {
      const next = { ...p, magnet: !p.magnet }
      edit(p.magnet ? next : arrange(next, p.segments))
    } catch (error) {
      report((error as Error).message)
    }
  }
  const quiet = !!p.musicMix?.mute
  const line = (index: number) => ({ gridArea: index + 2 + '/1' })
  // The music row sits between the main track and the sound tracks.
  const lineOf = (index: number) => line(index > mainRow ? index + 1 : index)
  const template = ['var(--ruler)', ...rows.flatMap((_, index) => (index === mainRow ? ['var(--film)', 'var(--sound)'] : ['var(--lane)']))].join(' ')
  const shotAt = (e: { target: EventTarget }) => (e.target as HTMLElement).closest<HTMLElement>('.filmstrip')?.dataset.item
  const near = beats.some((b) => Math.abs(b.time - time) < 0.055)
  return (
    <section className="timeline">
      <div className="tools">
        <Sequences p={p} time={time} edit={edit} report={report} />
        <i className="divider" />
        <button
          title="Split at playhead (B)"
          onClick={split.run}
          disabled={split.off}
        >
          <Scissors /> <span>Split</span>
        </button>
        <button
          title="Move shot earlier"
          disabled={mainLocked(p) || segmentIndex < 1 || single?.locked || p.segments[segmentIndex - 1]?.locked}
          onClick={() => move(-1)}
        >
          <ChevronsLeft />
        </button>
        <button
          title="Move shot later"
          disabled={
            mainLocked(p) ||
            segmentIndex < 0 ||
            segmentIndex >= p.segments.length - 1 ||
            single?.locked ||
            p.segments[segmentIndex + 1]?.locked
          }
          onClick={() => move(1)}
        >
          <ChevronsRight />
        </button>
        <button
          title={single ? (allLocked ? 'Unlock shot (L)' : 'Keep this shot when recutting (L)') : lock.label + ' (L)'}
          onClick={lock.run}
          disabled={lock.off}
          className={allLocked ? 'lit' : ''}
        >
          {allLocked ? <LockKeyhole /> : <LockKeyholeOpen />}
        </button>
        <button title={chosen.length > 1 ? 'Delete (Delete)' : 'Remove shot (Delete)'} disabled={remove.off} onClick={remove.run}>
          <Trash2 />
        </button>
        {menu}
        <i className="divider" />
        <MarkerMenu
          ref={markerMenu}
          p={p}
          time={time}
          times={markerTimes}
          edit={edit}
          jump={jumpToMarker}
          report={report}
        />
        <button
          onClick={beat}
          disabled={!p.song || time >= p.duration}
          title="Toggle beat marker (M)"
          className="beat-tool"
          aria-label={near ? 'Remove beat' : 'Add beat'}
        >
          <Diamond size={14} fill={near ? 'currentColor' : 'none'} />
          <span>{near ? 'Remove beat' : 'Add beat'}</span>
        </button>
        <div className="grow" />
        <button
          title="Main track magnet"
          aria-label="Main track magnet"
          aria-pressed={p.magnet}
          onClick={toggleMagnet}
          className={p.magnet ? 'lit' : ''}
        >
          <FoldHorizontal />
        </button>
        <button
          title="Snap to cuts, beats and markers"
          aria-label="Snap"
          aria-pressed={snap}
          onClick={() => setSnap(!snap)}
          className={snap ? 'lit' : ''}
        >
          <Magnet />
        </button>
        <i className="divider" />
        <button title="Zoom out" onClick={() => setZoom((z) => Math.max(1, z / 1.6))} disabled={zoom <= 1}>
          <Minus />
        </button>
        <input
          aria-label="Timeline zoom"
          type="range"
          min={1}
          max={16}
          step={0.1}
          value={zoom}
          onChange={(e) => setZoom(+e.target.value)}
        />
        <button title="Zoom in" onClick={() => setZoom((z) => Math.min(16, z * 1.6))} disabled={zoom >= 16}>
          <Plus />
        </button>
        <button title="Fit timeline" onClick={() => setZoom(1)}>
          <Maximize size={15} />
        </button>
      </div>
      <div
        className={'trackbody ' + (extra ? 'extra' : '')}
        style={{ '--lanes': extra, '--rows': template } as CSSProperties}
      >
        <div className="tracklabels" ref={labels} onScroll={follow(scroller)}>
          <div className="stub mono">{p.fps ?? 30} FPS</div>
          {rows.map(({ track, name }, index) => (
            <Fragment key={track.id}>
              <TrackLabel p={p} track={track} name={name} edit={edit} />
              {index === mainRow && (
                <div role="group" aria-label="Music">
                  <Music2 size={16} />
                  <span>Music</span>
                  <button
                    title={quiet ? 'Unmute music' : 'Mute music'}
                    aria-pressed={quiet}
                    disabled={!p.song}
                    onClick={() => edit({ ...p, musicMix: { ...p.musicMix, mute: !quiet } })}
                  >
                    {quiet ? <VolumeX size={14} /> : <Volume2 size={14} />}
                  </button>
                </div>
              )}
            </Fragment>
          ))}
        </div>
        <div ref={scroller} className="scroll" onScroll={follow(labels)}>
          <div
            className="sequence"
            ref={ruler}
            style={{ width: zoom * 100 + '%' }}
            onPointerDown={press}
            onClick={(e) => {
              // The keyboard. The pointer already selected on the way down.
              const item = !e.detail && itemAt(e)
              if (item) pick(item, item.start)
            }}
            onContextMenu={(e) => {
              if ((e.target as HTMLElement).closest('.flag')) return
              e.preventDefault()
              const point = { left: e.clientX, top: e.clientY, bottom: e.clientY }, id = itemAt(e)?.id
              // Where the menu comes with the press, the release would close it again.
              if (e.buttons) window.addEventListener('pointerup', () => setTimeout(() => openMenu(point, id)), { once: true })
              else openMenu(point, id)
            }}
            onDragOver={(e) => {
              if (shotAt(e)) e.preventDefault()
            }}
            onDrop={(e) => {
              const id = e.dataTransfer.getData('mattcut'), target = shotAt(e)
              if (!id || !target) return
              e.stopPropagation()
              replace(target, id)
            }}
          >
            <div
              className="ruler mono"
              style={{ backgroundSize: pos(tick / 5) + ' 100%' }}
            >
              {Array.from({ length: Math.ceil(len / tick) }, (_, i) => (
                <span key={i} style={{ left: pos(i * tick) }}>
                  {clock(i * tick)}
                  {tick < 1 && (i * tick) % 1 ? '.' + String((i * tick) % 1).split('.')[1] : ''}
                </span>
              ))}
              {markerTimes.map((t, index) => {
                const detail = markerDetails.get(t)
                const label = detail?.name ? detail.name + ' at ' + seconds(t) : 'Marker at ' + seconds(t)
                const alignRight = t > len * 0.86
                const neighbor = alignRight ? (markerTimes[index - 1] ?? 0) : (markerTimes[index + 1] ?? len)
                return (
                  <button
                    className={'flag' + (alignRight ? ' flag-end' : '')}
                    key={t}
                    title={label + ' (right-click to edit)'}
                    aria-label={label}
                    style={
                      {
                        left: pos(t),
                        '--marker-available': pos(Math.abs(neighbor - t)),
                        '--marker-color': detail?.color ?? defaultMarkerColor,
                      } as CSSProperties
                    }
                    onPointerDown={(event) => event.stopPropagation()}
                    onClick={() => jumpToMarker(t)}
                    onContextMenu={(event) => {
                      event.preventDefault()
                      jumpToMarker(t)
                      markerMenu.current?.open(event.currentTarget, t)
                    }}
                  >
                    <Bookmark size={13} fill="currentColor" aria-hidden="true" />
                    {detail?.name && <b>{detail.name}</b>}
                  </button>
                )
              })}
            </div>
            {rows.map(({ track, items }, index) => {
              const main = track.kind === 'main'
              return (
                <div
                  key={track.id}
                  className={main ? 'filmrow' : 'lane ' + lists[track.kind as keyof typeof lists]}
                  data-track={track.id}
                  style={lineOf(index)}
                >
                  {main && !items.length && <span className="emptyrow">Import a video or photo to start</span>}
                  {items.map((item, i) => {
                    const start = main && pending?.i === i - 1 ? pending.t : dragged?.id === item.id ? dragged.start : item.start
                    const end = main && pending?.i === i ? pending.t : start === item.start || main ? item.end : start + item.end - item.start
                    const next = main && items[i + 1]
                    return (
                      <TimelineItem
                        key={item.id}
                        item={item}
                        main={main}
                        clip={'clipId' in item ? visual.get(item.clipId) : undefined}
                        left={(start / len) * 100}
                        width={((end - start) / len) * 100}
                        selected={picked.has(item.id) || (!chosen.length && selected?.id === item.id)}
                        current={current?.id === item.id}
                        faded={!!(item.disabled || track.hidden)}
                        locked={!!(item.locked || track.locked)}
                        cut={!!next && next.start - item.end < tolerance && !track.locked && !item.locked && !next.locked}
                      />
                    )
                  })}
                </div>
              )
            })}
            <div className="soundrow" style={line(mainRow + 1)}>
              {p.song ? (
                <>
                  <div className="wavelabel">
                    <Music2 size={12} />
                    {p.song.name}
                  </div>
                  <svg
                    viewBox={
                      '0 0 ' +
                      Math.max(1, p.song.analysis.peaks.length * (len / p.song.buffer.duration)) +
                      ' 100'
                    }
                    preserveAspectRatio="none"
                  >
                    <path d={wave} fill="none" stroke="currentColor" strokeWidth=".88" />
                  </svg>
                </>
              ) : (
                <span className="emptyrow">Add music to detect beats</span>
              )}
            </div>
            <div className="markers" style={line(mainRow + 1)}>
              {beats.map((beat, i) => (
                <button
                  key={i}
                  aria-label={'Beat ' + (i + 1) + ' at ' + beat.time.toFixed(2) + 's'}
                  title={beat.time.toFixed(2) + 's · Jump to beat'}
                  className={(beat.manual ? 'manual ' : '') + (beat.strength > 0.7 ? 'loud' : '')}
                  style={{ left: pos(beat.time) }}
                  onClick={() => jump(beat.time)}
                />
              ))}
            </div>
            {box && <div className="selectbox" style={box} />}
            <div className="cursor" style={{ left: pos(Math.min(time, len)) }}>
              <div />
            </div>
          </div>
        </div>
      </div>
    </section>
  )
}
