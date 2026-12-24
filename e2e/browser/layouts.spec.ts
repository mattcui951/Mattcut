import type { Page } from '@playwright/test'
import { layers, openProject } from '../project'
import { test, expect } from '../studio'

const names = ['Default', 'Media', 'Timeline', 'Tall preview']
async function choose(page: Page, name: string) {
  await page.getByTitle('Layout').click()
  await page.getByRole('radio', { name, exact: true }).check()
  await page.keyboard.press('Escape')
}
const boxes = (page: Page) => page.evaluate(() => Object.fromEntries(['.left', '.viewer', '.right', '.timeline', 'main > .notice'].map((name) => {
  const box = document.querySelector(name)?.getBoundingClientRect()
  return [name.split('.').at(-1), box && { x: box.x, y: box.y, right: box.right, bottom: box.bottom, width: box.width, height: box.height }]
}))) as Promise<Record<string, { x: number; y: number; right: number; bottom: number; width: number; height: number }>>
const clamp = (low: number, value: number, high: number) => Math.min(high, Math.max(low, value))

for (const [width, height] of [[1440, 900], [1024, 768], [1920, 1300]])
  test(`[TOP-10][LAY-01][LAY-02][LAY-03][LAY-04] the four layouts at ${width}x${height}`, async ({ studio: s, page }) => {
    await page.setViewportSize({ width, height })
    await s.start('clip.mp4')
    const normal = await boxes(page)
    const near = (actual: number, wanted: number) => expect(Math.abs(actual - wanted), `${actual} is ${wanted}`).toBeLessThan(1)
    await choose(page, 'Media')
    let now = await boxes(page)
    near(now.left.width, clamp(380, width * 0.34, 620))
    expect([now.right, now.timeline]).toEqual([normal.right, normal.timeline])
    await choose(page, 'Timeline')
    now = await boxes(page)
    near(now.timeline.height, clamp(340, height * 0.52, 620))
    near(now.left.width, normal.left.width)
    near(now.right.width, normal.right.width)
    await choose(page, 'Tall preview')
    now = await boxes(page)
    near(now.viewer.width, clamp(320, width * 0.3, 560))
    near(now.left.width, clamp(225, width * 0.24, 380))
    near(now.viewer.y, now.left.y)
    near(now.viewer.bottom, now.timeline.bottom)
    near(now.timeline.height, normal.timeline.height)
    near(now.timeline.right, now.right.right)
    expect(now.left.right < now.right.x && now.right.right < now.viewer.x && now.left.bottom < now.timeline.y).toBe(true)
    await choose(page, 'Default')
    expect(await boxes(page)).toEqual(normal)
  })

test('[LAY-05] a layout is remembered, and below 911 px the default one applies', async ({ studio: s, page }) => {
  await s.start('clip.mp4')
  await choose(page, 'Tall preview')
  expect(await page.evaluate(() => localStorage.getItem('mattcut-layout'))).toBe('tall')
  await page.setViewportSize({ width: 905, height: 800 })
  await expect(page.getByTitle('Layout')).toBeHidden()
  await expect.poll(async () => {
    const now = await boxes(page)
    return now.left.right < now.viewer.x && now.viewer.right < now.right.x && now.viewer.bottom < now.timeline.y
  }).toBe(true)
  await page.reload()
  await s.idle()
  expect(await page.evaluate(() => localStorage.getItem('mattcut-layout'))).toBe('tall')
  await page.setViewportSize({ width: 1440, height: 900 })
  await expect.poll(async () => {
    const wide = await boxes(page)
    return wide.right.right < wide.viewer.x
  }).toBe(true)
  await page.evaluate(() => localStorage.setItem('mattcut-layout', 'sideways'))
  await page.reload()
  await s.idle()
  await page.getByTitle('Layout').click()
  await expect(page.getByRole('radio', { name: 'Default', exact: true })).toBeChecked()
})

test('[LAY-06] switching keeps the playhead, selection, playback, scrolling and focus', async ({ studio: s, page }, info) => {
  await s.start()
  await openProject(s, info, layers())
  await s.item('o-low').click({ position: { x: 25, y: 9 } })
  await s.seek(2)
  for (let i = 0; i < 4; i++) await page.getByTitle('Zoom in').click()
  const share = () => page.locator('.scroll').evaluate((el) => el.scrollLeft / el.scrollWidth)
  await page.locator('.scroll').evaluate((el) => { el.scrollLeft = el.scrollWidth * 0.1; el.scrollTop = 12 })
  const top = await page.locator('.scroll').evaluate((el) => el.scrollTop)
  const before = await share()
  await page.locator('.play').click()
  await page.getByTitle('Layout').click()
  for (const name of [...names.slice(1), 'Default']) {
    const radio = page.getByRole('radio', { name, exact: true })
    await radio.check()
    await expect(radio).toBeFocused()
    await expect(page.getByTitle('Pause (Space)')).toBeVisible()
    await expect(page.locator('[data-item].selected')).toHaveAttribute('data-item', 'o-low')
  }
  await page.keyboard.press('Escape')
  await page.locator('.play').click()
  await s.seek(2.5)
  await page.locator('.scroll').evaluate((el) => { el.scrollLeft = el.scrollWidth * 0.1; el.scrollTop = 12 })
  for (const name of [...names.slice(1), 'Default']) {
    await choose(page, name)
    await expect.poll(async () => Math.abs((await share()) - before)).toBeLessThan(0.002)
    await s.expectTime(2.5, 0.06)
    if (name === 'Media' || name === 'Default') expect(await page.locator('.scroll').evaluate((el) => el.scrollTop)).toBe(top)
    await expect.poll(async () => (await s.pixel(0.5, 0.5)).some((v) => v > 40)).toBe(true)
  }
})

test('[LAY-07] the Tab key follows what is seen, and the notice stays below the preview', async ({ studio: s, page }) => {
  await s.start('clip.mp4')
  for (const name of names) {
    await choose(page, name)
    const order = await page.evaluate(() => [...document.querySelectorAll('.left, .viewer, .right, .timeline')].map((el) => el.classList[0]))
    expect(order).toEqual(name === 'Tall preview' ? ['left', 'right', 'viewer', 'timeline'] : ['left', 'viewer', 'right', 'timeline'])
    await page.keyboard.press('Control+c')
    await expect(s.notice).toBeVisible()
    const { viewer, notice } = await boxes(page)
    expect(notice.x >= viewer.x && notice.right <= viewer.right && notice.bottom < viewer.bottom && notice.bottom > viewer.bottom - 70, name).toBe(true)
    await s.notice.getByTitle('Dismiss').click()
  }
  await page.getByTitle('Layout').focus()
  await page.keyboard.press('Enter')
  await page.keyboard.press('Tab')
  await expect(page.getByRole('radio', { name: 'Tall preview' })).toBeFocused()
  await page.keyboard.press('ArrowUp')
  await expect(page.getByRole('radio', { name: 'Timeline' })).toBeChecked()
})
