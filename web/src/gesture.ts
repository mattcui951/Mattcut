import type { PointerEvent } from 'react'

export type Steps = {
  /** Runs for every movement once the pointer has left the spot where it went down. */
  move: (e: globalThis.PointerEvent) => void
  /** `e` is missing when Escape, scrolling or the system ended the gesture. */
  end: (moved: boolean, e?: globalThis.PointerEvent) => void
  /** Runs before `move` when `followAndScroll` has scrolled. */
  scrolled?: () => void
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
  // On the window, because a quick first movement can already leave a narrow handle.
  window.addEventListener('pointermove', own((e) => {
    if (!moved && Math.hypot(e.clientX - down.clientX, e.clientY - down.clientY) < slack) return
    if (!moved) el.setPointerCapture(down.pointerId)
    moved = true
    move(e)
  }), { signal, capture: true })
  window.addEventListener('pointerup', own(finish), { signal, capture: true })
  window.addEventListener('pointercancel', own(() => finish()), { signal, capture: true })
  window.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return
    e.stopPropagation()
    finish()
  }, { signal, capture: true })
}

/** Follows the pointer like `followPointer`, once per frame, and scrolls while it is near an edge that it moved towards. */
export function followAndScroll(down: PointerEvent<HTMLElement>, slack: number, el: HTMLElement, { move, end, scrolled }: Steps) {
  const zone = 40
  let last: globalThis.PointerEvent | undefined, fresh = false, frame = 0
  const speed = (at: number, from: number, low: number, high: number) => {
    if (at < low + zone && at < from) return Math.max(at - low - zone, -zone) / 3
    return at > high - zone && at > from ? Math.min(at - high + zone, zone) / 3 : 0
  }
  const step = () => {
    frame = requestAnimationFrame(step)
    const { left, right, top, bottom } = el.getBoundingClientRect(), before = [el.scrollLeft, el.scrollTop]
    el.scrollBy(speed(last!.clientX, down.clientX, left, right), speed(last!.clientY, down.clientY, top, bottom))
    const away = el.scrollLeft !== before[0] || el.scrollTop !== before[1]
    if (away) scrolled?.()
    if (away || fresh) move(last!)
    fresh = false
  }
  followPointer(down, slack, {
    move(e) {
      last = e
      fresh = true
      frame ||= requestAnimationFrame(step)
    },
    end(moved, e) {
      cancelAnimationFrame(frame)
      end(moved, e)
    },
  })
}
