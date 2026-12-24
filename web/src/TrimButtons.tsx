import { hint } from './shortcuts'

export type Trim = (edge: 'start' | 'end', ripple?: boolean) => void

/** Trims the item in the panel to the playhead. */
export function TrimButtons({ trim }: { trim: Trim }) {
  return (
    <>
      <div className="compactRow">
        <button type="button" className="soft" title={hint('Trim start', 'trimStart')} aria-label="Trim start" onClick={() => trim('start')}>
          Trim start
        </button>
        <button type="button" className="soft" title={hint('Trim end', 'trimEnd')} aria-label="Trim end" onClick={() => trim('end')}>
          Trim end
        </button>
      </div>
      <div className="compactRow">
        <button type="button" className="soft" title={hint('Ripple trim start', 'rippleStart')} aria-label="Ripple trim start" onClick={() => trim('start', true)}>
          Ripple trim start
        </button>
        <button type="button" className="soft" title={hint('Ripple trim end', 'rippleEnd')} aria-label="Ripple trim end" onClick={() => trim('end', true)}>
          Ripple trim end
        </button>
      </div>
    </>
  )
}
