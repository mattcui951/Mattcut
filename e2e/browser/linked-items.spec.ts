import type { Page } from '@playwright/test'
import { cue, openProject, project, shot, small, tone } from '../project'
import { test, expect, type Draft, type Studio } from '../studio'

const round = (n: number) => Math.round(n * 1000) / 1000
/** Every item that is not in the main track, as "id start-end". */
const items = (d: Draft) => [...d.overlays, ...d.texts, ...d.audio].map((x: Draft) => `${x.id} ${round(x.start)}-${round(x.end)}`).sort()
const shots = (d: Draft) => d.segments.map((x: Draft) => `${x.id} ${round(x.start)}-${round(x.end)}`)
const follow = { text: true, audio: true, overlay: true }
const tracks = [{ id: 'o1', kind: 'overlay' }, { id: 't1', kind: 'title' }, { id: 'a1', kind: 'audio' }]
/** One item of each kind over the second shot, and a title over the first and the last one. */
const linked = (more: Draft = {}) => project({
  tracks, follow, segments: [shot('m1', 'clip', 0, 3), shot('m2', 'quad', 3, 7), shot('m3', 'brown', 7, 10)],
  overlays: [shot('o', 'brown', 4, 6, { track: 'o1', ...small(0.3, 0.3) })],
  texts: [cue('first', 'title', 1, 2, { track: 't1' }), cue('second', 'title', 3.5, 5, { track: 't1' }), cue('third', 'title', 8, 9, { track: 't1' })],
  audio: [tone('s', 5, 6.5, { track: 'a1' })], ...more,
})
async function start(s: Studio, info: Parameters<typeof openProject>[1], data = linked()) {
  await s.open()
  await openProject(s, info, data)
}
const menu = (page: Page) => page.getByRole('dialog', { name: 'Move with the main track' })

test('[LNK-01] the menu chooses which items move with the main track', async ({ studio: s, page }, info) => {
  await start(s, info)
  const button = page.getByTitle('Linked items')
  await expect(button).toHaveClass(/lit/)
  await button.click()
  await expect(menu(page)).toBeVisible()
  for (const [label, key] of [['Titles and captions', 'text'], ['Sound', 'audio'], ['Overlays', 'overlay']]) {
    await expect(menu(page).getByLabel(label)).toBeChecked()
    await menu(page).getByLabel(label).click()
    await s.expectDraft((d) => d.follow[key], false)
  }
  await expect(button).not.toHaveClass(/lit/)
  await menu(page).getByLabel('Sound').focus()
  await page.keyboard.press('Space')
  await s.expectDraft((d) => d.follow, { text: false, audio: true, overlay: false })
  await expect(button).toHaveClass(/lit/)
  await page.keyboard.press('Escape')
  await expect(menu(page)).toBeHidden()
  await s.item('m1').click()
  await s.edits(items, () => page.getByTitle('Move shot later').click(), ['first 1-2', 'o 4-6', 's 2-3.5', 'second 3.5-5', 'third 8-9'])
})

test('[LNK-02] linked items follow reorder, drag, length, speed, trims and deleted shots, in one undo step', async ({ studio: s, page }, info) => {
  await start(s, info)
  const both = (d: Draft) => [shots(d), items(d)]
  await s.item('m1').click()
  await s.edits(items, () => page.getByTitle('Move shot later').click(), ['first 5-6', 'o 1-3', 's 2-3.5', 'second 0.5-2', 'third 8-9'])
  await page.getByTitle('Undo (Ctrl+Z)').click()
  const second = (await page.locator('[data-track=main]').boundingBox())!.width / 10
  await s.edits(items, () => s.drag(s.item('m3'), -7.5 * second), ['first 4-5', 'o 7-9', 's 8-9.5', 'second 6.5-8', 'third 1-2'])
  await page.getByTitle('Undo (Ctrl+Z)').click()
  await s.item('m1').click()
  await page.getByLabel('Length (s)').fill('2')
  await s.edits(items, () => page.getByLabel('Length (s)').press('Enter'), ['first 1-2', 'o 3-5', 's 4-5.5', 'second 2.5-4', 'third 7-8'])
  await page.getByTitle('Undo (Ctrl+Z)').click()
  await s.item('m1').click()
  await s.edits(both, () => page.locator('.timeFields select').selectOption('2'), [
    ['m1 0-1.5', 'm2 1.5-5.5', 'm3 5.5-8.5'], ['first 0.5-1.5', 'o 2.5-4.5', 's 3.5-5', 'second 2-3.5', 'third 6.5-7.5'],
  ])
  await page.getByTitle('Undo (Ctrl+Z)').click()
  await s.item('m2').click()
  await s.seek(5.5)
  // The second title lies in the removed part. The overlay and the sound reach out of it.
  await s.edits(both, () => page.keyboard.press('['), [['m1 0-3', 'm2 3-4.5', 'm3 4.5-7.5'], ['first 1-2', 'o 3-3.5', 's 3-4', 'third 5.5-6.5']])
  await page.getByTitle('Undo (Ctrl+Z)').click()
  await s.seek(4.5)
  await page.keyboard.press('w')
  await expect(s.notice).toContainText('Removed 1 linked item.')
  await s.expectDraft(items, ['first 1-2', 'o 4-6', 'second 3.5-5', 'third 5.5-6.5'])
  await page.getByTitle('Undo (Ctrl+Z)').click()
  await s.item('m2').click()
  await page.keyboard.press('Delete')
  await expect(s.notice).toContainText('Removed 3 linked items.')
  await s.expectDraft(both, [['m1 0-3', 'm3 3-6'], ['first 1-2', 'third 4-5']])
  await page.getByTitle('Undo (Ctrl+Z)').click()
  await s.expectDraft(items, ['first 1-2', 'o 4-6', 's 5-6.5', 'second 3.5-5', 'third 8-9'])
})

