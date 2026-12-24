import { test, expect, type Draft, type Studio } from '../studio'
import { openProject, project, shot } from '../project'

const cutsAt = [45, 105, 145, 195, 240, 300]
const frames = (list: Draft[]) => list.map((one) => Math.round(one.start * 30 * 1000) / 1000)
const dialog = (s: Studio) => s.dialog('Split at scene changes')
const found = (s: Studio) => dialog(s).getByRole('status')
async function open(s: Studio) {
  await s.page.locator('.right').getByTitle('Split at scene changes').click()
  await expect(dialog(s)).toBeVisible()
}
async function find(s: Studio) {
  await s.button('Find scene changes', dialog(s)).click()
  await expect(found(s)).toBeVisible({ timeout: 20_000 })
}

test('[SCN-01][SCN-02][SCN-03] Medium finds the six hard cuts at the exact frame, and a new sensitivity counts without reading again', async ({ studio: s, page }) => {
  await s.start('scenes.mp4')
  let workers = 0
  page.on('worker', () => workers++)
  const split: Record<string, number[]> = {}
  for (const one of ['medium', 'low', 'high']) {
    await open(s)
    await expect(dialog(s).getByLabel('Sensitivity')).toHaveValue('medium')
    await find(s)
    const before = workers
    await dialog(s).getByLabel('Sensitivity').selectOption(one)
    const text = await found(s).innerText()
    expect(workers).toBe(before)
    await s.button('Split', dialog(s)).click()
    await expect(dialog(s)).toBeHidden()
    await s.expectDraft((d) => d.segments.length > 1, true)
    const d = await s.draft()
    split[one] = frames(d.segments).slice(1)
    expect(text).toBe(split[one].length + ' scene changes found.')
    // Every part begins with exactly the first frame of its scene.
    expect(d.segments.slice(1).map((shot: Draft) => Math.round(shot.offset * 30 * 1000) / 1000)).toEqual(split[one])
    await expect(s.shots.first()).toHaveClass(/selected/)
    await page.keyboard.press('Control+z')
    await s.expectDraft((d) => d.segments.length, 1)
    await page.keyboard.press('Control+y')
    await s.expectDraft((d) => frames(d.segments).slice(1), split[one])
    await page.keyboard.press('Control+z')
    await s.expectDraft((d) => d.segments.length, 1)
  }
  console.log('besides the six cuts', JSON.stringify(Object.fromEntries(Object.entries(split).map(([one, list]) => [one, { found: list, missed: cutsAt.filter((at) => !list.includes(at)) }]))))
  expect(split.medium).toEqual(expect.arrayContaining(cutsAt))
})

test('[SCN-04] with speed, an offset, a loop, a crop and keyframes every part begins with its scene, on any track', async ({ studio: s, page }, info) => {
  await s.open()
  const more = { offset: 2, speed: 2, visual: { cropLeft: 0.1, fit: 'fit' }, visualKeyframes: [{ time: 0, x: -0.2 }, { time: 7.5, x: 0.2 }] }
  for (const place of ['main', 'main without magnet', 'overlay']) await test.step(place, async () => {
    const over = place === 'overlay', start = place === 'main' ? 0 : 1
    const one = shot('m', 'clip', start, start + 7.5, { ...more, ...(over && { track: 'o1' }) })
    await openProject(s, info, project({
      magnet: place === 'main', ...(over ? { tracks: [{ id: 'o1', kind: 'overlay' }], overlays: [one] } : { segments: [one] }),
    }, 'scenes.mp4'), place + '.mattcut')
    await s.item('m').click({ position: { x: 20, y: 9 } })
    await open(s)
    await find(s)
    await expect(found(s)).toHaveText('7 scene changes found.')
    const list = (d: Draft) => (over ? d.overlays : d.segments)
    const [, ...passes] = [0, 3.5, 145 / 30, 6.5, 8, 9, 10, 14, 16].map((at, i) => ({ start: i ? start + (at - 2) / 2 : start, offset: i ? at % 12.5 : 2 }))
    await s.edits((d) => list(d).map((o: Draft) => o.start.toFixed(4) + ' ' + o.offset.toFixed(4)), async () => {
      if (await dialog(s).isHidden()) { await open(s); await find(s) }
      await s.button('Split', dialog(s)).click()
    }, [{ start, offset: 2 }, ...passes].map((o) => o.start.toFixed(4) + ' ' + o.offset.toFixed(4)))
    const d = await s.draft()
    expect(list(d).every((o: Draft) => o.speed === 2 && o.visual.cropLeft === 0.1 && o.visualKeyframes.length >= 2)).toBe(true)
    expect(list(d)[0].id).toBe('m')
  })
})

test('[SCN-02] cancelling or closing stops the search at once and changes nothing', async ({ studio: s, page }) => {
  await s.start('long.mp4')
  const before = await s.draft()
  for (const stop of ['Cancel', 'Close', 'Escape']) {
    await open(s)
    const [worker] = await Promise.all([page.waitForEvent('worker'), s.button('Find scene changes', dialog(s)).click()])
    await expect(dialog(s).getByRole('progressbar')).toBeVisible()
    const closed = worker.waitForEvent('close')
    if (stop === 'Escape') await page.keyboard.press('Escape')
    else await s.button(stop, dialog(s)).click()
    await closed
    if (stop === 'Cancel') {
      await expect(s.button('Find scene changes', dialog(s))).toBeVisible()
      await page.keyboard.press('Escape')
    }
    await expect(dialog(s)).toBeHidden()
  }
  await s.saved()
  expect((await s.draft()).segments).toEqual(before.segments)
})

test('[SCN-01][SCN-03] nothing to find, a video that cannot be read, and shots that cannot be split', async ({ studio: s, page }) => {
  await s.start('clip.mp4')
  await open(s)
  await find(s)
  await expect(found(s)).toHaveText('No scene changes found.')
  await expect(s.button('Split', dialog(s))).toHaveCount(0)
  await s.button('Cancel', dialog(s)).click()
  await page.route(/scene-worker.*\.js/, async (route) => {
    const answer = await route.fetch()
    await route.fulfill({ response: answer, body: 'globalThis.VideoDecoder = undefined;' + (await answer.text()) })
  })
  await open(s)
  await s.button('Find scene changes', dialog(s)).click()
  await expect(dialog(s).getByRole('alert')).toHaveText('MattCut cannot read the frames of this video.')
  await page.keyboard.press('Escape')
  const button = page.locator('.right').getByTitle('Split at scene changes')
  await page.locator('.shotTitle').getByTitle('Lock shot').click()
  await expect(button).toBeDisabled()
  await page.getByTitle('More').click()
  await expect(page.getByRole('menuitem', { name: 'Split at scene changes' })).toBeDisabled()
  await page.keyboard.press('Escape')
  await page.locator('.shotTitle').getByTitle('Unlock shot').click()
  await expect(button).toBeEnabled()
})
