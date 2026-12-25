import { resolutions, type Follow, type Resolution } from './model'
import { blank, type Project } from './project'

export const ratios: Project['ratio'][] = ['16:9', '9:16', '1:1']
export const frameRates = [24, 25, 30, 60]
export const stillLimits = { min: 0.1, max: 600, step: 0.1 }
export const jumpLimits = { min: 1, max: 120, step: 1 }
export const fits = (value: unknown, { min, max, step }: typeof stillLimits): value is number =>
  Number.isFinite(value) && (value as number) >= min && (value as number) <= max && (step < 1 || Number.isInteger(value))

export type Defaults = {
  ratio: Project['ratio']
  resolution: Resolution
  fps: number
  stillSeconds: number
  frameStep: number
  magnet: boolean
  follow: Follow
}
export const defaultsOf = (p: Project): Defaults => ({
  ratio: p.ratio,
  resolution: p.resolution ?? 720,
  fps: p.fps ?? 30,
  stillSeconds: p.stillSeconds ?? 5,
  frameStep: p.frameStep ?? 5,
  magnet: p.magnet,
  follow: { ...p.follow },
})
export const startingDefaults = defaultsOf(blank())

/** The stored defaults, checked field by field. Anything damaged or unknown counts as the starting value. */
export function readDefaults(saved: string | null): Defaults {
  let found: Partial<Record<keyof Defaults, unknown>> = {}
  try {
    found = JSON.parse(saved ?? '{}') ?? {}
  } catch {
    // Damaged. All fields start again.
  }
  const base = startingDefaults
  const flag = (value: unknown, fallback: boolean) => (typeof value === 'boolean' ? value : fallback)
  const follow = (found.follow ?? {}) as Partial<Follow>
  return {
    ratio: ratios.find((one) => one === found.ratio) ?? base.ratio,
    resolution: resolutions.find((one) => one === found.resolution) ?? base.resolution,
    fps: frameRates.find((one) => one === found.fps) ?? base.fps,
    stillSeconds: fits(found.stillSeconds, stillLimits) ? found.stillSeconds : base.stillSeconds,
    frameStep: fits(found.frameStep, jumpLimits) ? found.frameStep : base.frameStep,
    magnet: flag(found.magnet, base.magnet),
    follow: {
      text: flag(follow.text, base.follow.text),
      audio: flag(follow.audio, base.follow.audio),
      overlay: flag(follow.overlay, base.follow.overlay),
    },
  }
}

const storageKey = 'mattcut-new-project'
let current: Defaults | undefined
/** The defaults as they are stored now, also when another page changed them. */
export function storedDefaults(): Defaults {
  let saved = null
  try {
    saved = localStorage.getItem(storageKey)
  } catch {
    // Storage can be blocked. The choice then lasts until the page closes.
  }
  return readDefaults(saved)
}
export const newProjectDefaults = (): Defaults => (current ??= storedDefaults())
export function saveDefaults(next: Defaults) {
  current = next
  try {
    localStorage.setItem(storageKey, JSON.stringify(next))
  } catch {
    // As above.
  }
}
/** An empty project with the settings chosen for new projects. */
export const newProject = (defaults = newProjectDefaults()): Project => ({ ...blank(), ...structuredClone(defaults) })
