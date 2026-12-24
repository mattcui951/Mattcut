import type { PointerEvent } from 'react'

type Steps = {
  /** Runs for every movement once the pointer has left the spot where it went down. */
  move: (e: globalThis.PointerEvent) => void
  /** `e` is missing when Escape, scrolling or the system ended the gesture. */
  end: (moved: boolean, e?: globalThis.PointerEvent) => void
}

/** Follows the pointer from a press to its release. A movement under `slack` pixels still counts as a click. */
export function followPointer(down: PointerEvent<HTMLElement>, slack: number, { move, end }: Steps) {
  const el = down.currentTarget
  const control = new AbortController()
  const { signal } = control
  let moved = false
  const finish = (e?: globalThis.PointerEvent) => {
    control.abort()
    if (el.hasPointerCapture(down.pointerId)) el.releasePointerCapture(down.pointerId)
    end(moved, e)
  }
  const own = (run: (e: globalThis.PointerEvent) => void) => (e: globalThis.PointerEvent) => {
    if (e.pointerId === down.pointerId) run(e)
  }
  el.addEventListener('pointermove', own((e) => {
    if (!moved && Math.hypot(e.clientX - down.clientX, e.clientY - down.clientY) < slack) return
    if (!moved) el.setPointerCapture(down.pointerId)
    moved = true
    move(e)
  }), { signal })
  el.addEventListener('pointerup', own(finish), { signal })
  el.addEventListener('pointercancel', own(() => finish()), { signal })
  window.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return
    e.stopPropagation()
    finish()
  }, { signal, capture: true })
}
