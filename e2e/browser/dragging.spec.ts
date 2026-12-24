import type { Locator, Page } from '@playwright/test'
import { cue, layers, openProject, project, shot } from '../project'
import { test, expect, Studio, type Draft } from '../studio'

const every = (d: Draft): Draft[] => [...d.segments, ...d.overlays, ...d.texts, ...d.audio]
/** A drag ends on a whole pixel, which is about 0.01 s. */
const round = (n: number) => Math.round(n * 10) / 10
const exact = (n: number) => Math.round(n * 1000) / 1000
const names: Record<string, string> = { overlay: 'o', caption: 'c', title: 't', audio: 'a', main: 'main' }
/** Where an item is: its track, counted within its kind, then its start and end. */
const place = (id: string, near = round) => (d: Draft) => {
  const item = every(d).find((x) => x.id === id)!
  const track = d.tracks.find((t: Draft) => t.id === (item.track ?? 'main'))
  const row = d.tracks.filter((t: Draft) => t.kind === track.kind).indexOf(track) + 1
  return [track.kind === 'main' ? 'main' : names[track.kind] + row, near(item.start), near(item.end)].join(' ')
}
const places = (...ids: string[]) => (d: Draft) => ids.map((id) => place(id)(d))
const shots = (d: Draft) => d.segments.map((x: Draft) => [x.id, round(x.start), round(x.end)].join(' '))
/** A row by the id of its track or of an item on it. */
const row = (page: Page, id: string) => page.locator(`[data-track]:is([data-track="${id}"], :has([data-item="${id}"]))`)

async function start(s: Studio, info: Parameters<typeof openProject>[1], data = layers(), snap = false) {
  await s.open()
  await openProject(s, info, data)
  if (!snap) await s.page.getByTitle('Snap to cuts, beats and markers').click()
}
const perSecond = async (s: Studio) => (await row(s.page, 'main').boundingBox())!.width / (await s.draft()).duration
const middle = async (item: Locator) => {
  const box = (await item.boundingBox())!
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 }
}
/** Presses the middle of an item and moves by a time, into a row or to a height in pixels. Leaves the button down. */
async function grab(s: Studio, id: string, time: number, to?: string | ((y: number) => Promise<number>)) {
  const { page } = s
  await s.item(id).scrollIntoViewIfNeeded()
  const from = await middle(s.item(id))
  const y = !to ? from.y : typeof to === 'string' ? (await middle(row(page, to))).y : await to(from.y)
  await page.mouse.move(from.x, from.y)
  await page.mouse.down()
  await page.mouse.move(from.x + time * (await perSecond(s)), y, { steps: 6 })
}
const drop = async (s: Studio, ...args: Parameters<typeof grab> extends [Studio, ...infer A] ? A : never) => {
  await grab(s, ...args)
  await s.page.mouse.up()
}
const above = (page: Page, id: string) => async () => (await row(page, id).boundingBox())!.y - 2

test('[DRG-01] items of every kind move in time, alone and together, and Escape gives a drag up', async ({ studio: s, page }, info) => {
  await start(s, info)
  await s.edits(place('o-late'), () => drop(s, 'o-late', 1), 'o1 6 8')
  await s.edits(place('Second caption'), () => drop(s, 'Second caption', 2), 'c1 5 7')
  await s.edits(place('Top title'), () => drop(s, 'Top title', -1), 't2 1 4')
  await s.edits(place('s2'), () => drop(s, 's2', 1), 'a1 5 7')
  await s.expectTime(0)
  await s.item('o-late').click()
  await s.item('s2').click({ modifiers: ['Control'] })
  await s.item('Top title').click({ modifiers: ['Control'] })
  // The first item stops at the start, and the others keep their distance to it.
  await s.edits(places('o-late', 's2', 'Top title'), () => drop(s, 'Top title', -3), ['o1 5 7', 'a1 4 6', 't2 0 3'])
  await grab(s, 'Top title', 2)
  await expect(s.item('Top title').locator('..')).toHaveAttribute('data-dragged')
  await page.keyboard.press('Escape')
  await expect(s.item('Top title').locator('..')).not.toHaveAttribute('data-dragged')
  await page.mouse.up()
  await s.expectDraft(places('o-late', 's2', 'Top title'), ['o1 5 7', 'a1 4 6', 't2 0 3'])
  // A movement under 4 px is a click.
  await s.item('s3').scrollIntoViewIfNeeded()
  await s.drag(s.item('s3'), 3)
  await s.expectDraft(place('s3'), 'a2 1 3')
  await expect(s.item('s3')).toHaveAttribute('aria-pressed', 'true')
})

