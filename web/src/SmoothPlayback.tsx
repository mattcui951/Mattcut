import { memo, useId, useState, type CSSProperties } from 'react'
import { createPortal } from 'react-dom'
import { Gauge } from 'lucide-react'
import { cancelJobs, useCache } from './cache'
import { withoutCopy } from './copies'
import { cannotStore } from './CopyButton'
import { tip, type Command } from './ItemMenu'
import { usePartNames } from './parts'
import { besideAnchor } from './popover'
import type { Project } from './project'
import { partsOf } from './signatures'
import './performance.css'

/** What can be prepared so that a heavy project plays smoothly, and how far that is. */
export function SmoothPlayback({ p, commands, copy }: { p: Project; commands: Command[]; copy: () => void }) {
  const id = useId()
  const [position, setPosition] = useState<CSSProperties>()
  const state = useCache(), names = usePartNames(), { supported, entries, jobs, share, waiting } = state
  const all: Command[] = [...commands, { label: 'Make preview copies of large videos', off: !withoutCopy(state, p.clips).length, run: copy }]
  const rendered = names.filter((name) => name && entries.has(name)).length
  return (
    <>
      <button
        type="button"
        popoverTarget={id}
        aria-haspopup="dialog"
        title="Smooth playback"
        aria-label="Smooth playback"
        onClick={(e) => setPosition(besideAnchor(e.currentTarget.getBoundingClientRect()))}
      >
        <Gauge />
      </button>
      {createPortal(
        <div id={id} popover="auto" className="marker-menu link-menu smooth" role="dialog" aria-labelledby={id + '-title'} style={position}>
          <b id={id + '-title'}>Smooth playback</b>
          {all.map((command) => (
            <button key={command.label} type="button" title={supported === false ? cannotStore : tip(command)} disabled={!supported || command.off} onClick={command.run}>
              {command.label}
              {command.keys && <kbd>{command.keys}</kbd>}
            </button>
          ))}
          <p>{supported === false ? cannotStore : `${rendered} of ${names.length} parts rendered`}</p>
          {jobs.length > 0 && (
            <div className="jobs">
              <span id={id + '-job'}>{jobs[0].label}</span>
              <span>{Math.round(share * 100)}%</span>
              <progress aria-labelledby={id + '-job'} value={share} />
              {waiting && <p role="status">Waits while the video plays.</p>}
              <button type="button" className="soft" title="Stop making copies and rendered parts" onClick={() => cancelJobs()}>
                Cancel
              </button>
            </div>
          )}
        </div>,
        document.body,
      )}
    </>
  )
}

/** Lines on the ruler where the timeline is rendered. */
export const RenderedLines = memo(function RenderedLines({ duration, fps, length }: { duration: number; fps?: number; length: number }) {
  const { entries } = useCache(), names = usePartNames()
  const parts = partsOf({ duration, fps })
  return parts.map(({ index, start, end }) => {
    const name = names[index]
    return (
      name && entries.has(name) && (
        <i key={index} className="rendered" title="Rendered" aria-hidden="true" style={{ left: (start / length) * 100 + '%', width: ((end - start) / length) * 100 + '%' }} />
      )
    )
  })
})
