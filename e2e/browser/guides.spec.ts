import { test, expect, Studio, type Draft } from '../studio'
import { layers, openProject } from '../project'

const all = (d: Draft) => (d.guides ?? []).map((one: Draft) => one.axis + ' ' + Math.round(one.at * (one.axis === 'x' ? 1280 : 720)))
const menu = (s: Studio) => s.dialog('Rulers and guides')
async function choose(s: Studio, ...names: string[]) {
  await s.page.getByTitle('Rulers and guides').click()
  for (const name of names)
    if (/^(Add|Clear)/.test(name)) await s.button(name, menu(s)).click()
    else await menu(s).getByLabel(name).click()
  await s.page.keyboard.press('Escape')
  await expect(menu(s)).toBeHidden()
}
const guide = (s: Studio, name: 'Vertical' | 'Horizontal') => s.page.getByRole('slider', { name: name + ' guide' })
const frame = async (s: Studio) => (await s.page.locator('.frame').boundingBox())!
const near = (value: number, wanted: number, by = 1) => expect(Math.abs(value - wanted), `${value} is ${wanted}`).toBeLessThanOrEqual(by)

test('[GDE-01][GDE-03][GDE-04][GDE-06] guides are added in the middle, moved with the keyboard, removed and cleared, each in one step', async ({ studio: s, page }) => {
  await s.start('quad.png')
  const steps = await s.canvas.evaluate((canvas: HTMLCanvasElement) => canvas.width)
  expect(steps).toBe(1280)
  const before = await s.picture()
  await page.getByTitle('Rulers and guides').click()
  await expect(menu(s).getByLabel('Show guides')).toBeChecked()
  await expect(menu(s).getByLabel('Show rulers')).not.toBeChecked()
  await expect(menu(s).getByLabel('Lock guides')).not.toBeChecked()
  await expect(s.button('Clear guides', menu(s))).toBeDisabled()
  await menu(s).getByLabel('Show guides').uncheck()
  await s.button('Add vertical guide', menu(s)).click()
  await expect(guide(s, 'Vertical')).toBeFocused()
  await s.expectDraft(all, ['x 640'])
  await page.keyboard.press('ArrowRight')
  await s.expectDraft(all, ['x 641'])
  await page.keyboard.press('Shift+ArrowLeft')
  await s.expectDraft(all, ['x 631'])
  await expect(guide(s, 'Vertical')).toHaveAttribute('aria-valuetext', '631 pixels')
  // The other arrows do nothing, and the playhead stays.
  await page.keyboard.press('ArrowUp')
  expect(await s.time()).toBe(0)
  await choose(s, 'Add horizontal guide')
  await expect(guide(s, 'Horizontal')).toHaveAttribute('aria-valuenow', '360')
  await s.edits(all, async () => {
    await guide(s, 'Horizontal').focus()
    await page.keyboard.press('Shift+ArrowDown')
  }, ['x 631', 'y 370'])
  await s.edits(all, async () => {
    await guide(s, 'Vertical').focus()
    await page.keyboard.press('Delete')
  }, ['y 370'])
  await expect(s.shots).toHaveCount(1)
  expect(await s.picture()).toBe(before)
  await s.edits(all, () => choose(s, 'Clear guides'), [])
  await expect(page.locator('.canvas-guide')).toHaveCount(0)
})

