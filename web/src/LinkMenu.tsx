import { useId, useState, type CSSProperties } from 'react'
import { createPortal } from 'react-dom'
import { Link2 } from 'lucide-react'
import type { Follow } from './model'
import { besideAnchor } from './popover'

export const followTypes: [keyof Follow, string][] = [['text', 'Titles and captions'], ['audio', 'Sound'], ['overlay', 'Overlays']]

/** Chooses which items move with the shots of the main track. */
export function LinkMenu({ follow, change }: { follow: Follow; change: (follow: Follow) => void }) {
  const id = useId()
  const [position, setPosition] = useState<CSSProperties>()
  const on = Object.values(follow).some(Boolean)
  return (
    <>
      <button
        type="button"
        popoverTarget={id}
        aria-haspopup="dialog"
        title="Linked items"
        className={on ? 'lit' : ''}
        onClick={(e) => setPosition(besideAnchor(e.currentTarget.getBoundingClientRect()))}
      >
        <Link2 />
      </button>
      {createPortal(
        <div id={id} popover="auto" className="marker-menu link-menu" role="dialog" aria-labelledby={id + '-title'} style={position}>
          <b id={id + '-title'}>Move with the main track</b>
          {followTypes.map(([key, label]) => (
            <label key={key}>
              <input type="checkbox" checked={follow[key]} onChange={(e) => change({ ...follow, [key]: e.target.checked })} />
              {label}
            </label>
          ))}
        </div>,
        document.body,
      )}
    </>
  )
}
