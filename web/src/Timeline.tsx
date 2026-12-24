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
  MousePointer2,
  ScanEye,
  Slice,
} from 'lucide-react'
import { atTime, clamp, clock, seconds, type Project } from './project'
import type { Segment } from './model'
import type { Switch } from './angles'
import { thumbOf } from './compounds'
import { Sequences } from './SequenceSwitcher'
import { MarkerMenu, type MarkerMenuHandle } from './MarkerMenu'
import { defaultMarkerColor } from './markers'
import { arrange } from './editing'
import { LinkMenu } from './LinkMenu'
import { mainLocked, tolerance, trackRows } from './tracks'
import { TimelineItem } from './TimelineItem'
import type { Command } from './ItemMenu'
import { followAndScroll, followPointer } from './gesture'
import { useWheel } from './wheel'
import { useDragging, type EditMain } from './dragging'
import { snapPoints, snapTo } from './items'
import { withCommand } from './popover'
import { allItems, selectBox, selectRange, toggleSelected, wholeGroups, type AnyItem } from './selection'
import { TrackLabel } from './TrackLabel'
import { hint } from './shortcuts'
import './timeline.css'

const lists = { overlay: 'overlays', title: 'texts', caption: 'texts', audio: 'audio' } as const
const byStart = (a: AnyItem, b: AnyItem) => a.start - b.start
/** Whether a shot touches the next one, and both may be changed. */
const isCut = (shots: AnyItem[], i: number, locked: boolean) => {
  const shot = shots[i], next = shots[i + 1]
  return !!shot && !!next && !locked && !shot.locked && !next.locked && next.start - shot.end < tolerance
}

