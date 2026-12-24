import { useId, useState, useSyncExternalStore, type CSSProperties } from 'react'
import { createPortal } from 'react-dom'
import { LayoutDashboard } from 'lucide-react'
import { useStoredChoice } from './choice'
import { besideAnchor } from './popover'

const layouts = { default: 'Default', media: 'Media', timeline: 'Timeline', tall: 'Tall preview' }
export type Layout = keyof typeof layouts

const wide = window.matchMedia('(min-width: 911px)')
const watch = (listener: () => void) => {
  wide.addEventListener('change', listener)
  return () => wide.removeEventListener('change', listener)
}
/** How the panels share the window. A narrow window always has the default layout. */
export function useLayout() {
  const [chosen, choose] = useStoredChoice<Layout>('mattcut-layout', layouts, 'default')
  const fits = useSyncExternalStore(watch, () => wide.matches)
  return [fits ? chosen : 'default', choose] as const
}

export function LayoutMenu({ layout, choose }: { layout: Layout; choose: (layout: Layout) => void }) {
  const id = useId()
  const [position, setPosition] = useState<CSSProperties>()
  return (
    <>
      <button
        type="button"
        popoverTarget={id}
        aria-haspopup="dialog"
        title="Layout"
        className="layout"
        onClick={(e) => setPosition(besideAnchor(e.currentTarget.getBoundingClientRect()))}
      >
        <LayoutDashboard />
      </button>
      {createPortal(
        <div id={id} popover="auto" className="marker-menu link-menu layout" role="dialog" aria-labelledby={id + '-title'} style={position}>
          <b id={id + '-title'}>Layout</b>
          {(Object.keys(layouts) as Layout[]).map((key) => (
            <label key={key}>
              <input type="radio" name={id} checked={layout === key} onChange={() => choose(key)} />
              {layouts[key]}
            </label>
          ))}
        </div>,
        document.body,
      )}
    </>
  )
}
