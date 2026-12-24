import { memo, useLayoutEffect, useMemo, useState, type RefObject } from 'react'
import { thumbOf } from './compounds'
import type { DragView, Guides } from './dragging'
import type { Segment, Track } from './model'
import type { Switch } from './angles'
import type { Media, Project } from './project'
import type { AnyItem } from './selection'
import { TimelineItem } from './TimelineItem'
import { tolerance, trackRows } from './tracks'

const lists = { overlay: 'overlays', title: 'texts', caption: 'texts', audio: 'audio' } as const
const byStart = (a: AnyItem, b: AnyItem) => a.start - b.start
/** Whether a shot touches the next one, and both may be changed. */
const isCut = (shots: AnyItem[], i: number, locked: boolean) => {
  const shot = shots[i], next = shots[i + 1]
  return !!shot && !!next && !locked && !shot.locked && !next.locked && next.start - shot.end < tolerance
}
/** The line of the grid for a row. The music row sits between the main track and the sound tracks. */
export const lineOf = (index: number, mainRow: number) => ({ gridArea: index + (index > mainRow ? 3 : 2) + '/1' })

type RowProps = {
  track: Track
  line: number
  mainRow: number
  /** The length of the timeline in seconds. */
  len: number
  items: AnyItem[]
  /** The clip and the picture of each item. */
  clips: (Media | undefined)[]
  thumbs: (string | undefined)[]
  selected: string[]
  current?: string
  /** Times where the angle was switched during this playback. */
  switches: number[]
}
/** Lists count as the same when they hold the same things, because every edit makes new ones. */
function sameProps(a: RowProps, b: RowProps) {
  return (Object.keys(b) as (keyof RowProps)[]).every((key) => {
    const one = a[key], other = b[key]
    return one === other || (Array.isArray(one) && Array.isArray(other) && one.length === other.length && one.every((value, i) => value === other[i]))
  })
}

const TrackRow = memo(function TrackRow({ track, line, mainRow, len, items, clips, thumbs, selected, current, switches }: RowProps) {
  const main = track.kind === 'main', picked = new Set(selected)
  return (
    <div
      className={main ? 'filmrow' : 'lane ' + lists[track.kind as keyof typeof lists]}
      data-track={track.id}
      data-kind={track.kind}
      style={lineOf(line, mainRow)}
    >
      {main && !items.length && <span className="emptyrow">Import a video or photo to start</span>}
      {items.map((item, i) => {
        const locked = !!(item.locked || track.locked)
        return (
          <TimelineItem
            key={item.id}
            item={item}
            main={main}
            clip={clips[i]}
            thumb={thumbs[i]}
            left={(item.start / len) * 100}
            width={((item.end - item.start) / len) * 100}
            selected={picked.has(item.id)}
            current={current === item.id}
            faded={!!(item.disabled || track.hidden)}
            locked={locked}
            cut={main && isCut(items, i, locked)}
            joined={main && isCut(items, i - 1, locked)}
          />
        )
      })}
      {switches.map((time) => (
        <i key={time} className="switchline" style={{ left: (time / len) * 100 + '%' }} />
      ))}
    </div>
  )
}, sameProps)

type RowsProps = {
  p: Project
  len: number
  view: RefObject<DragView>
  chosen: string[]
  /** The shot to edit when nothing is chosen. */
  selected?: string
  current?: string
  switches: Switch[]
}
/** All tracks with their items. While an edge or a cut is dragged it shows the project as it will be. */
export const TrackRows = memo(function TrackRows({ p, len, view, chosen, selected, current, switches }: RowsProps) {
  const [preview, setPreview] = useState<Project | null>(null)
  useLayoutEffect(() => {
    view.current.preview = setPreview
  }, [view])
  const shown = preview ?? p
  const { tracks, segments, overlays, texts, audio, clips } = shown
  const byId = useMemo(() => new Map(clips.map((clip) => [clip.id, clip])), [clips])
  const rows = useMemo(() => {
    const items = new Map<string, AnyItem[]>([['main', segments]])
    for (const item of [...(overlays ?? []), ...(texts ?? []), ...(audio ?? [])] as AnyItem[]) {
      const row = items.get(item.track!)
      if (row) row.push(item)
      else items.set(item.track!, [item])
    }
    return trackRows(tracks).map(({ track }) => ({ track, items: [...(items.get(track.id) ?? [])].sort(byStart) }))
  }, [tracks, segments, overlays, texts, audio])
  const mainRow = rows.findIndex(({ track }) => track.kind === 'main')
  const picked = new Set(chosen.length || !selected ? chosen : [selected])
  return rows.map(({ track, items }, index) => {
    const media = items.map((item) => ('clipId' in item ? byId.get(item.clipId) : undefined))
    return (
      <TrackRow
        key={track.id}
        {...{ track, mainRow, len, items }}
        line={index}
        clips={media}
        thumbs={items.map((item, i) => (track.kind === 'main' && media[i] ? thumbOf(shown, item as Segment) : undefined))}
        selected={items.flatMap(({ id }) => (picked.has(id) ? [id] : []))}
        current={items.some(({ id }) => id === current) ? current : undefined}
        switches={switches.filter((one) => (one.track ?? 'main') === track.id).map(({ time }) => time)}
      />
    )
  })
})

/** The lines and the box of a drag, which follow every movement of the pointer. */
export function DragLines({ view, len, mainRow }: { view: RefObject<DragView>; len: number; mainRow: number }) {
  const [{ snap, insert, track, box }, setLines] = useState<Guides>({})
  useLayoutEffect(() => {
    view.current.lines = setLines
  }, [view])
  const pos = (time: number) => (time / len) * 100 + '%'
  return (
    <>
      {box && <div className="selectbox" style={box} />}
      {snap !== undefined && <div className="guide snapline" style={{ left: pos(snap) }} />}
      {insert !== undefined && <div className="insertline" style={{ ...lineOf(mainRow, mainRow), left: pos(insert) }} />}
      {track !== undefined && <div className="guide trackline" style={{ top: track }} />}
    </>
  )
}