type Props = {
  report: (s: string) => void
  edit: (p: Project, t?: number) => boolean
  editMain: EditMain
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
  /** Whether a click cuts instead of selecting. */
  blade: boolean
  setBlade: (on: boolean) => void
  /** Cuts one item, or everything that is not locked. */
  cut: (time: number, id?: string) => void
  /** Whether the preview shows the time under the pointer. */
  hovering: boolean
  setHovering: (on: boolean) => void
  /** Shows a time in the preview without moving the playhead, or returns to the playhead. */
  peek: (time?: number) => void
  /** Moves the playhead with sound, if that is chosen. */
  hear: (time: number) => void
  /** The scroll position stays at the same time when this changes. */
  layout: string
  menu: ReactNode
  openMenu: (anchor: Pick<DOMRect, 'left' | 'top' | 'bottom'>, id?: string) => void
  move: (n: 1 | -1) => void
  beat: () => void
  replace: (target: string, id: string) => void
  openCompound: (shot: Segment) => void
  leave: () => void
  /** Switches of the angle during playback, before they become cuts. */
  switches: Switch[]
}
export function Timeline({
  report,
  edit,
  editMain,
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
  blade,
  setBlade,
  cut: cutAt,
  hovering,
  setHovering,
  peek,
  hear,
  layout,
  menu,
  openMenu,
  move,
  beat,
  replace,
  openCompound,
  leave,
  switches,
}: Props) {
  const [zoom, setZoom] = useState(1),
    [snap, setSnap] = useState(true)
  const scroller = useRef<HTMLDivElement>(null),
    ruler = useRef<HTMLDivElement>(null)
  const body = useRef<HTMLDivElement>(null)
  useWheel(body, scroller, zoom, setZoom)
  const { preview, guides, dragItem, dragEdge, dragCut } = useDragging({ p, time, snap, chosen, choose, pick, edit, editMain, report, scroller, sheet: ruler })
  const { tracks, segments, overlays, texts, audio } = preview ?? p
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
  const [room, setRoom] = useState(0)
  useLayoutEffect(() => {
    const watch = new ResizeObserver(() => setRoom(scroller.current!.clientWidth))
    watch.observe(scroller.current!)
    return () => watch.disconnect()
  }, [])
  const tick = [0.25, 0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 1800].find((n) => {
    // The labels are 10.5 px high at most, and each character is 0.6 times as wide.
    const letters = clock(len).length + (n < 1 ? String(n).length - 1 : 0)
    return len / n / zoom < 18 && (n / len) * room * zoom >= letters * 6.3 + 8
  }) ?? 3600
  const picked = useMemo(() => new Set(chosen), [chosen])
  const current = selected?.track ? selected : atTime(p.segments, time)
  // Moving a shot along the main track works on one shot at a time.
  const single = selected && !selected.track && (chosen.length ? chosen.length === 1 && chosen[0] === selected.id : true) ? selected : undefined
  const allLocked = lock.label === 'Unlock'
  const rows = useMemo(() => {
    const items = new Map<string, AnyItem[]>([['main', segments]])
    for (const item of [...(overlays ?? []), ...(texts ?? []), ...(audio ?? [])] as AnyItem[]) {
      const row = items.get(item.track!)
      if (row) row.push(item)
      else items.set(item.track!, [item])
    }
    return trackRows(tracks).map(({ track, name }) => ({ track, name, items: [...(items.get(track.id) ?? [])].sort(byStart) }))
  }, [tracks, segments, overlays, texts, audio])
  const mainRow = rows.findIndex(({ track }) => track.kind === 'main')
  const extra = rows.length - 1
  const labels = useRef<HTMLDivElement>(null)
  const level = useRef(0)
  const follow = (other: RefObject<HTMLElement | null>) => (e: UIEvent<HTMLElement>) => {
    const { scrollTop } = e.currentTarget
    // The answer to our own change comes late, and must not take a new place back.
    if (!other.current || scrollTop === level.current) return
    level.current = scrollTop
    other.current.scrollTop = scrollTop
  }
  // The main track, and the music below it, are in view when a project opens.
  useLayoutEffect(() => {
    const el = scroller.current
    const [film, sound] = ['.filmrow', '.soundrow'].map((name) => el?.querySelector<HTMLElement>(name))
    if (!el || !film || !sound) return
    el.scrollTop = Math.min(sound.offsetTop + sound.offsetHeight - el.clientHeight, film.offsetTop - ruler.current!.offsetTop - 40)
  }, [])
  const scrolled = useRef<{ left: number; top: number }>(undefined)
  useLayoutEffect(() => {
    if (!scrolled.current) return
    const el = scroller.current!, { left, top } = scrolled.current
    el.scrollLeft = left * el.scrollWidth
    el.scrollTop = top
    // Otherwise a late scroll event of the labels takes the rows back to where the labels were.
    labels.current!.scrollTop = el.scrollTop
  }, [layout])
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
        hear(pointerTime(m.clientX))
      }
    }
    target.onlostpointercapture = () => {
      target.onpointermove = null
    }
  }

  /** Selects everything a rectangle touches. A click on an empty place clears the selection and moves the playhead. */
  function drawBox(e: PointerEvent<HTMLElement>) {
    const add = withCommand(e), touch = e.pointerType === 'touch'
    const bounds = () => ruler.current!.getBoundingClientRect()
    const from = { x: e.clientX - bounds().left, y: e.clientY - bounds().top }
    let rect = { left: 0, top: 0, width: 0, height: 0 }
    followAndScroll(e, 4, scroller.current!, {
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
    if (blade) {
      const { clientX, shiftKey } = e
      if (item || shiftKey) followPointer(e, 6, { move() {}, end: (moved, up) => up && !moved && cutAt(bladeTime(clientX), shiftKey ? undefined : item!.id) })
      return
    }
    if (!item) {
      drawBox(e)
      return
    }
    const edge = target.closest<HTMLElement>('.edge')?.dataset.edge
    if (target.closest('.handle')) dragCut(e, p.segments.indexOf(item as Segment))
    else if (edge) dragEdge(e, item, edge as 'start' | 'end')
    else if (withCommand(e)) choose(toggleSelected(p, chosen, item.id))
    else if (e.shiftKey) choose(selectRange(p, chosen.at(-1), item.id))
    else if (e.pointerType === 'touch' && !picked.has(item.id)) {
      // A finger scrolls. Only a tap selects.
      followPointer(e, 10, { move() {}, end: (moved, up) => up && !moved && pick(item, pointerTime(up.clientX)) })
    } else dragItem(e, item)
  }
  const knife = useRef<HTMLDivElement>(null)
  /** Where the blade cuts: on a frame, or on a point to snap to. */
  function bladeTime(x: number) {
    const t = pointerTime(x), fps = p.fps ?? 30
    const near = snap && snapTo(snapPoints(p, [], time), [t], (8 * len) / ruler.current!.clientWidth)
    return near ? near.at : Math.round(t * fps) / fps
  }
  /** The line moves without a render, because it follows every movement of the pointer. */
  function showBlade(e: PointerEvent<HTMLElement>) {
    const el = knife.current
    if (!el) return
    el.hidden = e.pointerType === 'touch' || !itemAt(e)
    if (!el.hidden) el.style.left = pos(bladeTime(e.clientX))
  }
  const glance = useRef<HTMLDivElement>(null)
  function lookAway() {
    if (!glance.current || glance.current.hidden) return
    glance.current.hidden = true
    peek()
  }
  function look(e: PointerEvent<HTMLElement>) {
    if (!hovering || !glance.current || e.pointerType !== 'mouse' || e.buttons || playing || !p.duration) return
    const t = pointerTime(e.clientX)
    glance.current.hidden = false
    glance.current.style.left = pos(t)
    peek(t)
  }
  const away = useRef(lookAway)
  away.current = lookAway
  useEffect(() => {
    if (!hovering || playing) return
    const key = () => away.current()
    window.addEventListener('keydown', key, true)
    return () => {
      window.removeEventListener('keydown', key, true)
      away.current()
    }
  }, [hovering, playing])
  function itemAt(e: { target: EventTarget }) {
    const id = (e.target as HTMLElement).closest<HTMLElement>('[data-item]')?.dataset.item
    return id === undefined ? undefined : allItems(p).find((item) => item.id === id)
  }
  function pick(item: AnyItem, t: number) {
    choose([item.id])
    seek(clamp(t, item.start, item.end - 0.001))
  }

  function toggleMagnet() {
    try {
      const next = { ...p, magnet: !p.magnet }
      if (p.magnet) edit(next)
      else editMain(arrange(next, p.segments))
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
        <Sequences p={p} time={time} edit={edit} report={report} leave={leave} />
        <i className="divider" />
        <div className="toolpair" role="group" aria-label="Tool">
          <button title={hint('Select', 'select')} aria-label="Select" aria-pressed={!blade} className={blade ? '' : 'lit'} onClick={() => setBlade(false)}>
            <MousePointer2 />
          </button>
          <button title={hint('Blade', 'blade')} aria-label="Blade" aria-pressed={blade} className={blade ? 'lit' : ''} onClick={() => setBlade(true)}>
            <Slice />
          </button>
        </div>
        <button
          title={hint('Split at playhead', 'split')}
          aria-label="Split"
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
          title={hint(single ? (allLocked ? 'Unlock shot' : 'Keep this shot when recutting') : lock.label, 'lock')}
          onClick={lock.run}
          disabled={lock.off}
          className={allLocked ? 'lit' : ''}
        >
          {allLocked ? <LockKeyhole /> : <LockKeyholeOpen />}
        </button>
        <button title={hint(chosen.length > 1 ? 'Delete' : 'Remove shot', 'remove')} disabled={remove.off} onClick={remove.run}>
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
          title={hint('Toggle beat marker', 'beat')}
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
        <LinkMenu follow={p.follow} change={(follow) => edit({ ...p, follow })} />
        <button
          title="Snap to cuts, beats and markers"
          aria-label="Snap"
          aria-pressed={snap}
          onClick={() => setSnap(!snap)}
          className={snap ? 'lit' : ''}
        >
          <Magnet />
        </button>
        <button
          title={hint('Preview under pointer', 'hover')}
          aria-label="Preview under pointer"
          aria-pressed={hovering}
          onClick={() => setHovering(!hovering)}
          className={hovering ? 'lit' : ''}
        >
          <ScanEye />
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
        ref={body}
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
        <div ref={scroller} className="scroll" onScroll={(e) => {
          follow(labels)(e)
          const { scrollLeft, scrollWidth, scrollTop, scrollHeight, clientHeight } = e.currentTarget
          // A higher timeline may have no room to scroll. The place then counts again when it gets lower.
          const end = scrollTop >= scrollHeight - clientHeight - 1
          scrolled.current = { left: scrollLeft / scrollWidth, top: end ? Math.max(scrollTop, scrolled.current?.top ?? 0) : scrollTop }
        }}>
          <div
            className={'sequence' + (blade ? ' blade' : '')}
            ref={ruler}
            style={{ width: zoom * 100 + '%' }}
            onPointerDown={(e) => {
              lookAway()
              press(e)
            }}
            onPointerMove={(e) => {
              showBlade(e)
              look(e)
            }}
            onPointerLeave={() => {
              if (knife.current) knife.current.hidden = true
              lookAway()
            }}
            onClick={(e) => {
              // The keyboard. The pointer already selected on the way down.
              const item = !e.detail && itemAt(e)
              if (item) pick(item, item.start)
            }}
            onDoubleClick={(e) => {
              const item = !blade && itemAt(e)
              if (item && 'clipId' in item && visual.get(item.clipId)?.kind === 'compound') openCompound(item)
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
                  data-kind={track.kind}
                  style={lineOf(index)}
                >
                  {main && !items.length && <span className="emptyrow">Import a video or photo to start</span>}
                  {items.map((item, i) => {
                    const locked = !!(item.locked || track.locked)
                    const cut = main && isCut(items, i, locked)
                    const clip = 'clipId' in item ? visual.get(item.clipId) : undefined
                    return (
                      <TimelineItem
                        key={item.id}
                        item={item}
                        main={main}
                        clip={clip}
                        thumb={main && clip ? thumbOf(p, item as Segment) : undefined}
                        left={(item.start / len) * 100}
                        width={((item.end - item.start) / len) * 100}
                        selected={picked.has(item.id) || (!chosen.length && selected?.id === item.id)}
                        current={current?.id === item.id}
                        faded={!!(item.disabled || track.hidden)}
                        locked={locked}
                        cut={cut}
                        joined={main && isCut(items, i - 1, locked)}
                      />
                    )
                  })}
                  {switches.filter((one) => (one.track ?? 'main') === track.id).map((one) => (
                    <i key={one.time} className="switchline" style={{ left: pos(one.time) }} />
                  ))}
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
            {/* It stays in the page, so that turning this off can still return the preview to the playhead. */}
            <div ref={glance} className="guide glance" hidden />
            {blade && <div ref={knife} className="guide snapline bladeline" hidden />}
            {box && <div className="selectbox" style={box} />}
            {guides.snap !== undefined && <div className="guide snapline" style={{ left: pos(guides.snap) }} />}
            {guides.insert !== undefined && <div className="insertline" style={{ ...line(mainRow), left: pos(guides.insert) }} />}
            {guides.track !== undefined && <div className="guide trackline" style={{ top: guides.track }} />}
            <div className="cursor" style={{ left: pos(Math.min(time, len)) }}>
              <div />
            </div>
          </div>
        </div>
      </div>
    </section>
  )
}
