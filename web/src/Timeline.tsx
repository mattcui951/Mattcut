import { useRef, useState, useEffect, useMemo, type CSSProperties, type PointerEvent } from 'react'
import { captionText } from './titles'
import {
  Scissors,
  Layers,
  Type,
  Bookmark,
  LockKeyhole,
  LockKeyholeOpen,
  Trash2,
  Plus,
  Minus,
  Maximize,
  Film,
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
import { decodeAudioFile, decodeCameraAudio, type AudioItem } from './audio'
import { MarkerMenu, type MarkerMenuHandle } from './MarkerMenu'
import { defaultMarkerColor } from './markers'
import { mainLocked, patchTrack } from './tracks'
type LaneItem = { id: string; start: number; end: number; label: string; locked?: boolean; audio?: AudioItem }
function Waveform({ item }: { item: AudioItem }) {
  const [path, setPath] = useState('')
  useEffect(() => {
    let live = true
    async function sample() {
      const buffer = item.loopDuration
        ? await decodeCameraAudio(item.file, item.loopDuration)
        : await decodeAudioFile(item.file)
      if (!buffer || !live) return
      const data = buffer.getChannelData(0)
      const count = Math.min(2200, Math.max(140, Math.ceil((item.end - item.start) * 90)))
      const step = ((item.end - item.start) * (item.speed ?? 1) * buffer.sampleRate) / count
      const columns = []
      for (let i = 0; i < count; i++) {
        const start = item.offset * buffer.sampleRate + i * step
        let amplitude = 0
        for (let j = 0; j < step; j += Math.max(1, step / 40)) {
          const pos = Math.floor(start + j)
          amplitude = Math.max(amplitude, Math.abs(data[item.loopDuration ? pos % data.length : pos] || 0))
        }
        const h = Math.min(9, Math.max(0.5, amplitude * 12))
        columns.push('M' + i + ' ' + (10 - h).toFixed(1) + 'v' + (h * 2).toFixed(1))
      }
      setPath(columns.join(''))
    }
    void sample().catch(() => setPath(''))
    return () => {
      live = false
    }
  }, [item])
  return (
    <svg
      aria-hidden="true"
      viewBox={'0 0 ' + Math.min(2200, Math.max(140, Math.ceil((item.end - item.start) * 90))) + ' 20'}
      preserveAspectRatio="none"
    >
      <path d={path} fill="none" stroke="currentColor" />
    </svg>
  )
}
type Lane = { key: 'overlays' | 'texts' | 'audio'; tool: string; label: string; items: LaneItem[] }
function lanesFor(p: Project) {
  const lanes: Lane[] = []
  function add(key: Lane['key'], tool: string, label: string, items: LaneItem[]) {
    for (const item of items.sort((a, b) => a.start - b.start)) {
      let lane = lanes.find((l) => l.label === label && l.items.at(-1)!.end <= item.start)
      if (!lane) {
        lane = { key, tool, label, items: [] }
        lanes.push(lane)
      }
      lane.items.push(item)
    }
  }
  add(
    'overlays',
    'Clip',
    'Overlay',
    (p.overlays ?? []).map((c) => ({
      ...c,
      label: p.clips.find((x) => x.id === c.clipId)?.name ?? 'Overlay',
    })),
  )
  for (const kind of ['title', 'caption'])
    add(
      'texts',
      'Text',
      kind === 'title' ? 'Title' : 'Caption',
      (p.texts ?? []).filter((c) => c.kind === kind).map((c) => ({ ...c, label: captionText(c) })),
    )
  add(
    'audio',
    'Audio',
    'Audio',
    (p.audio ?? []).map((c) => ({ ...c, label: c.name, audio: c })),
  )
  return lanes
}
type Props = {
  report: (s: string) => void
  edit: (p: Project, t?: number) => boolean
  pickLane: (kind: string, id: string, t: number) => void
  tool: string
  activeId: string
  p: Project
  time: number
  selected?: Segment
  playing: boolean
  seek: (t: number) => void
  select: (id: string) => void
  split: () => void
  lock: () => void
  remove: () => void
  move: (n: 1 | -1) => void
  beat: () => void
  resize: (i: number, t: number) => void
  replace: (target: string, id: string) => void
  mute: boolean
  toggleMute: () => void
}
export function Timeline({
  report,
  edit,
  pickLane,
  tool,
  activeId,
  p,
  time,
  selected,
  playing,
  seek,
  select,
  split,
  lock,
  remove,
  move,
  beat,
  resize,
  replace,
  mute,
  toggleMute,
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
  const overlay = selected && p.overlays?.includes(selected)
  const active = overlay ? selected : atTime(p.segments, time)
  const locked = !overlay && mainLocked(p)
  const lanes = useMemo(() => lanesFor(p), [p.segments, p.audio, p.texts, p.overlays, p.clips])
  const [dragged, dragTo] = useState<{ id: string; start: number } | null>(null)
  const aux =
    (tool === 'Audio' && p.audio?.some((s) => s.id === activeId)) ||
    (tool === 'Text' && p.texts?.some((s) => s.id === activeId))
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
  const segmentIndex = p.segments.findIndex((s) => s.id === selected?.id)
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
    const x = pointerTime(e.clientX)
    const seg = atTime(p.segments, x)
    if (seg) select(seg.id)
    seek(x)
    const target = e.currentTarget
    target.setPointerCapture(e.pointerId)
    target.onpointermove = (m) => {
      if (target.hasPointerCapture(m.pointerId)) {
        const t = pointerTime(m.clientX)
        select(atTime(p.segments, t)?.id ?? '')
        seek(t)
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
  function moveLane(e: PointerEvent<HTMLButtonElement>, lane: Lane, item: LaneItem) {
    if (e.button !== 0) return
    const el = e.currentTarget,
      x = e.clientX
    const initial = clamp(pointerTime(x), item.start, item.end - 0.001)
    pickLane(lane.tool, item.id, initial)
    if (item.locked) return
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
          { ...p, [lane.key]: p[lane.key]!.map((s) => (s.id === item.id ? { ...s, start, end } : s)) },
          start,
        )
      }
      dragTo(null)
    }
    el.onlostpointercapture = () => {
      dragTo(null)
      el.onpointermove = null
      el.onpointerup = null
    }
  }
  const near = beats.some((b) => Math.abs(b.time - time) < 0.055)
  return (
    <section className="timeline">
      <div className="tools">
        <Sequences p={p} time={time} edit={edit} report={report} />
        <i className="divider" />
        <button
          title="Split at playhead (B)"
          onClick={split}
          disabled={
            !!aux ||
            locked ||
            !active ||
            active.locked ||
            time - active.start < 0.06 ||
            active.end - time < 0.06
          }
        >
          <Scissors /> <span>Split</span>
        </button>
        <button
          title="Move shot earlier"
          disabled={
            !!aux || locked || segmentIndex < 1 || selected?.locked || p.segments[segmentIndex - 1]?.locked
          }
          onClick={() => move(-1)}
        >
          <ChevronsLeft />
        </button>
        <button
          title="Move shot later"
          disabled={
            !!aux ||
            locked ||
            segmentIndex < 0 ||
            segmentIndex >= p.segments.length - 1 ||
            selected?.locked ||
            p.segments[segmentIndex + 1]?.locked
          }
          onClick={() => move(1)}
        >
          <ChevronsRight />
        </button>
        <button
          title={selected?.locked ? 'Unlock shot (L)' : 'Keep this shot when recutting (L)'}
          onClick={lock}
          disabled={!!aux || locked || !selected}
          className={selected?.locked ? 'lit' : ''}
        >
          {selected?.locked ? <LockKeyhole /> : <LockKeyholeOpen />}
        </button>
        <button
          title="Remove shot (Delete)"
          disabled={!aux && (locked || !selected || selected.locked)}
          onClick={remove}
        >
          <Trash2 />
        </button>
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
          title="Snap cuts to beats"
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
        className={'trackbody ' + (lanes.length ? 'extra' : '')}
        style={{ '--rowCount': lanes.length } as React.CSSProperties}
      >
        <div className="tracklabels">
          <div className="stub mono">{p.fps ?? 30} FPS</div>
          <div>
            <Film />
            Video
            <button
              className="tracklock"
              title={mainLocked(p) ? 'Unlock video track' : 'Lock video track'}
              onClick={() => edit(patchTrack(p, 'main', { locked: !mainLocked(p) }))}
            >
              {mainLocked(p) ? <LockKeyhole size={14} /> : <LockKeyholeOpen size={14} />}
            </button>
          </div>
          <div>
            <Music2 />
            Music
            <button title={mute ? 'Unmute preview' : 'Mute preview'} onClick={toggleMute}>
              {mute ? <VolumeX size={15} /> : <Volume2 size={15} />}
            </button>
          </div>
          {lanes.map((lane, i) => (
            <div key={i}>
              {lane.key === 'audio' ? <Music2 /> : lane.key === 'texts' ? <Type /> : <Layers />}
              {lane.label}
            </div>
          ))}
        </div>
        <div ref={scroller} className="scroll">
          <div className="sequence" ref={ruler} style={{ width: zoom * 100 + '%' }}>
            <div
              className="ruler mono"
              onPointerDown={scrub}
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
            <div className="filmrow">
              {!p.segments.length && <span className="emptyrow">Import a video or photo to start</span>}
              {p.segments.map((s, i) => {
                const clip = visual.get(s.clipId),
                  next = p.segments[i + 1]
                const start = pending?.i === i - 1 ? pending.t : s.start,
                  end = pending?.i === i ? pending.t : s.end
                return (
                  <div
                    key={s.id}
                    title={clip?.name + ' · ' + seconds(end - start) + (s.locked ? ' · Locked' : '')}
                    className={
                      'filmstrip ' +
                      (selected?.id === s.id ? 'selected ' : '') +
                      (active?.id === s.id ? 'current' : '')
                    }
                    style={{ left: pos(start), width: pos(end - start) }}
                    onPointerDown={(e) => {
                      pickLane(
                        tool === 'Audio' ? 'Audio' : tool === 'Text' ? 'Clip' : tool,
                        tool === 'Audio' ? '' : s.id,
                        clamp(pointerTime(e.clientX), s.start, s.end - 0.001),
                      )
                      select(s.id)
                    }}
                    onDragOver={(e) => e.preventDefault()}
                    onDrop={(e) => {
                      const id = e.dataTransfer.getData('mattcut')
                      if (id) {
                        e.stopPropagation()
                        replace(s.id, id)
                      }
                    }}
                  >
                    <div className="striptext">
                      {s.locked && <LockKeyhole size={12} />}
                      <span>{clip?.name}</span>
                    </div>
                    {s.visualKeyframes?.map((k) => (
                      <i
                        key={k.time}
                        className="shotKey"
                        style={{ left: Math.min(98, (100 * k.time) / (end - start)) + '%' }}
                      />
                    ))}
                    <div
                      className="stripframes"
                      style={{ backgroundImage: clip ? 'url("' + clip.thumb + '")' : 'none' }}
                    />
                    {next && !mainLocked(p) && !s.locked && !next.locked && (
                      <div className="handle" title="Drag to adjust cut" onPointerDown={(e) => trim(e, i)} />
                    )}
                  </div>
                )
              })}
            </div>
            <div className="soundrow" onPointerDown={scrub}>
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
            <div className="markers">
              {beats.map((beat, i) => (
                <button
                  key={i}
                  aria-label={'Beat ' + (i + 1) + ' at ' + beat.time.toFixed(2) + 's'}
                  title={beat.time.toFixed(2) + 's · Jump to beat'}
                  className={(beat.manual ? 'manual ' : '') + (beat.strength > 0.7 ? 'loud' : '')}
                  style={{ left: pos(beat.time) }}
                  onClick={() => {
                    select(atTime(p.segments, beat.time)?.id ?? '')
                    seek(beat.time)
                  }}
                />
              ))}
            </div>
            {lanes.map((lane, i) => (
              <div className={'lane ' + lane.key} key={i} style={{ gridArea: i + 4 + '/1' }}>
                {lane.items.map((item) => (
                  <button
                    key={item.id}
                    title={item.label + ' · ' + seconds(item.start)}
                    aria-pressed={
                      lane.tool === 'Clip' ? !aux && selected?.id === item.id : activeId === item.id
                    }
                    style={{
                      left: pos(dragged?.id === item.id ? dragged.start : item.start),
                      width: pos(item.end - item.start),
                    }}
                    onPointerDown={(e) => moveLane(e, lane, item)}
                    onClick={(e) => {
                      if (!e.detail) pickLane(lane.tool, item.id, item.start)
                    }}
                  >
                    {item.audio && <Waveform item={item.audio} />}
                    <span>{item.label}</span>
                  </button>
                ))}
              </div>
            ))}
            <div className="cursor" style={{ left: pos(Math.min(time, len)) }}>
              <div onPointerDown={scrub} />
            </div>
          </div>
        </div>
      </div>
    </section>
  )
}
