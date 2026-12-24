import { useEffect, type RefObject } from 'react'
import { flushSync } from 'react-dom'
import { clamp } from './project'


/** The wheel over the timeline scrolls rows, or time when all rows fit. With Ctrl it zooms around the pointer. */
export function useWheel(
  body: RefObject<HTMLElement | null>, scroller: RefObject<HTMLElement | null>,
  zoom: number, setZoom: (zoom: number) => void,
) {
  useEffect(() => {
    const el = body.current!
    // React listens passively, and then the browser zooms the page as well.
    const wheel = (e: WheelEvent) => {
      const rows = scroller.current!
      // Some browsers count in lines or pages instead of pixels.
      const unit = [1, 16, rows.clientHeight][e.deltaMode]
      const dx = e.deltaX * unit, dy = e.deltaY * unit
      // A pinch on a trackpad arrives with Ctrl on every system.
      if (e.ctrlKey || e.metaKey) {
        e.preventDefault()
        const next = clamp(zoom * Math.exp(-dy * 0.002), 1, 16)
        if (next === zoom) return
        const x = Math.max(0, e.clientX - rows.getBoundingClientRect().left)
        const share = (rows.scrollLeft + x) / rows.scrollWidth
        flushSync(() => setZoom(next))
        rows.scrollLeft = share * rows.scrollWidth - x
        return
      }
      const upright = !e.shiftKey && Math.abs(dy) >= Math.abs(dx)
      const down = upright && rows.scrollHeight > rows.clientHeight
      // The rows do the first one themselves, and smoothly.
      if (down ? rows.contains(e.target as Node) : rows.scrollWidth <= rows.clientWidth) return
      e.preventDefault()
      if (down) rows.scrollTop += dy
      else rows.scrollLeft += dx || dy
    }
    el.addEventListener('wheel', wheel, { passive: false })
    return () => el.removeEventListener('wheel', wheel)
  }, [zoom])
}
