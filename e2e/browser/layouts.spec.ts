import type { Page } from '@playwright/test'
import { layers, openProject, project, shot } from '../project'
import { test, expect, Studio } from '../studio'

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

for (const touch of [false, true])
  test(`[LAY-08] every button of the timeline toolbar can be reached in the four layouts, by ${touch ? 'touch' : 'mouse'}`, async ({ browser, baseURL }) => {
    test.slow()
    const context = await browser.newContext({ baseURL, viewport: { width: 1440, height: 900 }, serviceWorkers: 'block', ...(touch && { hasTouch: true, isMobile: true }) })
    const page = await context.newPage(), s = new Studio(page)
    await s.open()
    await page.locator('.sequence-trigger').click()
    await s.click('Rename timeline')
    await page.getByLabel('Timeline name').fill('A timeline whose name does not fit into the button')
    await s.click('Save name')
    await page.keyboard.press('Home')
    if (await s.button('Add beat').count()) await s.click('Add beat')
    await expect(s.button('Remove beat')).toBeVisible()
    const measure = () => page.evaluate(() => {
      const bar = document.querySelector('.tools')!, { x, right } = bar.getBoundingClientRect()
      const parts = [...bar.querySelectorAll<HTMLElement>('button, input')]
      return {
        width: bar.clientWidth, gap: getComputedStyle(bar).columnGap, scrolls: bar.scrollWidth > bar.clientWidth,
        texts: ['Split', 'Remove beat'].filter((text) => [...bar.querySelectorAll('span')].some((el) => el.textContent === text && el.offsetWidth)),
        slider: bar.querySelector('input')!.offsetWidth, name: parts[0].offsetWidth,
        parts: parts.map((el) => {
          el.focus()
          const box = el.getBoundingClientRect(), style = getComputedStyle(el), icon = el.querySelector('svg')?.getBoundingClientRect()
          const ring = el.disabled ? 0 : parseFloat(style.outlineOffset) + parseFloat(style.outlineWidth)
          return { title: el.title, left: box.x - x, right: right - box.right, width: box.width, height: box.height, icon: icon?.width, side: style.paddingLeft, ring }
        }),
      }
    })
    const usual = await measure()
    for (const layout of names) {
      await page.setViewportSize({ width: 1440, height: 900 })
      await choose(page, layout)
      for (const width of [1440, 1280, 1024]) await test.step(`${layout} ${width}`, async () => {
        await page.setViewportSize({ width, height: 800 })
        const now = await measure(), tight = layout === 'Tall preview' && width === 1024
        expect(now.name).toBe(160)
        for (const [i, one] of now.parts.entries()) {
          expect([one.height, one.icon], one.title).toEqual([usual.parts[i].height, usual.parts[i].icon])
          if (!(touch && tight)) expect(Math.min(one.left - Math.max(one.ring, 0), one.right - Math.max(one.ring, 0)), one.title).toBeGreaterThanOrEqual(0)
          if (one.icon && i && tight && !touch) {
            expect(one.width, one.title).toBeGreaterThanOrEqual(26)
            expect(one.ring, one.title).toBeLessThanOrEqual(0)
          }
        }
        expect(now.scrolls).toBe(touch && tight)
        expect(now.slider).toBeGreaterThanOrEqual(56)
        // The texts go only after the slider, and the slider only after the gaps.
        if (now.texts.length < 2) expect([now.texts, now.slider]).toEqual([[], 56])
        if (now.slider < 90) expect(now.gap).toBe('0px')
        expect(now.parts[4].side).toBe(tight && !touch ? '4px' : '7px')
        if (layout !== 'Tall preview') expect([now.gap, now.slider, now.texts.length]).toEqual([width > 1140 ? '4px' : '0px', 90, 2])
        for (const name of ['Split', 'Remove beat']) await expect(s.button(name)).toHaveAttribute('title', /\((B|M)\)$/)
      })
    }
    await context.close()
  })