test('[GDE-02][GDE-07] guides are pulled out of the rulers and dragged, at every zoom, and dropped outside to remove them', async ({ studio: s, page }) => {
  await s.start('quad.png')
  await s.tool('Audio')
  await choose(s, 'Show rulers')
  const top = page.locator('.top-ruler'), left = page.locator('.left-ruler')
  expect([(await top.boundingBox())!.height, (await left.boundingBox())!.width]).toEqual([18, 18])
  let count = 0
  for (const zoom of ['1', '2', '0.5']) {
    await page.getByLabel('Preview zoom').selectOption(zoom)
    const box = await frame(s), from = (await left.boundingBox())!
    const x = Math.max(box.x, from.x + 18) + 60, y = from.y + from.height / 2
    await s.edits((d) => (d.guides ?? []).length, async () => {
      await page.mouse.move(from.x + 9, y)
      await page.mouse.down()
      await page.mouse.move(x, y, { steps: 5 })
      const pixel = Math.round(((x - box.x) / box.width) * 1280)
      await expect(page.locator('.canvas-guide output')).toHaveText(pixel + ' px')
      await page.mouse.up()
    }, ++count)
    await expect(page.locator('.canvas-guide output')).toHaveCount(0)
    const line = (await guide(s, 'Vertical').last().boundingBox())!
    near(line.x + 4, x)
    expect(line.width).toBe(8)
  }
  await s.edits((d) => (d.guides ?? []).at(-1).axis, async () => {
    const from = (await top.boundingBox())!, box = await frame(s)
    await page.mouse.move(from.x + 80, from.y + 9)
    await page.mouse.down()
    await page.mouse.move(from.x + 80, box.y + box.height / 4, { steps: 5 })
    await page.mouse.up()
  }, 'y')
  await expect(guide(s, 'Horizontal')).toHaveAttribute('aria-valuenow', /^1(79|80|81)$/)
  // An existing one, first inside, then out.
  await page.getByLabel('Preview zoom').selectOption('1')
  const box = await frame(s)
  const carry = async (to: number) => {
    const line = (await guide(s, 'Horizontal').boundingBox())!
    await page.mouse.move(box.x + box.width - 30, line.y + 4)
    await page.mouse.down()
    await page.mouse.move(box.x + box.width - 30, to, { steps: 5 })
  }
  await s.edits((d) => Math.round(d.guides.at(-1).at * 100), async () => { await carry(box.y + box.height * 0.75); await page.mouse.up() }, 75)
  await carry(box.y + box.height * 0.5)
  await page.keyboard.press('Escape')
  await page.mouse.up()
  await expect(guide(s, 'Horizontal')).toHaveAttribute('aria-valuenow', '540')
  await s.edits((d) => d.guides.length, async () => { await carry(box.y + box.height + 40); await page.mouse.up() }, 3)
})

test('[GDE-02] the rulers count canvas pixels from the corner of the frame and follow zoom and scrolling', async ({ studio: s, page }) => {
  await s.start('quad.png')
  await choose(s, 'Show rulers')
  const check = async () => {
    const read = () => page.evaluate(() => {
      const list = (name: string, side: 'left' | 'top') => [...document.querySelectorAll(`.${name} span`)].map((el) => [Number(el.textContent), el.getBoundingClientRect()[side]])
      const box = document.querySelector('.frame')!.getBoundingClientRect(), room = document.querySelector('.preview-area')!.getBoundingClientRect()
      return { x: list('top-ruler', 'left'), y: list('left-ruler', 'top'), left: box.left, top: box.top, scale: box.width / 1280, room: [room.left, room.right, room.top, room.bottom] }
    })
    await expect.poll(async () => { const now = await read(); return Math.max(...now.x.map(([value, at]) => Math.abs(now.left + value * now.scale - at))) }).toBeLessThan(1)
    const now = await read()
    for (const [value, at] of now.y) near(at, now.top + value * now.scale)
    const step = now.x[1][0] - now.x[0][0]
    expect([1, 2, 5]).toContain(Number(String(step)[0]))
    expect(step * now.scale).toBeGreaterThanOrEqual(50)
    for (const [list, from, to] of [[now.x, now.room[0], now.room[1]], [now.y, now.room[2], now.room[3]]] as const) {
      expect(list[0][1] - from).toBeLessThan(step * now.scale + 1)
      expect(to - list.at(-1)![1]).toBeLessThan(step * now.scale + 1)
    }
    return step
  }
  const steps = []
  for (const zoom of ['1', '4', '0.5']) {
    await page.getByLabel('Preview zoom').selectOption(zoom)
    steps.push(await check())
  }
  expect(steps[1]).toBeLessThan(steps[0])
  expect(steps[2]).toBeGreaterThan(steps[0])
  await page.getByLabel('Preview zoom').selectOption('3')
  await page.locator('.preview-area').hover()
  await page.mouse.wheel(90, 70)
  await check()
  await page.getByLabel('Canvas aspect ratio').selectOption('9:16')
  await expect(page.locator('.top-ruler span').first()).toBeVisible()
})