test('[DRG-02] items change tracks within their kind, and a taken place gives a new track', async ({ studio: s, page }, info) => {
  await start(s, info)
  await s.edits(place('o-late'), () => drop(s, 'o-late', 0, 'o2'), 'o2 5 7')
  await s.edits(place('Second caption'), () => drop(s, 'Second caption', 0, 'c2'), 'c2 3 5')
  await s.edits(place('s2'), () => drop(s, 's2', 0, 'a2'), 'a2 4 6')
  // The upper title is in the way. The new track is above it, and the empty one below goes.
  await s.edits(places('Low title', 'Top title'), () => drop(s, 'Low title', 0, 't2'), ['t2 0 3', 't1 2 5'])
  for (const wrong of ['c1', 'o2', 'main', 'a1']) {
    await grab(s, 'Top title', 1, wrong)
    await expect(page.locator('.sequence')).toHaveClass(/refused/)
    await expect(s.item('Top title')).toHaveCSS('cursor', 'not-allowed')
    await page.keyboard.press('Escape')
    await page.mouse.up()
  }
  await s.edits(place('Top title'), () => drop(s, 'Top title', 1, 'c1'), 't1 3 6')
  // Several items of one kind keep their distance in tracks.
  await s.item('o-low').click()
  await s.item('o-top').click({ modifiers: ['Control'] })
  await s.edits(places('o-low', 'o-top', 'o-late'), () => drop(s, 'o-top', 0, above(page, 'o2')), ['o1 0.5 2.5', 'o2 1 4', 'o1 5 7'])
  // Items of different kinds move in time only.
  await s.item('First caption').click()
  await s.item('o-top').click({ modifiers: ['Control'] })
  await s.edits(places('First caption', 'o-top'), () => drop(s, 'o-top', 0.5, 'o-late'), ['c1 0.5 2.5', 'o2 1.5 4.5'])
})

test('[DRG-03] the space between and around rows makes a new track there', async ({ studio: s, page }, info) => {
  await start(s, info)
  await grab(s, 'o-late', 0, above(page, 'o1'))
  await expect(page.locator('.trackline')).toBeVisible()
  await page.keyboard.press('Escape')
  await page.mouse.up()
  await expect(page.locator('.trackline')).toHaveCount(0)
  await s.edits(places('o-low', 'o-late', 'o-top'), () => drop(s, 'o-late', 0, above(page, 'o1')), ['o1 0.5 2.5', 'o2 5 7', 'o3 1 4'])
  await s.edits(place('Second caption'), () => drop(s, 'Second caption', 0, above(page, 'c2')), 'c3 3 5')
  await s.edits(place('s1'), () => drop(s, 's1', 0, async () => {
    await row(page, 'a2').scrollIntoViewIfNeeded()
    const box = (await row(page, 'a2').boundingBox())!
    return box.y + box.height + 2
  }), 'a3 0.5 2.5')
})

