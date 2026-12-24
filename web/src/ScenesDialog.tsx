import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { X } from 'lucide-react'
import type { Clip, Segment } from './model'
import type { FrameScore } from './scene-score'
import { findCuts, sensitivities, usedRange, type Sensitivity } from './scenes'
import { work } from './work'
import type { SceneRequest } from './scene-worker'

const names: Record<Sensitivity, string> = { low: 'Low', medium: 'Medium', high: 'High' }

/** Looks for hard cuts inside a shot and offers to split it there. */
export function ScenesDialog({ clip, shot, split, close }: { clip: Clip; shot: Segment; split: (cuts: number[]) => void; close: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null), search = useRef<AbortController>(null)
  const [sensitivity, choose] = useState<Sensitivity>('medium')
  const [progress, setProgress] = useState<number>()
  const [frames, setFrames] = useState<FrameScore[]>()
  const [problem, setProblem] = useState('')
  useLayoutEffect(() => dialog.current!.showModal(), [])
  useEffect(() => () => search.current?.abort(), [])
  const cuts = frames && findCuts(frames, sensitivity)

  async function find() {
    const control = new AbortController()
    search.current = control
    setProblem('')
    setProgress(0)
    const [from, to] = usedRange(clip, shot)
    try {
      const worker = new Worker(new URL('./scene-worker.ts', import.meta.url), { type: 'module' })
      const job: SceneRequest = { url: new URL(clip.url, document.baseURI).href, from, to }
      setFrames(await work<FrameScore[]>(worker, job, setProgress, control.signal))
    } catch (error) {
      if (!control.signal.aborted) setProblem((error as Error).message)
    }
    setProgress(undefined)
  }

  return (
    <dialog className="modal batch" ref={dialog} aria-label="Split at scene changes" onKeyDown={(e) => e.stopPropagation()} onClose={close}>
      <header>
        <h2>Split at scene changes</h2>
        <button type="button" title="Close" onClick={() => dialog.current!.close()}>
          <X />
        </button>
      </header>
      <label>
        Sensitivity
        <select value={sensitivity} onChange={(e) => choose(e.target.value as Sensitivity)}>
          {(Object.keys(sensitivities) as Sensitivity[]).map((one) => (
            <option key={one} value={one}>
              {names[one]}
            </option>
          ))}
        </select>
      </label>
      {progress !== undefined ? (
        <>
          <progress max={1} value={progress} aria-label="Search progress" />
          <button className="soft wide" onClick={() => search.current!.abort()}>
            Cancel
          </button>
        </>
      ) : cuts ? (
        <>
          <p role="status">{cuts.length ? `${cuts.length} scene ${cuts.length === 1 ? 'change' : 'changes'} found.` : 'No scene changes found.'}</p>
          <div className="filetools">
            {cuts.length > 0 && (
              <button
                className="primary"
                onClick={() => {
                  split(cuts)
                  dialog.current!.close()
                }}
              >
                Split
              </button>
            )}
            <button className="soft" onClick={() => dialog.current!.close()}>
              Cancel
            </button>
          </div>
        </>
      ) : (
        <button className="primary wide" onClick={() => void find()}>
          Find scene changes
        </button>
      )}
      {problem && <p role="alert">{problem}</p>}
    </dialog>
  )
}
