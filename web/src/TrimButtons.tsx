export type Trim = (edge: 'start' | 'end', ripple?: boolean) => void

/** Trims the item in the panel to the playhead. */
export function TrimButtons({ trim }: { trim: Trim }) {
  return (
    <>
      <div className="compactRow">
        <button type="button" className="soft" title="Trim start ([)" aria-label="Trim start" onClick={() => trim('start')}>
          Trim start
        </button>
        <button type="button" className="soft" title="Trim end (])" aria-label="Trim end" onClick={() => trim('end')}>
          Trim end
        </button>
      </div>
      <div className="compactRow">
        <button type="button" className="soft" title="Ripple trim start (Q)" aria-label="Ripple trim start" onClick={() => trim('start', true)}>
          Ripple trim start
        </button>
        <button type="button" className="soft" title="Ripple trim end (W)" aria-label="Ripple trim end" onClick={() => trim('end', true)}>
          Ripple trim end
        </button>
      </div>
    </>
  )
}
