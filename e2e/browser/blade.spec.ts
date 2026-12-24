import type { Page } from '@playwright/test'
import { layers, openProject, project, shot, tone } from '../project'
import { test, expect, type Draft, type Studio } from '../studio'

const every = (d: Draft): Draft[] => [...d.segments, ...d.overlays, ...d.texts, ...d.audio]
const round = (n: number) => Math.round(n * 1000) / 1000
const spans = (key: string, match = (_: Draft) => true) => (d: Draft) => d[key].filter(match).map((x: Draft) => [round(x.start), round(x.end)])
const on = (track: string) => (x: Draft) => x.track === track
const count = (d: Draft) => every(d).length

async function start(s: Studio, info: Parameters<typeof openProject>[1], data = layers()) {
  await s.open()
  await openProject(s, info, data)
}
/** A point on a row at a time. */
async function at(page: Page, track: string, time: number, duration = 10) {
  await page.locator(`[data-track="${track}"]`).scrollIntoViewIfNeeded()
  const box = (await page.locator(`[data-track="${track}"]`).boundingBox())!
  return [box.x + (box.width * time) / duration, box.y + box.height / 2] as const
}

test('[BLD-01] B and Ctrl+B cut every selected item under the playhead, or the shot there', async ({ studio: s, page }, info) => {
  await start(s, info)
  await s.seek(1.5)
  await s.edits(spans('segments'), () => page.keyboard.press('b'), [[0, 1.5], [1.5, 3], [3, 6], [6, 10]])
  await page.getByTitle('Undo (Ctrl+Z)').click()
  await s.item('Low title').click({ modifiers: ['Control'] })
  await s.item('s1').click({ modifiers: ['Control'] })
  await s.item('o-late').click({ modifiers: ['Control'] })
  await s.edits((d) => [count(d), spans('texts', on('t1'))(d), spans('audio', on('a1'))(d), spans('overlays', on('o1'))(d)], () => page.keyboard.press('Control+b'),
    [16, [[0, 1.5], [1.5, 3]], [[0.5, 1.5], [1.5, 2.5], [4, 6]], [[0.5, 2.5], [5, 7]]])
  // The new halves are selected, with the item that was not cut.
  await expect(page.locator('.selection')).toContainText('3 items selected')
  await page.keyboard.press('b')
  await expect(s.notice).toContainText('Nothing to split at the playhead.')
})

test('[BLD-02] Ctrl+Shift+B cuts all tracks that are not locked in one step', async ({ studio: s, page }, info) => {
  await start(s, info)
  await s.track('Overlay 2').getByTitle('Lock track').click()
  await s.seek(1.5)
  await s.edits((d) => [count(d), spans('overlays', on('o2'))(d)], () => page.keyboard.press('Control+Shift+B'), [21, [[1, 4]]])
  await s.edits(count, async () => {
    await s.seek(2.2)
    await page.getByTitle('More').click()
    await page.getByRole('menuitem', { name: /^Split all tracks/ }).click()
  }, 28)
  await page.keyboard.press('Control+Shift+B')
  await expect(s.notice).toContainText('Nothing to split at the playhead.')
  await page.getByTitle('More').click()
  await expect(page.getByRole('menuitem', { name: /^Split all tracks/ })).toBeDisabled()
})

test('[BLD-03] a cut makes no dip in the sound and keeps its place', async ({ studio: s, page }, info) => {
  const mix = { volume: 0.8, fadeIn: 0.2, fadeOut: 0.3 }
  await start(s, info, project({
    tracks: [{ id: 'a1', kind: 'audio' }], segments: [shot('m1', 'clip', 0, 3, { mix })], audio: [tone('s1', 0, 1.5, { track: 'a1', speed: 1.25, offset: 0.1, mix, group: 'g' })],
  }))
  await s.seek(1)
  await s.edits((d) => [...d.segments, ...d.audio].map((x: Draft) => [round(x.start), round(x.offset), x.mix, x.group ?? '']), () => page.keyboard.press('Control+Shift+B'), [
    [0, 0, { ...mix, fadeOut: 0 }, ''], [1, 1, { ...mix, fadeIn: 0 }, ''],
    [0, 0.1, { ...mix, fadeOut: 0 }, 'g'], [1, 1.35, { ...mix, fadeIn: 0 }, 'g'],
  ])
})

