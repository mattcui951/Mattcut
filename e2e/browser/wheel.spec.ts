import type { Page, TestInfo } from '@playwright/test'
import { test, expect, type Draft, type Studio } from '../studio'
import { layers, openProject, project, shot } from '../project'

const scroll = (page: Page) => page.locator('.scroll').evaluate((el) => ({ left: Math.round(el.scrollLeft), top: Math.round(el.scrollTop), width: el.scrollWidth, height: el.scrollHeight, own: el.clientHeight }))
/** The time under a place, measured from the left edge of the window. */
const timeAt = (page: Page, x: number) => page.locator('.ruler').evaluate((el, x) => {
  const { left, width } = el.getBoundingClientRect()
  return ((x - left) / width) * 10
}, x)
async function over(page: Page, share = 0.5) {
  const box = (await page.locator('.scroll').boundingBox())!
  const at = { x: box.x + box.width * share, y: box.y + box.height / 2 }
  await page.mouse.move(at.x, at.y)
  return at
}

test('[WHL-01] the wheel scrolls rows, or time when all rows fit', async ({ studio: s, page }, info) => {
  await s.open()
  await openProject(s, info, layers())
  await page.getByLabel('Timeline zoom').fill('4')
  await over(page)
  await page.locator('.scroll').evaluate((el) => { el.scrollTop = 0 })
  await page.mouse.wheel(0, 60)
  await expect.poll(async () => (await scroll(page)).top).toBe(60)
  expect((await scroll(page)).left).toBe(0)
  await expect.poll(() => page.locator('.tracklabels').evaluate((el) => el.scrollTop)).toBe(60)
  // The labels are a part of the timeline as well.
  await s.track('Video').hover()
  const { top } = await scroll(page)
  await page.mouse.wheel(0, -30)
  await expect.poll(async () => (await scroll(page)).top).toBe(top - 30)
  await over(page)
  await page.mouse.wheel(120, 0)
  await expect.poll(async () => (await scroll(page)).left).toBe(120)
  await page.keyboard.down('Shift')
  await page.mouse.wheel(0, 100)
  await page.keyboard.up('Shift')
  await expect.poll(async () => (await scroll(page)).left).toBe(220)

  await openProject(s, info, project({ segments: [shot('m1', 'quad', 0, 10)] }))
  await page.getByLabel('Timeline zoom').fill('4')
  await over(page)
  const now = await scroll(page)
  expect(now.height).toBe(now.own)
  await page.mouse.wheel(0, 100)
  await expect.poll(async () => (await scroll(page)).left).toBe(100)
})

test('[WHL-02] Ctrl and the wheel zoom around the pointer and leave the page alone', async ({ studio: s, page }, info) => {
  await s.open()
  await openProject(s, info, layers())
  const at = await over(page, 0.7), before = await timeAt(page, at.x), ratio = await page.evaluate(() => devicePixelRatio)
  await page.keyboard.down('Control')
  for (let i = 0; i < 4; i++) await page.mouse.wheel(0, -200)
  const zoom = () => page.getByLabel('Timeline zoom').inputValue().then(Number)
  await expect.poll(zoom).toBeGreaterThan(4)
  expect(Math.abs((await timeAt(page, at.x)) - before)).toBeLessThan(0.02)
  for (let i = 0; i < 12; i++) await page.mouse.wheel(0, -300)
  await expect.poll(zoom).toBe(16)
  for (let i = 0; i < 12; i++) await page.mouse.wheel(0, 300)
  await expect.poll(zoom).toBe(1)
  await page.keyboard.up('Control')
  expect(await page.evaluate(() => devicePixelRatio)).toBe(ratio)
  await s.expectTime(0)
})

const line = (page: Page) => page.locator('.glance')
/** Three pictures that differ in the middle of a quarter: quad, brown and the video. */
async function three(s: Studio, info: TestInfo, more: Draft = {}) {
  await s.open()
  await openProject(s, info, project({ segments: [shot('q', 'quad', 0, 4), shot('b', 'brown', 4, 7), shot('v', 'clip', 7, 10)], ...more }))
}