test('[GDE-01][GDE-05] guides can be hidden and locked, and are gone during playback and in full screen', async ({ studio: s, page }) => {
  await s.start('clip.mp4')
  await s.tool('Audio')
  await choose(s, 'Add vertical guide')
  await choose(s, 'Show guides')
  await expect(page.locator('.canvas-guide')).toHaveCount(0)
  await choose(s, 'Show guides', 'Lock guides')
  const line = guide(s, 'Vertical')
  await expect(line).toHaveAttribute('aria-disabled', 'true')
  await s.saved()
  const box = await frame(s)
  await page.mouse.move(box.x + box.width / 2, box.y + 30)
  await page.mouse.down()
  await page.mouse.move(box.x + 50, box.y + 30, { steps: 4 })
  await page.mouse.up()
  await line.focus()
  for (const key of ['ArrowLeft', 'Delete']) await page.keyboard.press(key)
  await s.saved()
  await expect(s.shots).toHaveCount(1)
  expect(all(await s.draft())).toEqual(['x 640'])
  if (await page.getByTitle(/^Pause/).count()) await page.getByTitle(/^Pause/).click()
  await page.getByTitle(/^Play( |$)/).click()
  await expect(line).toHaveCount(0)
  await page.getByTitle(/^Pause/).click()
  await expect(line).toHaveCount(1)
  await page.getByTitle('Full screen').click()
  await expect(line).toHaveCount(0)
  await page.getByTitle('Full screen').click()
  await expect(line).toHaveCount(1)
  // The switches stay on this device.
  await page.reload()
  await s.idle()
  await page.getByTitle('Rulers and guides').click()
  await expect(menu(s).getByLabel('Lock guides')).toBeChecked()
})

test('[GDE-03] guides belong to their timeline, stay in place in another aspect ratio, and end at 50', async ({ studio: s, page }, info) => {
  await s.open()
  const guides = Array.from({ length: 49 }, (_, i) => ({ id: 'g' + i, axis: 'x', at: (i + 1) / 64 }))
  await openProject(s, info, layers({ guides }))
  await choose(s, 'Add horizontal guide')
  await s.expectDraft((d) => d.guides.length, 50)
  await page.getByTitle('Rulers and guides').click()
  await expect(s.button('Add vertical guide', menu(s))).toBeDisabled()
  await page.keyboard.press('Escape')
  const kept = (await s.draft()).guides
  await page.getByLabel('Canvas aspect ratio').selectOption('9:16')
  await s.expectDraft((d) => [d.ratio, d.guides], ['9:16', kept])
  await page.locator('.sequence-trigger').click()
  await s.click('New timeline')
  await s.click('Create timeline')
  await s.expectDraft((d) => [d.guides ?? null, d.otherSequences[0].timeline.guides.length], [null, 50])
})