test('[BLD-04] the blade follows the pointer, cuts one item with a click and all tracks with Shift', async ({ studio: s, page }, info) => {
  await start(s, info)
  const select = page.getByTitle('Select (A)'), blade = page.getByTitle('Blade (C)'), line = page.locator('.bladeline')
  await expect(select).toHaveAttribute('aria-pressed', 'true')
  await page.keyboard.press('c')
  await expect(blade).toHaveAttribute('aria-pressed', 'true')
  await expect(select).toHaveAttribute('aria-pressed', 'false')
  await page.mouse.move(...(await at(page, 'main', 4.51)))
  await expect(line).toBeVisible()
  const [x] = await at(page, 'main', 4.5)
  expect((await line.boundingBox())!.x).toBeCloseTo(x, 0)
  await page.mouse.move(...(await at(page, 'o1', 8)))
  await expect(line).toBeHidden()
  await s.edits(spans('segments'), async () => page.mouse.click(...(await at(page, 'main', 4.51))), [[0, 3], [3, 4.5], [4.5, 6], [6, 10]])
  await s.expectTime(0)
  // It snaps to the new cut.
  await s.edits(spans('texts', on('c1')), async () => page.mouse.click(...(await at(page, 'c1', 4.46))), [[0, 2], [3, 4.5], [4.5, 5]])
  await s.edits(count, async () => {
    await page.keyboard.down('Shift')
    await page.mouse.click(...(await at(page, 'main', 1.5)))
    await page.keyboard.up('Shift')
  }, 24)
  // No drag, trim or box with the blade.
  const before = await s.draft()
  await page.mouse.move(...(await at(page, 'o1', 6)))
  await page.mouse.down()
  await page.mouse.move(...(await at(page, 'o1', 8)), { steps: 4 })
  await page.mouse.up()
  await page.mouse.move(...(await at(page, 'o1', 9)))
  await page.mouse.down()
  await page.mouse.move(...(await at(page, 'o2', 7)), { steps: 4 })
  await expect(page.locator('.selectbox')).toHaveCount(0)
  await page.mouse.up()
  await expect(page.locator('.edge:visible, .handle:visible')).toHaveCount(0)
  await s.saved()
  expect((await s.draft()).overlays).toEqual(before.overlays)
  await page.keyboard.press('Escape')
  await expect(select).toHaveAttribute('aria-pressed', 'true')
  await blade.click()
  await page.keyboard.press('a')
  await expect(select).toHaveAttribute('aria-pressed', 'true')
  await blade.click()
  await select.click()
  await expect(line).toHaveCount(0)
  await s.track('Overlay 1').getByTitle('Lock track').click()
  await blade.click()
  await page.mouse.click(...(await at(page, 'o1', 6)))
  await expect(s.notice).toContainText('Unlock the track first.')
})

test('[BLD-05] trim and ripple trim work for every kind of item, by key and by button', async ({ studio: s, page }, info) => {
  await start(s, info)
  const panel = page.locator('.right')
  for (const [id, key, track, time, trimmed, rippled] of [
    ['First caption', 'texts', 'c1', 0.5, [[0.5, 2], [3, 5]], [[0, 1.5], [2.5, 4.5]]],
    ['s1', 'audio', 'a1', 1, [[1, 2.5], [4, 6]], [[0.5, 2], [3.5, 5.5]]],
    ['o-low', 'overlays', 'o1', 1, [[1, 2.5], [5, 7]], [[0.5, 2], [4.5, 6.5]]],
  ] as const) {
    await s.item(id).click()
    await s.seek(time)
    await s.edits(spans(key, on(track)), () => page.keyboard.press('['), trimmed)
    await page.getByTitle('Undo (Ctrl+Z)').click()
    await s.seek(time)
    await s.edits(spans(key, on(track)), () => page.keyboard.press('q'), rippled)
    await page.getByTitle('Undo (Ctrl+Z)').click()
    await s.seek(time)
    await s.edits(spans(key, on(track)), () => s.button('Ripple trim start', panel).click(), rippled)
    await page.getByTitle('Undo (Ctrl+Z)').click()
    await s.seek(time)
    await s.edits(spans(key, on(track)), () => s.button('Trim start', panel).click(), trimmed)
    await page.getByTitle('Undo (Ctrl+Z)').click()
  }
  await s.item('First caption').click()
  await s.seek(1.5)
  await s.edits(spans('texts', on('c1')), () => page.keyboard.press(']'), [[0, 1.5], [3, 5]])
  await page.getByTitle('Undo (Ctrl+Z)').click()
  await s.seek(1.5)
  await s.edits(spans('texts', on('c1')), () => page.keyboard.press('w'), [[0, 1.5], [2.5, 4.5]])
  await page.getByTitle('Undo (Ctrl+Z)').click()
  await s.seek(1.5)
  await s.edits(spans('texts', on('c1')), () => s.button('Ripple trim end', panel).click(), [[0, 1.5], [2.5, 4.5]])
})

test('[BLD-06] on the main track the gap closes with the magnet or with a ripple trim', async ({ studio: s, page }, info) => {
  await start(s, info)
  await page.getByTitle('Main track magnet').click()
  await s.item('m2').click()
  await s.seek(4)
  await s.edits(spans('segments'), () => page.keyboard.press('['), [[0, 3], [4, 6], [6, 10]])
  await page.getByTitle('Undo (Ctrl+Z)').click()
  await s.seek(4)
  await s.edits(spans('segments'), () => page.keyboard.press('q'), [[0, 3], [3, 5], [5, 9]])
  await s.expectTime(3)
  await page.getByTitle('Undo (Ctrl+Z)').click()
  await s.item('m3').click()
  await page.keyboard.press('l')
  await s.seek(4)
  await page.keyboard.press('w')
  await expect(s.notice).toContainText('Unlock this item first.')
  await s.expectDraft(spans('segments'), [[0, 3], [3, 6], [6, 10]])
  await page.getByTitle('Main track magnet').click()
  await page.keyboard.press('w')
  await expect(s.notice).toContainText('Unlock later shots before shifting their timing.')
})