test('[HOV-01] the preview follows the pointer only while this is on, and the playhead stays', async ({ studio: s, page }, info) => {
  await three(s, info)
  const quad = await s.pixel(0.25, 0.25)
  const toggle = page.getByRole('button', { name: 'Preview under pointer' })
  await expect(toggle).toHaveAttribute('aria-pressed', 'false')
  await over(page, 0.55)
  await expect(line(page)).toBeHidden()
  await s.expectPixel(0.25, 0.25, quad)
  await page.keyboard.press('s')
  await expect(toggle).toHaveAttribute('aria-pressed', 'true')
  await over(page, 0.5)
  await over(page, 0.55)
  await expect(line(page)).toBeVisible()
  await expect.poll(() => s.pixel(0.25, 0.25)).not.toEqual(quad)
  const brown = await s.pixel(0.25, 0.25)
  await s.expectTime(0)
  // Leaving returns to the playhead, and so does a key.
  await page.locator('.preview').hover()
  await expect(line(page)).toBeHidden()
  await s.expectPixel(0.25, 0.25, quad)
  await over(page, 0.56)
  await s.expectPixel(0.25, 0.25, brown)
  await page.keyboard.press('Shift')
  await expect(line(page)).toBeHidden()
  await s.expectPixel(0.25, 0.25, quad)
  // The ruler shows it too.
  const ruler = (await page.locator('.ruler').boundingBox())!
  await page.mouse.move(ruler.x + ruler.width * 0.6, ruler.y + ruler.height - 4)
  await s.expectPixel(0.25, 0.25, brown)
  // Playing and dragging switch it off for as long as they last.
  await page.keyboard.press(' ')
  await over(page, 0.58)
  await expect(line(page)).toBeHidden()
  await page.keyboard.press('k')
  const at = await over(page, 0.5)
  await expect(line(page)).toBeVisible()
  await page.mouse.down()
  await page.mouse.move(at.x + 30, at.y, { steps: 3 })
  await expect(line(page)).toBeHidden()
  await page.keyboard.press('Escape')
  await page.mouse.up()
  await page.reload()
  await s.idle()
  await expect(toggle).toHaveAttribute('aria-pressed', 'true')
  expect(await page.evaluate(() => localStorage.getItem('mattcut-hover-preview'))).toBe('on')
  await toggle.click()
  await over(page, 0.55)
  await expect(line(page)).toBeHidden()
})

test('[HOV-02] one frame is decoded at a time, and the newest place wins', async ({ studio: s, page }, info) => {
  await page.addInitScript(() => {
    const seeking = new Set<HTMLMediaElement>(), own = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, 'currentTime')!
    const seen = Object.assign(window as any, { most: 0, seeks: 0 })
    Object.defineProperty(HTMLMediaElement.prototype, 'currentTime', {
      ...own,
      set(this: HTMLMediaElement, value) {
        for (const other of seeking) if (!other.seeking || !other.getAttribute('src')) seeking.delete(other)
        seeking.add(this)
        seen.most = Math.max(seen.most, seeking.size)
        seen.seeks++
        seen.last = value
        own.set!.call(this, value)
      },
    })
  })
  await three(s, info, { segments: [shot('a', 'clip', 0, 3), shot('b', 'clip', 3, 6, { offset: 1 }), shot('c', 'clip', 6, 10)] })
  await page.keyboard.press('s')
  await page.evaluate(() => Object.assign(window, { most: 0, seeks: 0 }))
  const box = (await page.locator('.scroll').boundingBox())!
  await page.mouse.move(box.x + 20, box.y + 60)
  await page.mouse.move(box.x + box.width * 0.7, box.y + 60, { steps: 80 })
  const goal = (await timeAt(page, box.x + box.width * 0.7)) - 6
  const length = 2
  await expect.poll(() => page.evaluate(() => (window as any).last as number)).toBeCloseTo(goal % length, 1)
  const { most, seeks } = await page.evaluate(() => ({ most: (window as any).most, seeks: (window as any).seeks }))
  expect(most).toBe(1)
  expect(seeks).toBeGreaterThan(1)
  await s.expectTime(0)
})

test('[HOV-03] a finger shows no preview', async ({ browser, baseURL }, info) => {
  const context = await browser.newContext({ baseURL, viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true })
  const { Studio } = await import('../studio')
  const s = new Studio(await context.newPage()), { page } = s
  await page.addInitScript(() => localStorage.setItem('mattcut-hover-preview', 'on'))
  await three(s, info)
  const box = (await page.locator('.scroll').boundingBox())!
  await page.touchscreen.tap(box.x + box.width * 0.55, box.y + box.height - 20)
  await expect(line(page)).toBeHidden()
  await context.close()
})
