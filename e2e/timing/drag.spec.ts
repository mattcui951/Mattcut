import { cue, openProject, project, shot } from '../project'
import { test, expect, Studio } from '../studio'

test('[DRG-13] with 200 shots and 1,000 captions a drag never blocks the page for 50 ms', async ({ browser, baseURL }, info) => {
  // A page of its own, because the others list every control again and again.
  const page = await browser.newPage({ baseURL, serviceWorkers: 'block' }), s = new Studio(page)
  await s.open()
  await openProject(s, info, project({
    tracks: [{ id: 'c1', kind: 'caption' }, { id: 'o1', kind: 'overlay' }],
    segments: Array.from({ length: 200 }, (_, i) => shot('m' + i, i % 2 ? 'quad' : 'brown', i * 2, i * 2 + 2)),
    overlays: [shot('o', 'quad', 10, 30, { track: 'o1' })],
    texts: Array.from({ length: 1000 }, (_, i) => cue('c' + i, 'caption', i * 0.4, i * 0.4 + 0.38, { track: 'c1' })),
  }))
  await page.getByLabel('Timeline zoom').fill('16')
  await page.evaluate(() => {
    const seen = ((window as unknown as { long: number[] }).long = [] as number[])
    new PerformanceObserver((list) => seen.push(...list.getEntries().map(({ duration }) => duration))).observe({ entryTypes: ['longtask'] })
  })
  const steps: string[] = []
  const attempt = async (id: string) => {
    await s.item(id).scrollIntoViewIfNeeded()
    const box = (await s.item(id).boundingBox())!, from = { x: box.x + box.width / 2, y: box.y + box.height / 2 }
    await page.mouse.move(from.x, from.y)
    await page.waitForTimeout(150)
    await page.evaluate(() => { (window as unknown as { long: number[] }).long.length = 0 })
    await page.mouse.down()
    for (let i = 1; i <= 60; i++) await page.mouse.move(from.x + i * 4, from.y + (i % 3))
    await page.mouse.up()
    await page.waitForTimeout(150)
    const long = await page.evaluate(() => (window as unknown as { long: number[] }).long)
    await page.getByTitle('Undo (Ctrl+Z)').click()
    return Math.round(Math.max(0, ...long))
  }
  const measure = async (name: string, id: string) => {
    // The median of three, because one busy moment of the computer must not decide.
    const longest: number[] = []
    for (let i = 0; i < 3; i++) longest.push(await attempt(id))
    steps.push(`${name} ${longest.join(' ')} ms`)
    expect(longest.toSorted((a, b) => a - b)[1], `${name} ${longest.join(' ')} ms`).toBeLessThanOrEqual(50)
  }
  await measure('shot', 'm8')
  await measure('caption', 'c30')
  await measure('overlay', 'o')
  await page.keyboard.press('Control+a')
  await measure('everything', 'c30')
  console.log('timing drag', steps.join(', '))
  await page.close()
})
