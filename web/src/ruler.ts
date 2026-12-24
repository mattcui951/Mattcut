/** The smallest of 1, 2 or 5 times a power of ten that keeps labels 50 screen pixels apart. */
export function rulerStep(scale: number) {
  const least = 50 / scale, power = 10 ** Math.floor(Math.log10(least) + 1e-9)
  return [1, 2, 5, 10].find((one) => one * power >= least * (1 - 1e-9))! * power
}