test('[DRG-04] with the magnet on, shots go to the nearest cut and take other selected items along', async ({ studio: s, page }, info) => {
  await start(s, info)
  await grab(s, 'm1', 4)
  await expect(page.locator('.insertline')).toBeVisible()
  const line = (await page.locator('.insertline').boundingBox())!, main = (await row(page, 'main').boundingBox())!
  expect(line.x + 1.5 - main.x).toBeCloseTo(6 * (await perSecond(s)), -1)
  await page.keyboard.press('Escape')
  await page.mouse.up()
  await s.edits(shots, () => drop(s, 'm1', 4), ['m2 0 3', 'm1 3 6', 'm3 6 10'])
  await s.item('m1').click()
  await s.item('o-top').click({ modifiers: ['Control'] })
  await s.item('s1').click({ modifiers: ['Control'] })
  // The sound lands on another one, so it gets a track below.
  await s.edits((d) => [shots(d), place('o-top')(d), place('s1')(d)], () => drop(s, 'm1', 4), [['m2 0 3', 'm3 3 7', 'm1 7 10'], 'o2 5 8', 'a2 4.5 6.5'])
  await s.item('m2').click()
  await page.keyboard.press('l')
  await drop(s, 'm3', -4)
  await expect(s.notice).toContainText('Unlock later shots before shifting their timing.')
})

test('[DRG-05] shots leave the main track with their look and overlays go into it', async ({ studio: s, page }, info) => {
  const look = { visual: { rotation: 12, saturation: 0.5 }, transition: 'dissolve', transitionDuration: 0.4 }
  await start(s, info, layers({ segments: [shot('m1', 'clip', 0, 3), shot('m2', 'quad', 3, 6, look), shot('m3', 'brown', 6, 10)] }))
  await s.edits((d) => [shots(d), place('m2')(d), d.overlays.at(-1)], () => drop(s, 'm2', 4, 'o1'), [
    ['m1 0 3', 'm3 3 7'], 'o1 7 10', { id: 'm2', clipId: 'quad', start: expect.closeTo(7, 1), end: expect.closeTo(10, 1), offset: 0, locked: false, visual: look.visual, track: 'o1' },
  ])
  await s.edits((d) => [shots(d), d.segments[1].visual], () => drop(s, 'm2', -4, 'main'), [['m1 0 3', 'm2 3 6', 'm3 6 10'], look.visual])
  await page.getByTitle('Main track magnet').click()
  await s.edits(shots, () => drop(s, 'm3', 2), ['m1 0 3', 'm2 3 6', 'm3 8 12'])
  // Occupied time of the main track gives an overlay track right above it.
  await s.edits((d) => [shots(d), place('m3')(d), place('o-low')(d)], () => drop(s, 'm3', -4), [['m1 0 3', 'm2 3 6'], 'o1 4 8', 'o2 0.5 2.5'])
  // The main track lay near the lower edge, where a drag scrolls on until the release.
  await page.locator('.scroll').evaluate((el) => { el.scrollTop = el.scrollHeight })
  await s.edits((d) => [shots(d), place('o-late')(d)], () => drop(s, 'o-late', 3, 'main'), [['m1 0 3', 'm2 3 6', 'o-late 8 10'], 'main 8 10'])
})

test('[DRG-06] both edges of a dragged item snap to cuts, items, markers and the playhead, unless snapping is off', async ({ studio: s, page }, info) => {
  await start(s, info, layers({ markers: [7.4] }), true)
  const second = await perSecond(s)
  const near = async (id: string, time: number, off: number) => drop(s, id, time + off / second)
  await grab(s, 'o-late', 1 + 5 / second)
  await expect(page.locator('.snapline')).toBeVisible()
  await page.keyboard.press('Escape')
  await page.mouse.up()
  await s.edits(place('o-late', exact), () => near('o-late', 1, 5), 'o1 6 8')
  await s.edits(place('o-late', exact), () => near('o-late', -0.6, -6), 'o1 5.4 7.4')
  await s.seek(8.7)
  await s.edits(place('o-late', exact), () => near('o-late', 1.3, 6), 'o1 6.7 8.7')
  await near('o-late', -0.3, 12)
  await expect.poll(async () => place('o-late', exact)(await s.draft())).not.toBe('o1 6.4 8.4')
  await page.getByTitle('Undo (Ctrl+Z)').click()
  await page.getByTitle('Snap to cuts, beats and markers').click()
  await near('o-late', -0.7, 5)
  await expect.poll(async () => every(await s.draft()).find(({ id }) => id === 'o-late')!.start).toBeCloseTo(6 + 5 / second, 2)
})

