import { memo } from 'react'
import { LockKeyhole } from 'lucide-react'
import type { AudioItem } from './audio'
import type { Media } from './project'
import { seconds } from './project'
import type { Segment } from './model'
import { captionText, type TextCue } from './titles'
import { Waveform } from './Waveform'

export type AnyItem = Segment | TextCue | AudioItem
export const isText = (item: AnyItem): item is TextCue => 'kind' in item
export const isAudio = (item: AnyItem): item is AudioItem => 'file' in item

type Props = {
  item: AnyItem
  main: boolean
  clip?: Media
  /** Position and width in percent of the timeline. */
  left: number
  width: number
  selected: boolean
  current: boolean
  faded: boolean
  locked: boolean
  /** The next shot starts where this one ends, and both may be changed. */
  cut?: boolean
}

/** One item on any track. The timeline handles its pointer events, so that 1,000 items need no handlers of their own. */
export const TimelineItem = memo(function TimelineItem({ item, main, clip, left, width, selected, current, faded, locked, cut }: Props) {
  const label = isText(item) ? captionText(item) : isAudio(item) ? item.name : (clip?.name ?? 'Overlay')
  const length = item.end - item.start
  const title = main ? label + ' · ' + seconds(length) + (locked ? ' · Locked' : '') : label + ' · ' + seconds(item.start) + (locked ? ' · Locked' : '')
  const state = (selected ? ' selected' : '') + (current ? ' current' : '') + (faded ? ' faded' : '')
  return (
    <div className={(main ? 'filmstrip' : 'item') + state} data-item={item.id} style={{ left: left + '%', width: width + '%' }}>
      <button title={title} aria-pressed={selected}>
        {main ? (
          <>
            <span className="striptext">
              {locked && <LockKeyhole size={12} />}
              <span>{label}</span>
            </span>
            {(item as Segment).visualKeyframes?.map((key) => (
              <i key={key.time} className="shotKey" style={{ left: Math.min(98, (100 * key.time) / length) + '%' }} />
            ))}
            <span className="stripframes" style={{ backgroundImage: clip ? 'url("' + clip.thumb + '")' : 'none' }} />
          </>
        ) : (
          <>
            {isAudio(item) && <Waveform item={item} />}
            {locked && <LockKeyhole size={12} />}
            <span>{label}</span>
          </>
        )}
      </button>
      {cut && <div className="handle" title="Drag to adjust cut" />}
    </div>
  )
})
