export const filterCategories = ['Natural', 'Film', 'Black & white'] as const

type Grade = { brightness: number; contrast: number; saturation: number; sepia: number; hue: number }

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

export function cssGrade({ brightness, contrast, saturation, sepia, hue }: Grade): string {
  if (brightness === 1 && contrast === 1 && saturation === 1 && sepia === 0 && hue === 0) return 'none'
  return `saturate(${saturation}) sepia(${sepia}) hue-rotate(${hue}deg) contrast(${contrast}) brightness(${brightness})`
}

type Channel = [number, number, number]

function hueMatrix(hue: number): [Channel, Channel, Channel] {
  const angle = (hue * Math.PI) / 180
  const c = Math.cos(angle)
  const s = Math.sin(angle)
  return [
    [0.213 + c * 0.787 - s * 0.213, 0.715 - c * 0.715 - s * 0.715, 0.072 - c * 0.072 + s * 0.928],
    [0.213 - c * 0.213 + s * 0.143, 0.715 + c * 0.285 + s * 0.14, 0.072 - c * 0.072 - s * 0.283],
    [0.213 - c * 0.213 - s * 0.787, 0.715 - c * 0.715 + s * 0.715, 0.072 + c * 0.928 + s * 0.072],
  ]
}

function gradePixel({ brightness, contrast, saturation, sepia, hue }: Grade) {
  const matrix = hueMatrix(hue)
  const tone = (value: number) => clamp(brightness * clamp(contrast * (value - 127.5) + 127.5))
  return (red: number, green: number, blue: number, output: number[]) => {
    const gray = 0.213 * red + 0.715 * green + 0.072 * blue
    const r = clamp(gray + (red - gray) * saturation)
    const g = clamp(gray + (green - gray) * saturation)
    const b = clamp(gray + (blue - gray) * saturation)
    const sr = clamp(r + sepia * (0.393 * r + 0.769 * g + 0.189 * b - r))
    const sg = clamp(g + sepia * (0.349 * r + 0.686 * g + 0.168 * b - g))
    const sb = clamp(b + sepia * (0.272 * r + 0.534 * g + 0.131 * b - b))
    for (let channel = 0; channel < 3; channel++) {
      const [mr, mg, mb] = matrix[channel]
      output[channel] = tone(clamp(mr * sr + mg * sg + mb * sb))
    }
  }
}

export function gradePixels(pixels: Uint8ClampedArray, { baseline, graded, amount }: ReturnType<typeof colorGrade>) {
  const first = gradePixel(amount === 1 ? graded : baseline)
  const second = amount > 0 && amount < 1 ? gradePixel(graded) : undefined
  const original = [0, 0, 0]
  const filtered = [0, 0, 0]
  for (let index = 0; index < pixels.length; index += 4) {
    const red = pixels[index], green = pixels[index + 1], blue = pixels[index + 2]
    first(red, green, blue, original)
    if (second) second(red, green, blue, filtered)
    for (let channel = 0; channel < 3; channel++) {
      pixels[index + channel] = second
        ? original[channel] + amount * (filtered[channel] - original[channel])
        : original[channel]
    }
  }
}