test('[DRG-07] both ends of every item can be dragged, and stop at a neighbour or the end of a sound', async ({ studio: s, page }, info) => {
  await start(s, info)
  const edge = (id: string, side: 'start' | 'end') => s.item(id).locator(`xpath=../div[@data-edge="${side}"]`)
  const trim = async (id: string, side: 'start' | 'end', time: number) => {
    await s.item(id).scrollIntoViewIfNeeded()
    await s.item(id).hover()
    await expect(edge(id, side)).toBeVisible()
    await expect(edge(id, side)).toHaveCSS('width', '8px')
    await s.drag(edge(id, side), time * (await perSecond(s)))
  }
  await s.edits(place('o-late'), () => trim('o-late', 'start', 0.5), 'o1 5.5 7')
  await s.edits(place('o-low'), () => trim('o-low', 'end', 1), 'o1 0.5 3.5')
  await s.edits(place('Top title'), () => trim('Top title', 'start', 1), 't2 3 5')
  await s.edits(place('First caption'), () => trim('First caption', 'end', 5), 'c1 0 3')
  await s.edits((d) => [place('s1')(d), round(d.audio[0].offset)], () => trim('s1', 'start', 0.5), ['a1 1 2.5', 0.5])
  await trim('s1', 'end', -0.5)
  await s.expectDraft(place('s1'), 'a1 1 2')
  await trim('s1', 'end', 1.5)
  await s.expectDraft(place('s1'), 'a1 1 2.5')
  // With the magnet on, later shots move along.
  await s.edits(shots, () => trim('m1', 'start', 1), ['m1 0 2', 'm2 2 5', 'm3 5 9'])
  await page.getByTitle('Main track magnet').click()
  await s.edits(shots, () => trim('m1', 'start', 1), ['m1 1 2', 'm2 2 5', 'm3 5 9'])
  await s.edits(shots, () => trim('m3', 'end', -1), ['m1 1 2', 'm2 2 5', 'm3 5 8'])
  await grab(s, 'o-late', 0)
  await page.mouse.up()
  await trim('o-late', 'end', -5)
  await s.expectDraft((d) => { const x = every(d).find(({ id }) => id === 'o-late')!; return exact(x.end - x.start) }, 0.06)
})

test('[DRG-08] comma and period move by frames, and a held key is one undo step', async ({ studio: s, page }, info) => {
  await start(s, info, layers({ fps: 25, frameStep: 10 }))
  await s.item('o-late').click()
  await s.edits(place('o-late', exact), () => page.keyboard.press('.'), 'o1 5.04 7.04')
  await s.edits(place('o-late', exact), () => page.keyboard.press('Shift+>'), 'o1 5.44 7.44')
  await s.edits(place('o-late', exact), () => page.keyboard.press(','), 'o1 5.4 7.4')
  await s.edits(place('o-late', exact), () => page.keyboard.press('Shift+<'), 'o1 5 7')
  await s.edits(place('o-late', exact), async () => {
    for (let i = 0; i < 25; i++) await page.keyboard.down('.')
    await page.keyboard.up('.')
  }, 'o1 6 8')
  // The neighbour stops it.
  await s.item('o-low').click()
  await s.edits(place('o-low', exact), async () => {
    await page.keyboard.down('Shift')
    for (let i = 0; i < 12; i++) await page.keyboard.down('Period')
    await page.keyboard.up('Period')
    await page.keyboard.up('Shift')
  }, 'o1 4 6')
  await s.item('m2').click()
  await page.keyboard.press('.')
  await expect(s.notice).toContainText('Turn off the main track magnet to move shots freely.')
  await page.getByTitle('Main track magnet').click()
  await s.item('m3').click()
  await s.edits(shots, () => page.keyboard.press('Shift+>'), ['m1 0 3', 'm2 3 6', 'm3 6.4 10.4'])
})

