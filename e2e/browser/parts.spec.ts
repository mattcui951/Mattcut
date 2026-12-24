import { falsify, openSmooth, renderAll, renderedLines, smooth, stored, until, videoFrames } from '../cache'
import { cue, openProject, project, shot } from '../project'
import { test, expect, type RGB, type Studio } from '../studio'

const lime: RGB = [0, 255, 0]
const isLime = ([r, g, b]: RGB) => r < 30 && g > 225 && b < 30
/** Whether the picture is that of a falsified part at some moments of the playback. */
async function limeAt(s: Studio, ...times: number[]) {
  const seen: boolean[] = []
  await s.page.keyboard.press('Home')
  await s.page.keyboard.press('p')
  for (const time of times) {
    await until(s, time)
    seen.push(isLime(await s.pixel(0.5, 0.7)))
  }
  await s.page.keyboard.press('k')
  return seen
}
const two = [shot('a', 'clip', 0, 5), shot('b', 'clip', 5, 8, { offset: 5 })]

test('[PRT-01] parts are drawn in forward playback only', async ({ studio: s, page }, info) => {
  await s.open()
  await openProject(s, info, project({ segments: two }, 'numbers long.mp4'))
  await renderAll(s, 2)
  await falsify(s, 'wrong.mp4')
  await expect(renderedLines(s)).toHaveCount(2)
  await s.expectPixel(0.06, 0.7, [200, 60, 40])
  expect(await limeAt(s, 1, 4, 6)).toEqual([true, true, true])
  // Stopped in the middle of a part.
  await s.expectPixel(0.06, 0.7, [200, 60, 40])
  await page.keyboard.press('j')
  await page.waitForTimeout(700)
  expect(isLime(await s.pixel(0.5, 0.7))).toBe(false)
  await page.keyboard.press('k')
  await page.keyboard.press('Home')
  await page.keyboard.press('s')
  const box = (await page.locator('.ruler').boundingBox())!
  for (let i = 1; i < 8; i++) {
    await page.mouse.move(box.x + (box.width * i) / 9, box.y + 60)
    await page.waitForTimeout(60)
    expect(isLime(await s.pixel(0.5, 0.7))).toBe(false)
  }
})

test('[PRT-02] export reads the project and not its rendered parts', async ({ studio: s, page }, info) => {
  test.setTimeout(120_000)
  await s.open()
  await openProject(s, info, project({ tracks: [{ id: 't1', kind: 'title' }], segments: [shot('a', 'clip', 0, 4)], texts: [cue('Hello', 'title', 1, 3, { track: 't1' })] }, 'numbers.mp4'))
  const before = videoFrames((await s.exportVideo()).path)
  await page.keyboard.press('Escape')
  await renderAll(s, 1)
  await falsify(s, 'wrong.mp4')
  await expect(renderedLines(s)).toHaveCount(1)
  expect(videoFrames((await s.exportVideo()).path)).toBe(before)
  await page.keyboard.press('Escape')
  expect(await limeAt(s, 1)).toEqual([true])
  await page.keyboard.press('Shift+F')
  await s.expectDraft((d) => d.clips.filter(({ kind }: { kind: string }) => kind === 'image').length, 3)
  const still = await page.locator('.asset img').last().evaluate((image: HTMLImageElement) => {
    const one = new OffscreenCanvas(16, 9).getContext('2d')!
    one.drawImage(image, 0, 0, 16, 9)
    return Array.from(one.getImageData(1, 6, 1, 1).data) as unknown as RGB
  })
  expect(isLime(still)).toBe(false)
})

test('[PRT-10] closing the page while a part is rendered leaves nothing behind after the next start', async ({ studio: s, page, context }, info) => {
  await s.open()
  await openProject(s, info, project({ segments: two }, 'numbers long.mp4'))
  await openSmooth(s)
  await s.button('Render the timeline', smooth(s)).click()
  await expect.poll(async () => Object.keys((await stored(page)).files).length).toBe(1)
  await page.close()
  const next = await context.newPage()
  await next.goto(s.url)
  await expect.poll(async () => await stored(next), { timeout: 15_000 }).toEqual({ files: {}, records: [] })
})

