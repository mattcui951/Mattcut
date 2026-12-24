import { useState } from 'react'

/** A choice kept on this device. Anything unknown in storage counts as the fallback. */
export function useStoredChoice<T extends string>(key: string, choices: Record<T, string>, fallback: T) {
  const [value, set] = useState<T>(() => {
    try {
      const saved = localStorage.getItem(key)
      if (saved && Object.hasOwn(choices, saved)) return saved as T
    } catch {
      // Storage can be blocked. The choice then lasts until the page closes.
    }
    return fallback
  })
  const choose = (next: T) => {
    set(next)
    try {
      localStorage.setItem(key, next)
    } catch {
      // As above.
    }
  }
  return [value, choose] as const
}
