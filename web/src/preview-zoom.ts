import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react'
import { flushSync } from 'react-dom'
import { clamp } from './project'

/** 1 is the size that fits the area. */
export const zoomChoices = [0.5, 1, 1.5, 2, 3, 4]
export const zoomLabel = (zoom: number) => (zoom === 1 ? 'Fit' : Math.round(zoom * 100) + '%')

type Point = { x: number; y: number }

/** Size and scroll position of the preview. Nothing of it is saved. */
export function usePreviewZoom(projectId: string) {
  const area = useRef<HTMLDivElement>(null)
  const [kept, keep] = useState({ projectId, zoom: 1 })
  const [full, setFull] = useState(false)
  const zoom = full || kept.projectId !== projectId ? 1 : kept.zoom
  const rect = () => area.current!.querySelector('.frame')!.getBoundingClientRect()
  const centre = () => {
    const { left, top, width, height } = area.current!.getBoundingClientRect()
    return { x: left + width / 2, y: top + height / 2 }
  }
  /** The place on the picture under a point of the screen, in shares of its size. */
  const under = (at: Point) => {
    const { left, top, width, height } = rect()
    return width ? { x: (at.x - left) / width, y: (at.y - top) / height } : { x: 0.5, y: 0.5 }
  }
  /** Scrolls until this place of the picture is under this point of the screen, as far as the picture goes. */
  function bring(place: Point, at: Point) {
    const { left, top, width, height } = rect()
    area.current!.scrollBy(left + place.x * width - at.x, top + place.y * height - at.y)
  }
  function zoomTo(next: number, at = centre(), place = under(at)) {
    if (full) return
    if (next !== zoom) flushSync(() => keep({ projectId, zoom: next }))
    bring(place, at)
  }
  const zoomBy = (direction: 1 | -1) => {
    const next = direction > 0 ? zoomChoices.find((one) => one > zoom + 0.001) : zoomChoices.findLast((one) => one < zoom - 0.001)
    if (next) zoomTo(next)
  }

  useEffect(() => {
    const el = area.current!
    // React listens passively, and then the browser zooms the page as well.
    const wheel = (e: WheelEvent) => {
      const unit = [1, 16, el.clientHeight][e.deltaMode]
      if (e.ctrlKey || e.metaKey) {
        e.preventDefault()
        zoomTo(clamp(zoom * Math.exp(-e.deltaY * unit * 0.002), 0.5, 4), { x: e.clientX, y: e.clientY })
      } else if (e.shiftKey && !e.deltaX) el.scrollBy(e.deltaY * unit, 0)
      else el.scrollBy(e.deltaX * unit, e.deltaY * unit)
    }
    el.addEventListener('wheel', wheel, { passive: false })
    return () => el.removeEventListener('wheel', wheel)
  })

  const before = useRef({ x: 0.5, y: 0.5 })
  useEffect(() => {
    const change = () => {
      const on = !!document.fullscreenElement
      flushSync(() => setFull(on))
      if (!on) bring(before.current, centre())
    }
    document.addEventListener('fullscreenchange', change)
    return () => document.removeEventListener('fullscreenchange', change)
  }, [])

  // One finger or the middle button scrolls, two fingers zoom.
  const down = useRef(new Map<number, Point>())
  const start = useRef<{ zoom: number; spread: number; place: Point; at: Point; moved: boolean }>(undefined)
  const fingers = () => {
    const [a, b = a] = down.current.values()
    return { at: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }, spread: Math.hypot(a.x - b.x, a.y - b.y) }
  }
  const begin = () => {
    if (!down.current.size) return (start.current = undefined)
    const { at, spread } = fingers()
    start.current = { zoom, spread, at, place: under(at), moved: false }
  }
  const release = (e: PointerEvent) => {
    if (down.current.delete(e.pointerId)) begin()
  }
  const handlers = {
    onPointerDownCapture(e: PointerEvent<HTMLElement>) {
      if (e.isPrimary) down.current.clear()
      const touch = e.pointerType === 'touch'
      if (!(touch || e.button === 1) || down.current.size > 1) return
      down.current.set(e.pointerId, { x: e.clientX, y: e.clientY })
      begin()
      // The handles keep one finger for themselves. A second finger takes it away from them.
      if (down.current.size > 1)
        for (const id of down.current.keys()) {
          window.dispatchEvent(new PointerEvent('pointercancel', { pointerId: id }))
          e.currentTarget.setPointerCapture(id)
        }
      else if (touch && (e.target as Element).closest('.visual-placement, .canvas-guide')) start.current = undefined
    },
    onPointerMove(e: PointerEvent<HTMLElement>) {
      if (!down.current.has(e.pointerId)) return
      down.current.set(e.pointerId, { x: e.clientX, y: e.clientY })
      const from = start.current
      if (!from) return
      const { at, spread } = fingers()
      if (down.current.size > 1) return zoomTo(clamp((from.zoom * spread) / Math.max(from.spread, 1), 0.5, 4), at, from.place)
      // A tap that slips a little still plays.
      if (!from.moved && (zoom <= 1 || Math.hypot(at.x - from.at.x, at.y - from.at.y) < 4)) return
      from.moved = true
      if (!e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.setPointerCapture(e.pointerId)
      bring(from.place, at)
    },
    onPointerUp: release,
    onPointerCancel: release,
    onMouseDown(e: { button: number; preventDefault: () => void }) {
      // The browser's own scrolling with the middle button.
      if (e.button === 1) e.preventDefault()
    },
    onKeyDown(e: KeyboardEvent<HTMLElement>) {
      if (e.target !== e.currentTarget || e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return
      const x = Number(e.key === 'ArrowRight') - Number(e.key === 'ArrowLeft'), y = Number(e.key === 'ArrowDown') - Number(e.key === 'ArrowUp')
      if (!x && !y) return
      e.preventDefault()
      e.stopPropagation()
      e.currentTarget.scrollBy(x * 40, y * 40)
    },
  }
  return {
    zoom, full, area, zoomTo, zoomBy, handlers,
    /** Full screen shows the whole picture. Afterwards the same place comes back. */
    remember: () => {
      before.current = under(centre())
    },
  }
}