test('[PRT-03] after an edit, undo and redo in the middle of a part the playback shows the current project', async ({ studio: s, page }, info) => {
  test.setTimeout(90_000)
  await s.open()
  await openProject(s, info, project({ segments: two }, 'numbers long.mp4'))
  await renderAll(s, 2)
  await falsify(s, 'wrong.mp4')
  await page.keyboard.press('Home')
  await page.keyboard.press('p')
  await until(s, 6)
  expect(isLime(await s.pixel(0.5, 0.7))).toBe(true)
  // Splitting keeps every picture, but the part has to be made again. The first part stays.
  await page.keyboard.press('b')
  await s.expectDraft((d) => d.segments.length, 3)
  await expect(renderedLines(s)).toHaveCount(1)
  expect(await limeAt(s, 2, 6)).toEqual([true, false])
  await page.keyboard.press('Control+z')
  await expect(renderedLines(s)).toHaveCount(2)
  expect(await limeAt(s, 2, 6)).toEqual([true, true])
  await page.keyboard.press('Control+y')
  await expect(renderedLines(s)).toHaveCount(1)
  expect(await limeAt(s, 6)).toEqual([false])
  // What is not seen keeps the parts.
  await page.keyboard.press('Control+z')
  await page.keyboard.press('Home')
  await page.keyboard.press('Shift+M')
  await s.expectDraft((d) => d.markers, [0])
  await page.waitForTimeout(300)
  await expect(renderedLines(s)).toHaveCount(2)
})

test('[PRT-04] a part with fewer pixels than the preview is not shown', async ({ studio: s, page }, info) => {
  test.setTimeout(90_000)
  await s.open()
  await openProject(s, info, project({ segments: [shot('a', 'clip', 0, 4)], resolution: 1440 }, 'numbers.mp4'))
  await renderAll(s, 1)
  await falsify(s, 'wrong.mp4')
  await expect(renderedLines(s)).toHaveCount(1)
  expect(await limeAt(s, 1)).toEqual([true])
  await page.getByLabel('Preview quality').selectOption('Full')
  await page.getByLabel('Preview quality').blur()
  expect(await limeAt(s, 1)).toEqual([false])
})

test('[PRT-05] the popover renders the selected part widened to whole parts, only what is missing, and cancels all', async ({ studio: s, page }, info) => {
  test.setTimeout(90_000)
  await s.open()
  await openProject(s, info, project({
    segments: [shot('a', 'clip', 0, 6), shot('b', 'clip', 6, 8), shot('c', 'clip', 8, 16)],
  }, 'numbers long.mp4'))
  let made = 0
  page.on('worker', (worker) => { if (worker.url().includes('cache-worker')) made++ })
  await openSmooth(s)
  await expect(smooth(s)).toContainText('0 of 4 parts rendered')
  await expect(s.button('Render the selected part', smooth(s))).toHaveCount(0)
  await expect(s.button('Make preview copies of large videos', smooth(s))).toBeDisabled()
  await page.keyboard.press('Escape')
  await s.item('b').click({ position: { x: 12, y: 9 } })
  // With the keyboard alone.
  const button = s.button('Smooth playback')
  await button.focus()
  await page.keyboard.press('Enter')
  await page.keyboard.press('Tab')
  await expect(s.button('Render the timeline', smooth(s))).toBeFocused()
  await page.keyboard.press('Tab')
  await expect(s.button('Render the selected part', smooth(s))).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(smooth(s)).toContainText('Rendered part · 00:05')
  await expect(smooth(s)).toContainText('1 of 4 parts rendered', { timeout: 30_000 })
  expect(made).toBe(1)
  await s.button('Render the timeline', smooth(s)).click()
  const cancel = s.button('Cancel', smooth(s))
  await expect(smooth(s)).toContainText('2 of 4 parts rendered', { timeout: 30_000 })
  await cancel.click()
  await expect(cancel).toHaveCount(0)
  await expect(smooth(s)).toContainText('2 of 4 parts rendered')
  await page.waitForTimeout(400)
  expect(made).toBe(3)
  expect(Object.keys((await stored(page)).files)).toHaveLength(2)
  await expect(renderedLines(s)).toHaveCount(2)
  await expect(renderedLines(s).first()).toHaveAttribute('title', 'Rendered')
  await expect(renderedLines(s).first()).toHaveAttribute('aria-hidden', 'true')
})

