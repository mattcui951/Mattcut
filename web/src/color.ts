export const filterCategories = ['Natural', 'Film', 'Black & white'] as const

export type Grade = { brightness: number; contrast: number; saturation: number; sepia: number; hue: number }

const identity: Grade = { brightness: 1, contrast: 1, saturation: 1, sepia: 0, hue: 0 }

export const colorFilters = {
  none: { name: 'None', category: 'Natural', grade: identity },
  vivid: { name: 'Vivid', category: 'Natural', grade: { ...identity, brightness: 1.04, contrast: 1.16, saturation: 1.4 } },
  cool: { name: 'Cool Daylight', category: 'Natural', grade: { ...identity, brightness: 1.12, contrast: 1.14, saturation: 0.92, hue: 18 } },
  warm: { name: 'Warm', category: 'Film', grade: { ...identity, brightness: 1.04, sepia: 0.35 } },
  faded: { name: 'Faded Film', category: 'Film', grade: { ...identity, contrast: 0.77, saturation: 0.68, sepia: 0.3 } },
  amber: { name: 'Amber Print', category: 'Film', grade: { ...identity, contrast: 1.21, saturation: 0.8, sepia: 0.65, hue: -10 } },
  mono: { name: 'Monochrome', category: 'Black & white', grade: { ...identity, contrast: 1.15, saturation: 0 } },
  silver: { name: 'Soft Silver', category: 'Black & white', grade: { ...identity, brightness: 1.15, contrast: 0.77, saturation: 0 } },
} satisfies Record<string, { name: string; category: (typeof filterCategories)[number]; grade: Grade }>

export type ColorFilter = keyof typeof colorFilters
export const colorFilterIds = Object.keys(colorFilters) as ColorFilter[]

type ColorSettings = {
  brightness: number
  contrast: number
  saturation: number
  exposure: number
  hue: number
  filter: ColorFilter
  filterStrength: number
}

const clamp = (value: number, maximum = 255) => Math.min(Math.max(value, 0), maximum)

export function colorGrade(visual: ColorSettings) {
  const { brightness, contrast, saturation, exposure, hue } = visual
  const baseline = { brightness: brightness * 2 ** exposure, contrast, saturation, sepia: 0, hue }
  const preset = colorFilters[visual.filter]?.grade ?? identity
  const graded = {
    brightness: baseline.brightness * preset.brightness,
    contrast: contrast * preset.contrast,
    saturation: saturation * preset.saturation,
    sepia: preset.sepia,
    hue: hue + preset.hue,
  }
  const amount = preset === identity ? 0 : clamp(visual.filterStrength, 1)
  return { baseline, graded, amount }
}

type Channel = [number, number, number]

export function hueMatrix(hue: number): [Channel, Channel, Channel] {
  const angle = (hue * Math.PI) / 180
  const c = Math.cos(angle)
  const s = Math.sin(angle)
  return [
    [0.213 + c * 0.787 - s * 0.213, 0.715 - c * 0.715 - s * 0.715, 0.072 - c * 0.072 + s * 0.928],
    [0.213 - c * 0.213 + s * 0.143, 0.715 + c * 0.285 + s * 0.14, 0.072 - c * 0.072 - s * 0.283],
    [0.213 - c * 0.213 - s * 0.787, 0.715 - c * 0.715 + s * 0.715, 0.072 + c * 0.928 + s * 0.072],
  ]
}
