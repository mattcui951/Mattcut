/** A choice that was made on this device before. Anything unknown in storage counts as the fallback. */
export function storedChoice<T extends string>(key: string, choices: Record<T, string>, fallback: T): T {
  try {
    const saved = localStorage.getItem(key)
    if (saved && Object.hasOwn(choices, saved)) return saved as T
  } catch {
    // Storage can be blocked. The choice then lasts until the page closes.
  }
  return fallback
}
export const encoderKey = 'mattcut-encoder'