test('[PRT-11] parts with media that cannot be rendered ahead give one message, and the others are rendered', async ({ studio: s, page }, info) => {
  await s.open()
  // The first and the third part show a drawing, which only the page can read.
  await openProject(s, info, project({ segments: [shot('a', 'clip', 0, 5), shot('b', 'quad', 5, 10), shot('c', 'clip', 10, 15), shot('d', 'quad', 15, 20)] }, 'drawing.svg'))
  await page.evaluate(() => {
    const seen = ((window as unknown as { notices: string[] }).notices = [] as string[])
    new MutationObserver((list) => {
      for (const { addedNodes } of list) for (const node of addedNodes) if (node.parentElement?.closest('.notice') || (node as Element).matches?.('.notice')) seen.push(node.textContent!)
    }).observe(document.body, { childList: true, subtree: true })
  })
  await openSmooth(s)
  await s.button('Render the timeline', smooth(s)).click()
  const message = 'This part has media that cannot be rendered ahead. It still plays.'
  await expect(s.notice).toContainText(message)
  await s.notice.getByRole('button').click()
  await openSmooth(s)
  await expect(smooth(s)).toContainText('2 of 4 parts rendered', { timeout: 30_000 })
  await expect(s.button('Cancel', smooth(s))).toHaveCount(0)
  await page.waitForTimeout(300)
  expect(await page.evaluate(() => (window as unknown as { notices: string[] }).notices)).toEqual([message])
  await page.keyboard.press('Escape')
  await expect(renderedLines(s)).toHaveCount(2)
  await page.keyboard.press('Home')
  await page.keyboard.press('p')
  await until(s, 1)
  await s.expectPixel(0.5, 0.5, [0x20, 0xc0, 0x40])
  await until(s, 11)
  await s.expectPixel(0.5, 0.5, [0x20, 0xc0, 0x40])
  await page.keyboard.press('k')
})

test('[PRT-06] an edit leaves the running part alone and takes back the waiting ones that no longer apply', async ({ studio: s, page }, info) => {
  test.setTimeout(90_000)
  await s.open()
  await openProject(s, info, project({ segments: [0, 5, 10].map((at) => shot('s' + at, 'clip', at, at + 5)), magnet: false }, 'numbers long.mp4'))
  let made = 0
  page.on('worker', (worker) => { if (worker.url().includes('cache-worker')) made++ })
  await openSmooth(s)
  await s.button('Render the timeline', smooth(s)).click()
  await expect.poll(() => made).toBe(1)
  await page.keyboard.press('Escape')
  // The first part is running, and the last one waits. Both change.
  for (const id of ['s0', 's10']) await s.item(id).click({ position: { x: 30, y: 9 }, modifiers: id === 's0' ? [] : ['Control'] })
  await page.keyboard.press('v')
  await s.expectDraft((d) => d.segments.map((one: { disabled?: boolean }) => !!one.disabled), [true, false, true])
  await expect(renderedLines(s)).toHaveCount(1, { timeout: 30_000 })
  await openSmooth(s)
  await expect(s.button('Cancel', smooth(s))).toHaveCount(0)
  expect(made).toBe(2)
  // The one that was running is kept, and undo makes it count.
  expect(Object.keys((await stored(page)).files)).toHaveLength(2)
  await page.keyboard.press('Escape')
  await page.keyboard.press('Control+z')
  await expect(renderedLines(s)).toHaveCount(2)
})

