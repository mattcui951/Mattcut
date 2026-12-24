import type { CSSProperties } from 'react'
import { Gauge } from 'lucide-react'
import { cancelJobs, removeCached, useCache } from './cache'
import { canCopy, copyName, hasCopy, isLarge, makeCopies } from './copies'
import type { Media } from './project'
import './performance.css'

export const cannotStore = 'This browser cannot store working copies.'

/** Makes, cancels or removes the small copy of a video that the preview can show. */
export function CopyButton({ clip, report }: { clip: Media; report: (message: string) => void }) {
  const state = useCache()
  if (!canCopy(clip)) return null
  const name = copyName(clip), job = state.jobs.find((one) => one.name === name), done = hasCopy(state, clip)
  const label = `${job ? 'Cancel' : done ? 'Remove' : 'Make'} preview copy · ${clip.name}`
  return (
    <>
      <button
        className="copybutton"
        data-always={isLarge(clip) || job ? '' : undefined}
        data-done={done ? '' : undefined}
        title={state.supported === false ? cannotStore : label}
        aria-label={label}
        disabled={!state.supported}
        onClick={() => {
          if (job) cancelJobs([job.name])
          else if (done) void removeCached([name!])
          else void makeCopies([clip], report)
        }}
      >
        <Gauge size={14} />
      </button>
      {job && (
        <span
          className="copyring"
          role="progressbar"
          aria-label={'Preview copy · ' + clip.name}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={Math.round(job.progress * 100)}
          style={{ '--share': job.progress } as CSSProperties}
        />
      )}
    </>
  )
}
