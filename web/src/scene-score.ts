// Without other modules, because the worker loads this file.

/** How different a frame is from the one before it, from 0 to 255. The first one has nothing to compare with. */
export type FrameScore = { time: number; score?: number }

/** Hue, saturation and lightness of every pixel, each from 0 to 255. */
export function toHsl(rgba: Uint8ClampedArray): Float32Array {
  const hsl = new Float32Array((rgba.length / 4) * 3)
  for (let i = 0, o = 0; i < rgba.length; i += 4, o += 3) {
    const r = rgba[i], g = rgba[i + 1], b = rgba[i + 2]
    const max = Math.max(r, g, b), min = Math.min(r, g, b), range = max - min
    if (range) {
      const turn = max === r ? ((g - b) / range + 6) % 6 : max === g ? (b - r) / range + 2 : (r - g) / range + 4
      hsl[o] = (turn / 6) * 255
      hsl[o + 1] = (range / (255 - Math.abs(max + min - 255))) * 255
    }
    hsl[o + 2] = (max + min) / 2
  }
  return hsl
}

/** The mean difference of two pictures. Hue goes around in a circle. */
export function difference(a: Float32Array, b: Float32Array): number {
  let sum = 0
  for (let i = 0; i < a.length; i += 3) {
    const hue = Math.abs(a[i] - b[i])
    sum += Math.min(hue, 255 - hue) + Math.abs(a[i + 1] - b[i + 1]) + Math.abs(a[i + 2] - b[i + 2])
  }
  return sum / a.length
}