for (const touch of [false, true])
  test(`[GDE-07] guides lie above the box that moves the clip and below its resize handle, by ${touch ? 'touch' : 'mouse'}`, async ({ browser, baseURL }) => {
    const context = await browser.newContext({ baseURL, serviceWorkers: 'block', ...(touch && { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true }) })
    const page = await context.newPage(), s = new Studio(page)
    if (touch) await s.open()
    else await s.start('quad.png')
    if (touch) await s.click('Tools')
    await s.tool('Clip')
    if (touch) await page.locator('.mobiletabs').getByRole('button', { name: 'Preview' }).click()
    const add = async () => {
      await choose(s, 'Add vertical guide')
      await choose(s, 'Add horizontal guide')
    }
    await add()
    const session = await context.newCDPSession(page)
    const send = (type: string, ...points: number[][]) => session.send('Input.dispatchTouchEvent', { type, touchPoints: points.map(([x, y]) => ({ x, y })) } as never)
    const drag = async (x: number, y: number, dx: number, dy: number) => {
      if (touch) await send('touchStart', [x, y])
      else await page.mouse.move(x, y).then(() => page.mouse.down())
      for (let i = 1; i <= 5; i++) await (touch ? send('touchMove', [x + (dx * i) / 5, y + (dy * i) / 5]) : page.mouse.move(x + (dx * i) / 5, y + (dy * i) / 5))
      await (touch ? send('touchEnd') : page.mouse.up())
      await s.saved()
    }
    /** Where the guides and the clip are, in pixels of the screen. */
    const places = async () => {
      const d = await s.draft(), box = await frame(s), { x = 0, y = 0, scaleX = 1 } = d.segments[0].visual ?? {}
      return { guides: d.guides.map((one: Draft) => one.at * (one.axis === 'x' ? box.width : box.height)), clip: [x * box.width, y * box.height], scale: scaleX }
    }
    const moved = async (by: { guides?: number[]; clip?: number[] }, act: () => Promise<void>) => {
      const from = await places()
      await act()
      const to = await places()
      for (const i of [0, 1]) {
        near(to.guides[i] - from.guides[i], by.guides?.[i] ?? 0, by.guides?.[i] ? 1.5 : 0)
        near(to.clip[i] - from.clip[i], by.clip?.[i] ?? 0, by.clip?.[i] ? 1.5 : 0)
      }
      return to.scale - from.scale
    }
    const undo = async () => {
      await page.getByTitle(/^Undo/).click()
      await s.saved()
    }
    for (const zoom of ['1', '2']) await test.step('zoom ' + zoom, async () => {
      await page.getByLabel('Preview zoom').selectOption(zoom)
      await page.locator('.preview-area').evaluate((el) => el.scrollTo((el.scrollWidth - el.clientWidth) / 2, (el.scrollHeight - el.clientHeight) / 2))
      const box = await frame(s), x = box.x + box.width / 2, y = box.y + box.height / 2
      expect(await moved({ guides: [30, 0] }, () => drag(x, y - 40, 30, 0))).toBe(0)
      expect(await moved({ guides: [0, 25] }, () => drag(x - 60, y, 0, 25))).toBe(0)
      expect(await moved({ clip: [20, -15] }, () => drag(x - 60, y - 40, 20, -15))).toBe(0)
      await undo()
      // The end of the frame, with a guide through the handle.
      await page.locator('.preview-area').evaluate((el) => el.scrollTo(el.scrollWidth, el.scrollHeight))
      const end = await frame(s), right = end.x + end.width, bottom = end.y + end.height
      const line = (await guide(s, 'Vertical').boundingBox())!, at = line.x + line.width / 2
      await moved({ guides: [right - 10 - at, 0] }, () => drag(at, bottom - 60, right - 10 - at, 0))
      expect(await moved({}, () => drag(right - 10, bottom - 10, -40, -22))).toBeLessThan(-0.05)
      await undo()
      await choose(s, 'Lock guides')
      expect(await moved({ clip: [-20, -15] }, () => drag(right - 10, bottom - 60, -20, -15))).toBe(0)
      await undo()
      await choose(s, 'Lock guides', 'Show guides')
      expect(await moved({ clip: [-20, -15] }, () => drag(right - 10, bottom - 60, -20, -15))).toBe(0)
      await undo()
      await choose(s, 'Show guides', 'Clear guides')
      await add()
    })
    await context.close()
  })

test('[GDE-07] by touch a guide has a grab area of 24 px, and a second finger zooms instead of moving it', async ({ browser, baseURL }) => {
  const context = await browser.newContext({ baseURL, viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, serviceWorkers: 'block' })
  const page = await context.newPage(), s = new Studio(page)
  await s.open()
  await s.click('Tools')
  await s.tool('Audio')
  await page.locator('.mobiletabs').getByRole('button', { name: 'Preview' }).click()
  await choose(s, 'Add vertical guide')
  const line = guide(s, 'Vertical'), box = (await line.boundingBox())!
  expect(box.width).toBe(24)
  const session = await context.newCDPSession(page)
  const send = (type: string, ...points: number[][]) => session.send('Input.dispatchTouchEvent', { type, touchPoints: points.map(([x, y], id) => ({ x, y, id })) } as never)
  const x = box.x + 3, y = box.y + box.height / 2
  await send('touchStart', [x, y])
  for (let i = 1; i <= 6; i++) await send('touchMove', [x + i * 8, y])
  await send('touchEnd')
  const picture = await frame(s), wanted = Math.round(0.5 * 1280 + ((48 - 9) / picture.width) * 1280)
  await expect.poll(async () => Math.abs(Number(await line.getAttribute('aria-valuenow')) - wanted) <= 4).toBe(true)
  await s.saved()
  const kept = all(await s.draft())
  await send('touchStart', [x + 48, y])
  await send('touchMove', [x + 52, y])
  await send('touchStart', [x + 52, y], [x - 48, y])
  for (let i = 1; i <= 5; i++) await send('touchMove', [x + 52 + i * 10, y], [x - 48 - i * 10, y])
  await send('touchEnd')
  await expect(page.getByLabel('Preview zoom').locator('option:checked')).toHaveText('200%')
  await s.saved()
  expect(all(await s.draft())).toEqual(kept)
  await context.close()
})
