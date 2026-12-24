import type { CSSProperties } from 'react'

/** Places a menu next to its button or the pointer, on the side of the window with more room. */
export function besideAnchor({ left, top, bottom }: Pick<DOMRect, 'left' | 'top' | 'bottom'>) {
  const above = top >= window.innerHeight - bottom
  return {
    '--marker-anchor-x': left + 'px',
    '--marker-room': Math.max(40, (above ? top : window.innerHeight - bottom) - 14) + 'px',
    top: above ? 'auto' : bottom + 6,
    bottom: above ? window.innerHeight - top + 6 : 'auto',
  } as CSSProperties
}

export const isDesktop = globalThis.location?.protocol === 'mattcut:'
export const isMac = /Mac|iPhone|iPad/.test(navigator.platform)
/** Ctrl, or Command on a Mac, where Ctrl with a click opens the menu. */
export const withCommand = (e: { ctrlKey: boolean; metaKey: boolean }) => (isMac ? e.metaKey : e.ctrlKey)
