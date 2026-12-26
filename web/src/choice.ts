import { useState } from 'react'
import { storedChoice } from './stored-choice'

/** A choice kept on this device. Anything unknown in storage counts as the fallback. */
export function useStoredChoice<T extends string>(key: string, choices: Record<T, string>, fallback: T) {
  const [value, set] = useState<T>(() => storedChoice(key, choices, fallback))
  const choose = (next: T) => {
    set(next)
    try {
      localStorage.setItem(key, next)
    } catch {
      // Storage can be blocked. The choice then lasts until the page closes.
    }
  }
  return [value, choose] as const
}
