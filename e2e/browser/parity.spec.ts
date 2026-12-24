import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test, expect } from '@playwright/test'
import { devServer } from '../dev-server'
import { results } from '../paths'

type Result = { group: string; name: string; mean: number; far: number; images?: string[] }
type Parity = { count: number; renderer: string; compare: (index: number, width: number, height: number, images?: boolean) => Result }

for (const [width, height] of [[1280, 720], [720, 1280], [1920, 1080]])
  test(`the compositor matches the old renderer at ${width}x${height}`, async ({ page }) => {
    test.setTimeout(180_000)
    const server = await devServer()
    try {
      await page.goto(server.url + 'test/parity.html')
      await page.waitForFunction(() => 'parity' in window)
      const { count, renderer } = await page.evaluate(() => {
        const { count, renderer } = (window as unknown as { parity: Parity }).parity
        return { count, renderer }
      })
      const run = (index: number, images: boolean) => page.evaluate(([i, w, h, keep]) =>
        (window as unknown as { parity: Parity }).parity.compare(i as number, w as number, h as number, keep as boolean),
      [index, width, height, images])
      const worst: Record<string, string> = {}, numbers: Record<string, [number, number]> = {}, failed: string[] = []
      for (let index = 0; index < count; index++) {
        const { group, name, mean, far } = await run(index, false)
        const [oldMean, oldFar] = numbers[group] ?? [0, 0]
        numbers[group] = [Math.max(oldMean, mean), Math.max(oldFar, far)]
        worst[group] = `mean ${numbers[group][0].toFixed(2)}, ${(numbers[group][1] * 100).toFixed(2)}% far`
        if (mean <= (group === 'blur' ? 4 : 2) && far <= 0.01) continue
        failed.push(`${group} / ${name}: mean ${mean.toFixed(2)}, ${(far * 100).toFixed(2)}% differ by more than 16`)
        const folder = join(results, 'parity')
        mkdirSync(folder, { recursive: true })
        const { images } = await run(index, true)
        images!.forEach((image, i) => writeFileSync(
          join(folder, `${width}x${height} ${group} ${name} ${i ? 'compositor' : 'reference'}.png`), Buffer.from(image.split(',')[1], 'base64')))
      }
      console.log(`${width}x${height} on ${renderer}\n` + JSON.stringify(worst, null, 1))
      expect(failed).toEqual([])
    } finally {
      await server.close()
    }
  })
