import { memo } from 'react'
import { Combine, LockKeyhole } from 'lucide-react'
import { seconds, type Media } from './project'
import type { Segment } from './model'
import { isAudio, isText, type AnyItem } from './selection'
import { captionText } from './titles'
import { Waveform } from './Waveform'

type Props = {
  item: AnyItem
  main: boolean
  clip?: Media
  /** The picture of the clip. */
  thumb?: string
  /** Position and width in percent of the timeline. */
  left: number
  width: number
  selected: boolean
  current: boolean
  faded: boolean
  locked: boolean
  /** The next shot starts where this one ends, and both may be changed. */
  cut?: boolean
  /** The same for the shot before. */
  joined?: boolean
}

/** One item on any track. The timeline handles its pointer events, so that 1,000 items need no handlers of their own. */
export const TimelineItem = memo(function TimelineItem({ item, main, clip, thumb, left, width, selected, current, faded, locked, cut, joined }: Props) {
  const label = isText(item) ? captionText(item) : isAudio(item) ? item.name : (clip?.name ?? 'Overlay')
  const length = item.end - item.start
  const title = main ? label + ' · ' + seconds(length) + (locked ? ' · Locked' : '') : label + ' · ' + seconds(item.start) + (locked ? ' · Locked' : '')
  const state = (selected ? ' selected' : '') + (current ? ' current' : '') + (faded ? ' faded' : '')
  const compound = clip?.kind === 'compound' && <Combine size={12} aria-label="Compound clip" />
  return (
    <div className={(main ? 'filmstrip' : 'item') + state} data-item={item.id} style={{ left: left + '%', width: width + '%' }}>
      <button title={title} aria-pressed={selected}>
        {main ? (
          <>
            <span className="striptext">
              {locked && <LockKeyhole size={12} />}
              {compound}
              <span>{label}</span>
            </span>
            {(item as Segment).visualKeyframes?.map((key) => (
              <i key={key.time} className="shotKey" style={{ left: Math.min(98, (100 * key.time) / length) + '%' }} />
            ))}
            <span className="stripframes" style={{ backgroundImage: thumb ? 'url("' + thumb + '")' : 'none' }} />
          </>
        ) : (
          <>
            {isAudio(item) && <Waveform item={item} />}
            {locked && <LockKeyhole size={12} />}
            {compound}
            <span>{label}</span>
          </>
        )}
      </button>
      {!locked && !joined && <div className="edge" data-edge="start" title="Drag to trim the start" />}
      {!locked && !cut && <div className="edge" data-edge="end" title="Drag to trim the end" />}
      {cut && <div className="handle" title="Drag to adjust cut" />}
    </div>
  )
})