test('[PRT-07] rendering waits while the video plays, and says so', async ({ studio: s, page }, info) => {
  test.setTimeout(90_000)
  await s.open()
  await openProject(s, info, project({ segments: two }, 'numbers long.mp4'))
  await openSmooth(s)
  await s.button('Render the timeline', smooth(s)).click()
  await page.keyboard.press('Escape')
  await page.keyboard.press('p')
  await page.waitForTimeout(500)
  await openSmooth(s)
  await expect(smooth(s).getByRole('status')).toHaveText('Waits while the video plays.')
  const bar = smooth(s).getByRole('progressbar')
  const held = await bar.getAttribute('value')
  await page.waitForTimeout(1200)
  expect(await bar.getAttribute('value')).toBe(held)
  await page.keyboard.press('Escape')
  await page.keyboard.press('k')
  await expect(renderedLines(s)).toHaveCount(2, { timeout: 45_000 })
})

test('[PRT-08] compounds, transitions, overlays and texts look the same in a part', async ({ studio: s, page }, info) => {
  test.setTimeout(90_000)
  await s.open()
  await openProject(s, info, project({
    tracks: [{ id: 'o1', kind: 'overlay' }, { id: 't1', kind: 'title' }], transition: 'dissolve',
    segments: [shot('a', 'clip', 0, 2), shot('q', 'quad', 2, 3), shot('in', 'nest', 3, 5)],
    overlays: [shot('o', 'brown', 1, 4, { track: 'o1', visual: { fit: 'fit', scale: 0.2, x: 0.3, y: -0.3 } })],
    texts: [cue('Title', 'title', 0.5, 4.5, { track: 't1' })],
    compounds: [{ id: 'nest', duration: 2, scene: { duration: 2, segments: [shot('n1', 'clip', 0, 1), shot('n2', 'quad', 1, 2)] } }],
  }, 'numbers.mp4'))
  const places = [[0.06, 0.7], [0.3, 0.45], [0.8, 0.2], [0.9, 0.9]] as const, times = [1, 2.05, 3.5, 4.5]
  // Every picture of half a second, because two playbacks are never read at the same moment of a dissolve.
  const looks = async () => {
    const all: RGB[][][] = []
    for (const time of times) {
      await page.keyboard.press('Home')
      await page.keyboard.press('p')
      await until(s, time - 0.15)
      all.push(await s.canvas.evaluate(async (canvas: HTMLCanvasElement, places) => {
        const copy = new OffscreenCanvas(canvas.width, canvas.height).getContext('2d', { willReadFrequently: true })!, seen: RGB[][] = []
        for (const end = performance.now() + 500; performance.now() < end; ) {
          await new Promise(requestAnimationFrame)
          copy.drawImage(canvas, 0, 0)
          seen.push(places.map(([x, y]) => Array.from(copy.getImageData(Math.round(canvas.width * x), Math.round(canvas.height * y), 1, 1).data.slice(0, 3)) as RGB))
        }
        return seen
      }, places))
      await page.keyboard.press('k')
    }
    return all
  }
  const live = await looks()
  await renderAll(s, 1)
  const rendered = await looks()
  const apart = (a: RGB[], b: RGB[]) => Math.max(...a.flatMap((color, n) => color.map((value, c) => Math.abs(value - b[n][c]))))
  // The live preview draws more steps of a dissolve than a part has pictures, so a part is compared with what lies between two of them.
  const between = (a: RGB[], b: RGB[], share: number) => a.map((color, n) => color.map((value, c) => value + (b[n][c] - value) * share) as RGB)
  for (const [i, pictures] of rendered.entries()) {
    const picture = pictures[Math.floor(pictures.length / 3)]
    const nearest = Math.min(...live[i].flatMap((one, k) => [0, 0.25, 0.5, 0.75].map((share) => apart(picture, between(one, live[i][k + 1] ?? one, share)))))
    expect(nearest, `${times[i]}s: ${picture.join(' / ')}`).toBeLessThanOrEqual(14)
  }
})
