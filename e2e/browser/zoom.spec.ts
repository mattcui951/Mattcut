import { test, expect, Studio, type Draft } from '../studio'

const frame = async (s: Studio) => (await s.page.locator('.frame').boundingBox())!
const area = async (s: Studio) => (await s.page.locator('.preview-area').boundingBox())!
const zoom = (s: Studio) => s.page.getByLabel('Preview zoom')
/** Size of the picture against its size at Fit. */
const near = (value: number, wanted: number, by = 0.6) => expect(Math.abs(value - wanted), `${value} is ${wanted}`).toBeLessThanOrEqual(by)
const visual = (d: Draft) => d.segments[0].visual ?? {}

test('[PVW-07] Preview zoom changes the size of the picture only, and another project starts with Fit', async ({ studio: s, page }) => {
  await s.start('quad.png')
  const fit = await frame(s), before = await s.picture()
  expect(await zoom(s).locator('option').allInnerTexts()).toEqual(['Fit', '50%', '150%', '200%', '300%', '400%'])
  const size = () => s.canvas.evaluate((canvas: HTMLCanvasElement) => [canvas.width, canvas.height])
  const drawn = await size(), saved = await s.draft()
  for (const share of [0.5, 1.5, 2, 3, 4]) {
    await zoom(s).selectOption(String(share))
    const now = await frame(s)
    near(now.width, fit.width * share)
    near(now.height, fit.height * share)
    // The middle of the picture stays in the middle.
    near(now.x + now.width / 2, fit.x + fit.width / 2, 1)
    near(now.y + now.height / 2, fit.y + fit.height / 2, 1)
  }
  expect(await size()).toEqual(drawn)
  expect(await s.picture()).toBe(before)
  expect(await s.draft()).toEqual(saved)
  await s.click('Projects')
  await s.click('New project')
  await s.import('quad.png')
  await expect(zoom(s)).toHaveValue('1')
  near((await frame(s)).width, fit.width)
})

test('[PVW-08] Ctrl with the wheel zooms around the pointer between 50% and 400%, and the wheel and the middle button scroll', async ({ studio: s, page }) => {
  await s.start('quad.png')
  // Without the placement box over the picture.
  await s.tool('Audio')
  const fit = await frame(s)
  const at = { x: fit.x + fit.width * 0.3, y: fit.y + fit.height * 0.7 }
  const under = async () => { const now = await frame(s); return [(at.x - now.x) / now.width, (at.y - now.y) / now.height] }
  await page.mouse.move(at.x, at.y)
  // A plain wheel does nothing while the whole picture is visible.
  await page.mouse.wheel(0, 200)
  expect(await frame(s)).toEqual(fit)
  await page.keyboard.down('Control')
  await page.mouse.wheel(0, -260)
  await expect(zoom(s).locator('option:checked')).toHaveText('168%')
  await page.mouse.wheel(0, -200)
  await expect(zoom(s).locator('option:checked')).toHaveText('251%')
  for (const [i, share] of (await under()).entries()) near(share, [0.3, 0.7][i], 0.003)
  await page.mouse.wheel(0, -3000)
  await expect(zoom(s)).toHaveValue('4')
  await page.mouse.wheel(0, 6000)
  await expect(zoom(s)).toHaveValue('0.5')
  await page.keyboard.up('Control')
  expect(await page.evaluate(() => [visualViewport!.scale, innerWidth])).toEqual([1, page.viewportSize()!.width])

  await zoom(s).selectOption('2')
  await page.mouse.move(at.x, at.y)
  let from = await frame(s)
  await page.mouse.wheel(0, 40)
  await expect.poll(async () => Math.round((await frame(s)).y - from.y)).toBe(-40)
  await page.keyboard.down('Shift')
  await page.mouse.wheel(0, -30)
  await page.keyboard.up('Shift')
  await expect.poll(async () => Math.round((await frame(s)).x - from.x)).toBe(30)
  from = await frame(s)
  await page.mouse.down({ button: 'middle' })
  await page.mouse.move(at.x - 25, at.y + 15, { steps: 4 })
  await page.mouse.up({ button: 'middle' })
  near((await frame(s)).x, from.x - 25)
  near((await frame(s)).y, from.y + 15)
  // Released, the pointer no longer scrolls, and a click still plays.
  await page.mouse.move(at.x, at.y)
  near((await frame(s)).x, from.x - 25)
  // It stops at the edge of the picture.
  await page.mouse.wheel(9000, 9000)
  const end = await frame(s), box = await area(s)
  near(end.x + end.width, box.x + box.width)
  near(end.y + end.height, box.y + box.height)
  await page.mouse.click(at.x, at.y)
  await expect(page.getByTitle(/^Pause/)).toBeVisible()
})