test('[DRG-09] Alt+Shift+Up and Down move items to the next track', async ({ studio: s, page }, info) => {
  await start(s, info, layers({ markers: [2] }))
  await s.item('o-late').click()
  await s.edits(place('o-late'), () => page.keyboard.press('Alt+Shift+ArrowUp'), 'o2 5 7')
  await s.edits(place('o-late'), () => page.keyboard.press('Alt+Shift+ArrowUp'), 'o3 5 7')
  await s.edits(place('Low title'), async () => {
    await s.item('Low title').click()
    await page.keyboard.press('Alt+Shift+ArrowDown')
  }, 't1 0 3')
  await s.item('o-low').click()
  await s.edits(shots, () => page.keyboard.press('Alt+Shift+ArrowDown'), ['o-low 0 2', 'm1 2 5', 'm2 5 8', 'm3 8 12'])
  await s.edits(place('o-low'), () => page.keyboard.press('Alt+Shift+ArrowUp'), 'o1 0 2')
  await page.getByTitle('Main track magnet').click()
  await page.keyboard.press('Alt+Shift+ArrowDown')
  await expect(s.notice).toContainText('There is no room on the main track.')
  // Without Shift these keys still go to markers.
  await s.seek(0)
  await page.keyboard.press('Alt+ArrowDown')
  await s.expectTime(2)
})

test('[DRG-10] moving a shot earlier or later without the magnet swaps two shots in place', async ({ studio: s, page }, info) => {
  await start(s, info, project({ magnet: false, segments: [shot('m1', 'quad', 1, 2), shot('m2', 'brown', 4, 7), shot('m3', 'quad', 8, 9)] }))
  await s.item('m1').click()
  await s.edits(shots, () => page.getByTitle('Move shot later').click(), ['m2 1 4', 'm1 6 7', 'm3 8 9'])
  await s.edits(shots, () => page.getByTitle('Move shot earlier').click(), ['m1 1 2', 'm2 4 7', 'm3 8 9'])
})

test('[DRG-11] the timeline scrolls while a drag is near its edge', async ({ studio: s, page }, info) => {
  await start(s, info, layers({ texts: [cue('Long title', 'title', 0, 1, { track: 't1' })] }))
  await page.getByLabel('Timeline zoom').fill('8')
  const box = (await page.locator('.scroll').boundingBox())!, from = await middle(s.item('Long title'))
  await page.mouse.move(from.x, from.y)
  await page.mouse.down()
  await page.mouse.move(box.x + box.width - 15, from.y, { steps: 5 })
  await expect.poll(() => page.locator('.scroll').evaluate((el) => el.scrollLeft)).toBeGreaterThan(box.width)
  await page.mouse.up()
  await expect.poll(async () => every(await s.draft()).find(({ id }) => id === 'Long title')!.start).toBeGreaterThan(1.8)
})

test('[DRG-14] waiting at the right edge with everything in view does not scroll or move the item on', async ({ studio: s, page }, info) => {
  await start(s, info)
  await grab(s, 'o-late', 3.8)
  const spot = () => s.item('o-late').boundingBox().then((box) => box!.x)
  const before = await spot()
  await page.waitForTimeout(500)
  expect(await spot()).toBe(before)
  expect(await page.locator('.scroll').evaluate((el) => el.scrollLeft)).toBe(0)
  await page.mouse.up()
  await s.expectDraft(place('o-late'), 'o1 8.8 10.8')
})