test('[LNK-03] closing gaps, pasting and an edge take linked items along', async ({ studio: s, page }, info) => {
  await start(s, info, linked({ magnet: false, segments: [shot('m1', 'clip', 0, 2.5), shot('m2', 'quad', 3, 7), shot('m3', 'brown', 7.5, 10)] }))
  await s.edits(items, () => page.getByTitle('Main track magnet').click(), ['first 1-2', 'o 3.5-5.5', 's 4.5-6', 'second 3-4.5', 'third 7-8'])
  await s.item('m1').click()
  await page.keyboard.press('Control+c')
  await s.edits(items, () => page.keyboard.press('Control+v'), ['first 1-2', 'o 6-8', 's 7-8.5', 'second 5.5-7', 'third 9.5-10.5'])
  await page.getByTitle('Undo (Ctrl+Z)').click()
  await page.getByTitle('Snap to cuts, beats and markers').click()
  const second = (await page.locator('[data-track=main]').boundingBox())!.width / 9
  await s.item('m1').hover()
  await s.drag(s.item('m1').locator('xpath=../div[@data-edge="start"]'), 1.5 * second)
  // The title over the first shot is cut at its new start, and the others move by as much.
  await expect.poll(async () => { const d = await s.draft(); return d.texts.map((x: Draft) => Math.round((x.end - x.start) * 10) / 10) }).toEqual([0.5, 1.5, 1])
  await expect.poll(async () => Math.round((await s.draft()).overlays[0].start * 10) / 10).toBe(2)
})

test('[LNK-04] cuts, splits, locked items and selected items are left alone', async ({ studio: s, page }, info) => {
  await start(s, info)
  const before = ['first 1-2', 'o 4-6', 's 5-6.5', 'second 3.5-5', 'third 8-9']
  await s.drag(page.locator('.handle').first(), 100)
  await expect.poll(async () => shots(await s.draft())[0]).not.toBe('m1 0-3')
  await s.expectDraft(items, before)
  await page.getByTitle('Undo (Ctrl+Z)').click()
  await s.seek(4)
  await page.keyboard.press('b')
  await s.expectDraft((d) => d.segments.length, 4)
  await s.expectDraft(items, before)
  await page.getByTitle('Undo (Ctrl+Z)').click()
  await s.track('Title').getByTitle('Lock track').click()
  await s.item('s').click()
  await page.keyboard.press('l')
  await s.item('m1').click()
  await s.edits(items, () => page.getByTitle('Move shot later').click(), ['first 1-2', 'o 1-3', 's 5-6.5', 'second 3.5-5', 'third 8-9'])
  await page.getByTitle('Undo (Ctrl+Z)').click()
  // The overlay is dragged with its shot and moves once.
  await s.item('m2').click()
  await s.item('o').click({ modifiers: ['Control'] })
  const second = (await page.locator('[data-track=main]').boundingBox())!.width / 10
  await s.edits(items, () => s.drag(s.item('m2'), -4 * second, 0, { x: 10, y: 20 }), ['first 1-2', 'o 1-3', 's 5-6.5', 'second 3.5-5', 'third 8-9'])
})
