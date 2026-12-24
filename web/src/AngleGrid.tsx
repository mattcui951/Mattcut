import { useEffect, useRef, type CSSProperties } from 'react'
import type { Angle } from './angles'
import type { Scene, Segment } from './model'
import type { AngleGrid as Drawn } from './render'
import { hint, type CommandId } from './shortcuts'
import './angles.css'

type Props = {
  shot: Segment
  angles: Angle[]
  ratio: Scene['ratio']
  draw: (grid: Drawn | undefined) => void
  /** Shows an angle. With `cut` only from the playhead on. */
  choose: (angle: string, cut: boolean) => void
}
/** All cameras of a multicamera clip. One canvas has their pictures, with a button over each. */
export function AngleGrid({ shot, angles, ratio, draw, choose }: Props) {
  const canvas = useRef<HTMLCanvasElement>(null)
  const columns = angles.length > 4 ? 3 : 2, rows = Math.ceil(angles.length / columns)
  const [w, h] = ratio.split(':').map(Number), short = 180
  const ids = angles.map(({ id }) => id).join()
  useEffect(() => draw({ canvas: canvas.current!, segment: shot, angles: angles.map(({ id }) => id), columns }), [shot, ids, columns])
  useEffect(() => () => draw(undefined), [])
  return (
    <div className="angles" role="group" aria-label="Angles">
      <div className="angle-cells" style={{ '--ratio': (columns * w) / (rows * h), '--columns': columns, '--rows': rows } as CSSProperties}>
        <canvas ref={canvas} aria-hidden="true" width={Math.round((columns * short * w) / Math.min(w, h))} height={Math.round((rows * short * h) / Math.min(w, h))} />
        {angles.map(({ id, name }, i) => (
          <button
            key={id}
            type="button"
            aria-pressed={shot.angle === id}
            title={i < 9 ? hint(`Switch to angle ${i + 1}`, `angle${i + 1}` as CommandId) + '. ' + hint('Shift+click cuts here', `cutAngle${i + 1}` as CommandId) : 'Switch to this angle. Shift+click cuts here'}
            onClick={(e) => choose(id, e.shiftKey)}
          >
            <b>{i + 1}</b> <span>{name}</span>
          </button>
        ))}
      </div>
    </div>
  )
}