test('[DRG-15] a drag handles the newest movement of a frame, measures the rows once and again after scrolling, and ends where it is released', async ({ studio: s, page }, info) => {
  await start(s, info)
  await page.setViewportSize({ width: 1440, height: 560 })
  await page.evaluate(() => {
    const own = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetTop')!, seen = { rows: 0, moves: 0 }
    Object.defineProperty(HTMLElement.prototype, 'offsetTop', { ...own, get(this: HTMLElement) {
      if (this.dataset.track) seen.rows++
      return own.get!.call(this)
    } })
    new MutationObserver((list) => { seen.moves += list.length }).observe(document.querySelector('.sequence')!, { subtree: true, attributes: true, attributeFilter: ['style'] })
    Object.assign(window, { seen })
  })
  const second = await perSecond(s)
  await s.item('s3').scrollIntoViewIfNeeded()
  const from = await middle(s.item('s3')), rows = await page.locator('[data-track]').count()
  await page.mouse.move(from.x, from.y)
  await page.evaluate(() => { Object.assign((window as unknown as { seen: object }).seen, { rows: 0 }) })
  await page.mouse.down()
  const seen = await page.evaluate(async ({ x, y, second }) => {
    const { seen } = window as unknown as { seen: { rows: number; moves: number } }
    const frame = () => new Promise((done) => requestAnimationFrame(done))
    const move = (dx: number) => window.dispatchEvent(new PointerEvent('pointermove', { pointerId: 1, clientX: x + dx, clientY: y, bubbles: true }))
    await frame()
    seen.moves = 0
    for (let i = 1; i <= 20; i++) move(i * 5)
    await frame()
    await frame()
    const first = { ...seen, at: document.querySelector<HTMLElement>('[data-dragged]')!.style.transform }
    for (let i = 0; i < 10; i++) {
      move(second * 1.5 + i)
      await frame()
    }
    return { first, rows: seen.rows }
  }, { ...from, second })
  expect(seen.first).toEqual({ rows, moves: 1, at: 'translate(100px, 0px)' })
  expect(seen.rows).toBe(rows)
  // The rows move under the pointer, which is then over another track.
  const scroller = page.locator('.scroll'), before = await scroller.evaluate((el) => el.scrollTop)
  await scroller.evaluate((el) => { el.scrollTop -= 30 })
  expect(before - (await scroller.evaluate((el) => el.scrollTop))).toBe(30)
  await page.evaluate(({ x, y, second }) => {
    window.dispatchEvent(new PointerEvent('pointermove', { pointerId: 1, clientX: x + 5, clientY: y, bubbles: true }))
    window.dispatchEvent(new PointerEvent('pointerup', { pointerId: 1, clientX: x + second * 5, clientY: y, bubbles: true }))
  }, { ...from, second })
  await page.mouse.up()
  await expect.poll(async () => place('s3')(await s.draft())).toBe('a1 6 8')
})

test('[DRG-12] by touch a tap selects, and only a selected item moves and shows its edges', async ({ browser, baseURL }, info) => {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, baseURL, serviceWorkers: 'block' })
  const s = new Studio(await context.newPage()), { page } = s
  await s.open()
  await openProject(s, info, layers())
  await page.getByTitle('Snap to cuts, beats and markers').evaluate((el) => (el as HTMLElement).click())
  await page.locator('.scroll').evaluate((el) => { el.scrollTop = 0 })
  const second = await perSecond(s), session = await context.newCDPSession(page)
  const swipe = async (from: { x: number; y: number }, dx: number) => {
    const at = (x: number) => [{ x, y: from.y }]
    await session.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: at(from.x) })
    for (let i = 1; i <= 6; i++) await session.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: at(from.x + (dx * i) / 6) })
    await session.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
  }
  await swipe(await middle(s.item('Top title')), second)
  await expect(s.item('Top title')).toHaveAttribute('aria-pressed', 'false')
  await s.item('Top title').tap()
  await expect(s.item('Top title')).toHaveAttribute('aria-pressed', 'true')
  const edge = s.item('Top title').locator('xpath=../div[@data-edge="end"]')
  expect((await edge.boundingBox())!.width).toBeGreaterThanOrEqual(24)
  await s.edits(place('Top title'), async () => swipe(await middle(s.item('Top title')), second), 't2 3 6')
  await s.edits(place('Top title'), async () => swipe(await middle(edge), second), 't2 3 7')
  await context.close()
})