test('[PVW-09] with the keyboard the preview zooms by steps, fits and scrolls', async ({ studio: s, page }) => {
  await s.start('quad.png')
  await page.locator('.timeline').click({ position: { x: 5, y: 5 } })
  await page.keyboard.press('=')
  await expect(zoom(s)).toHaveValue('1.5')
  await page.keyboard.press('=')
  await expect(zoom(s)).toHaveValue('2')
  await page.keyboard.press('0')
  await expect(zoom(s)).toHaveValue('1')
  await page.keyboard.press('-')
  await page.keyboard.press('-')
  await expect(zoom(s)).toHaveValue('0.5')
  await expect(page.locator('.preview-area')).not.toHaveAttribute('tabindex', '0')
  for (const value of ['1', '1.5', '2', '3', '4', '4']) {
    await page.keyboard.press('=')
    await expect(zoom(s)).toHaveValue(value)
  }
  const time = await s.time(), from = await frame(s)
  await page.getByRole('region', { name: 'Enlarged preview' }).focus()
  await page.keyboard.press('ArrowRight')
  await page.keyboard.press('ArrowUp')
  await page.keyboard.press('ArrowUp')
  const now = await frame(s)
  near(now.x, from.x - 40)
  near(now.y, from.y + 80)
  expect(await s.time()).toBe(time)
})

test('[PVW-10] placement by dragging is exact at every zoom, scrolled, in every layout', async ({ studio: s, page }) => {
  test.slow()
  await s.start('quad.png')
  await s.tool('Clip')
  const move = page.getByRole('button', { name: 'Move clip with arrow keys' })
  const resize = page.getByRole('button', { name: 'Resize clip with arrow keys' })
  const size = await resize.boundingBox()
  for (const layout of ['Default', 'Media', 'Timeline', 'Tall preview'])
    for (const share of [0.5, 2, 4]) await test.step(`${layout} ${share}`, async () => {
      await s.click('Layout')
      await page.getByRole('radio', { name: layout }).check()
      await page.keyboard.press('Escape')
      await zoom(s).selectOption(String(share))
      const box = await area(s)
      const at = { x: box.x + box.width / 2, y: box.y + box.height / 2 }
      if (share > 1) {
        await page.mouse.move(at.x, at.y)
        const from = await frame(s)
        await page.mouse.wheel(30, 20)
        await expect.poll(async () => { const now = await frame(s); return now.x + now.y - from.x - from.y }).toBeLessThan(-10)
      }
      await expect.poll(async () => Math.abs((await move.boundingBox())!.width - (await frame(s)).width) < 3).toBe(true)
      const before = (await move.boundingBox())!
      await page.mouse.move(at.x, at.y)
      await page.mouse.down()
      await page.mouse.move(at.x + 37, at.y - 23, { steps: 5 })
      await page.mouse.up()
      const after = (await move.boundingBox())!
      // Positions are kept with three digits of the picture's size.
      const picture = await frame(s), by = 0.6 + picture.width * 0.0005
      near(after.x, before.x + 37, by)
      near(after.y, before.y - 23, by)
      await s.saved()
      near(visual(await s.draft()).x, 37 / picture.width, 0.001)
      const handle = (await resize.boundingBox())!
      expect([handle.width, handle.height]).toEqual([size!.width, size!.height])
      await page.getByTitle(/^Undo/).click()
      await s.expectDraft((d) => visual(d).x ?? 0, 0)
    })
  // Outside of the frame the box stays visible and can be used.
  await zoom(s).selectOption('0.5')
  const picture = await frame(s)
  await page.mouse.move(picture.x + picture.width / 2, picture.y + picture.height / 2)
  await page.mouse.down()
  await page.mouse.move(picture.x + picture.width, picture.y + picture.height / 2, { steps: 5 })
  await page.mouse.up()
  const outside = { x: picture.x + picture.width * 1.25, y: picture.y + picture.height / 2 }
  expect(await page.evaluate(({ x, y }) => document.elementFromPoint(x, y)!.className, outside)).toBe('visual-placement-move')
})