for (const width of [1024, 1280, 1440])
  test(`[LAY-09] times on the ruler and the title of the preview keep 8 px of room at ${width} px, in the four layouts`, async ({ studio: s, page }, info) => {
    test.setTimeout(60_000)
    await page.setViewportSize({ width, height: 800 })
    await s.open()
    for (const length of [7, 95, 4000]) {
      await openProject(s, info, project({ segments: [shot('m', 'quad', 0, length)], compounds: [{ id: 'C', duration: 1, multicam: { sound: 'a' }, scene: { tracks: [{ id: 'a', kind: 'overlay' }], overlays: [shot('in', 'quad', 0, 1, { track: 'a' })] } }], tracks: [{ id: 'o', kind: 'overlay' }], overlays: [shot('cam', 'C', 0, 1, { track: 'o', angle: 'a' })] }), length + '.mattcut')
      for (const layout of names) {
        await choose(page, layout)
        await page.getByTitle('Fit timeline').click()
        for (let step = 0; step < 8; step++) {
          const gap = await page.locator('.ruler > span').evaluateAll((all) => {
            const boxes = all.map((one) => one.getBoundingClientRect())
            return Math.min(...boxes.slice(1).map((box, i) => box.left - boxes[i].right))
          })
          expect(gap, `${layout}, ${length} s, step ${step}`).toBeGreaterThanOrEqual(8)
          const zoom = page.getByTitle('Zoom in', { exact: true })
          if (await zoom.isEnabled()) await zoom.click()
        }
        const { gap, seen } = await page.locator('.viewer .panelhead').evaluate((head) => {
          const range = document.createRange()
          range.selectNodeContents(head.querySelector('h2')!)
          const title = range.getBoundingClientRect(), box = head.querySelector('h2')!.getBoundingClientRect()
          return { gap: head.querySelector('select')!.getBoundingClientRect().left - title.right, seen: title.top < box.bottom - 4 }
        })
        if (seen) expect(gap, layout).toBeGreaterThanOrEqual(8)
        await expect(page.locator('.viewer').getByRole('heading', { name: 'Preview' })).toHaveCount(1)
      }
    }
  })

test('[LAY-09] the controls of the preview header keep 4 px of room, or none where the quality list would get too narrow', async ({ studio: s, page }, info) => {
  await s.open()
  const header = () => page.locator('.viewer .panelhead').evaluate((head) => {
    const parts = [...head.querySelectorAll('select, button')].map((one) => one.getBoundingClientRect()), box = head.getBoundingClientRect()
    return { gaps: [...new Set(parts.slice(1).map((part, i) => Math.round(part.left - parts[i].right)))], list: Math.round(parts[0].width), inside: parts[0].left >= box.left && parts.at(-1)!.right <= box.right }
  })
  const camera = {
    compounds: [{ id: 'C', duration: 1, multicam: { sound: 'a' }, scene: { tracks: [{ id: 'a', kind: 'overlay' }], overlays: [shot('in', 'quad', 0, 1, { track: 'a' })] } }],
    tracks: [{ id: 'o', kind: 'overlay' }], overlays: [shot('cam', 'C', 0, 1, { track: 'o', angle: 'a' })],
  }
  for (const angles of [false, true]) {
    await page.setViewportSize({ width: 1440, height: 800 })
    await openProject(s, info, project({ segments: [shot('m', 'quad', 0, 7)], ...(angles && camera) }), angles + '.mattcut')
    await expect(s.button('Angles')).toHaveCount(angles ? 1 : 0)
    for (const width of [1440, 1280, 1024]) for (const layout of names) {
      await page.setViewportSize({ width, height: 800 })
      await choose(page, layout)
      const none = width === 1024 && (layout === 'Tall preview' || (angles && layout === 'Media'))
      const { gaps, list, inside } = await header(), where = `${layout} ${width}${angles ? ' with Angles' : ''}`
      expect([gaps, inside], where).toEqual([[none ? 0 : 4], true])
      if (!none || !angles) expect(list, where).toBeGreaterThanOrEqual(85)
    }
    await page.setViewportSize({ width: 390, height: 844 })
    await expect.poll(header, 'phone').toEqual({ gaps: [4], list: angles ? 89 : 97, inside: true })
  }
})