test('[PVW-11] full screen shows the whole picture and returns to the zoom and place from before', async ({ studio: s, page }) => {
  await s.start('quad.png')
  await zoom(s).selectOption('2')
  const box = await area(s)
  await page.mouse.move(box.x + 50, box.y + 50)
  await page.mouse.wheel(60, 40)
  const from = await frame(s)
  await page.getByTitle('Full screen').click()
  await expect.poll(() => page.evaluate(() => !!document.fullscreenElement)).toBe(true)
  await expect(zoom(s)).toHaveValue('1')
  await expect(zoom(s)).toBeDisabled()
  const full = await frame(s), room = await area(s)
  expect(full.width <= room.width + 1 && full.height <= room.height + 1).toBe(true)
  await page.getByTitle('Full screen').click()
  await expect.poll(() => page.evaluate(() => !!document.fullscreenElement)).toBe(false)
  await expect(zoom(s)).toHaveValue('2')
  await expect.poll(async () => { const now = await frame(s); return Math.abs(now.x - from.x) < 2 && Math.abs(now.y - from.y) < 2 }).toBe(true)
})

test('[PVW-12] by touch two fingers zoom and one finger scrolls, except on the placement handles', async ({ browser, baseURL }) => {
  const context = await browser.newContext({ baseURL, viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, serviceWorkers: 'block' })
  const page = await context.newPage(), s = new Studio(page)
  await s.open()
  const session = await context.newCDPSession(page)
  const send = (type: string, touchPoints: { x: number; y: number }[]) => session.send('Input.dispatchTouchEvent', { type, touchPoints } as never)
  const gesture = async (from: number[][], to: number[][]) => {
    const at = (share: number) => from.map(([x, y], i) => ({ x: x + (to[i][0] - x) * share, y: y + (to[i][1] - y) * share, id: i }))
    for (let i = 1; i <= from.length; i++) await send('touchStart', at(0).slice(0, i))
    for (let i = 1; i <= 8; i++) await send('touchMove', at(i / 8))
    await send('touchEnd', [])
  }
  const fit = await frame(s), x = fit.x + fit.width / 2, y = fit.y + fit.height / 2
  // Without a selected shot the picture itself is touched.
  const tool = async (name: 'Audio' | 'Clip') => {
    await s.click('Tools')
    await s.tool(name)
    await page.locator('.mobiletabs').getByRole('button', { name: 'Preview' }).click()
  }
  await tool('Audio')
  await expect(page.locator('.visual-placement')).toHaveCount(0)
  await gesture([[x - 40, y], [x + 40, y]], [[x - 100, y], [x + 100, y]])
  await expect(zoom(s).locator('option:checked')).toHaveText('250%')
  near((await frame(s)).width, fit.width * 2.5, 2)
  expect(await page.evaluate(() => visualViewport!.scale)).toBe(1)
  let from = await frame(s)
  await gesture([[x, y]], [[x - 50, y - 20]])
  near((await frame(s)).x, from.x - 50, 1.5)
  near((await frame(s)).y, from.y - 20, 1.5)
  await expect(page.getByTitle(/^Play( |$)/)).toBeVisible()
  // With a selected shot one finger moves the shot, and two fingers still zoom.
  await tool('Clip')
  const handle = page.getByRole('button', { name: 'Move clip with arrow keys' })
  await expect(handle).toBeVisible()
  from = await frame(s)
  const place = (await handle.boundingBox())!
  await gesture([[x, y]], [[x + 30, y + 10]])
  expect((await frame(s)).x).toBe(from.x)
  near((await handle.boundingBox())!.x, place.x + 30, 1.5)
  await s.saved()
  const moved = visual(await s.draft())
  await gesture([[x - 80, y], [x + 80, y]], [[x - 40, y], [x + 40, y]])
  await expect(zoom(s).locator('option:checked')).toHaveText('125%')
  await s.saved()
  expect(visual(await s.draft())).toEqual(moved)
  await page.touchscreen.tap(x, y - 20)
  await context.close()
})
