import type { Page } from '@playwright/test'
import { layers, openProject, shot } from '../project'
import { test, expect, type Draft, type Studio } from '../studio'

const every = (d: Draft): Draft[] => [...d.segments, ...d.overlays, ...d.texts, ...d.audio]
const round = (n: number) => Math.round(n * 1000) / 1000
const span = (x: Draft) => `${round(x.start)}-${round(x.end)}`
const picked = (page: Page) => page.locator('[data-item].selected').count()
const dialog = (page: Page) => page.getByRole('dialog', { name: 'Paste attributes' })
async function start(s: Studio, info: Parameters<typeof openProject>[1], more: Draft = {}) {
  await s.open()
  await openProject(s, info, layers(more))
}
const pick = async (s: Studio, first: string, ...more: string[]) => {
  await s.item(first).click()
  for (const id of more) await s.item(id).click({ modifiers: ['Control'] })
}

test('[CPY-01] cut, copy, paste and duplicate work for every kind, alone and together', async ({ studio: s, page }, info) => {
  await start(s, info)
  await pick(s, 'Top title', 's2', 'o-late')
  await page.keyboard.press('Control+c')
  await expect(s.notice).toContainText('3 items copied')
  await s.seek(6)
  const state = (d: Draft) => [every(d).length, span(d.texts.at(-1)), span(d.audio.at(-1)), span(d.overlays.at(-1))]
  await s.edits(state, () => page.keyboard.press('Control+v'), [17, '6-9', '8-10', '9-11'])
  await page.keyboard.press('Control+z')
  await page.keyboard.press('Control+v')
  expect(await picked(page)).toBe(3)
  await page.keyboard.press('Control+z')
  for (const [id, key] of [['Low title', 'texts'], ['First caption', 'texts'], ['s1', 'audio'], ['o-low', 'overlays']] as const) {
    await s.item(id).click()
    await s.seek(7)
    await s.edits((d) => [every(d).length, round(d[key].at(-1).start)], () => page.keyboard.press('Control+d'), [15, 7])
    await page.keyboard.press('Control+z')
    await s.item(id).click()
    await s.edits((d) => every(d).length, () => page.keyboard.press('Control+x'), 13)
    await s.seek(7)
    await s.edits((d) => [every(d).length, round(d[key].at(-1).start)], () => page.keyboard.press('Control+v'), [14, 7])
  }
})

test('[CPY-02] shots go after the selected one with the magnet, and to the playhead without', async ({ studio: s, page }, info) => {
  await start(s, info, { follow: { text: false, audio: false, overlay: false } })
  const shots = (d: Draft) => d.segments.map((x: Draft) => `${x.clipId} ${span(x)}`)
  await pick(s, 'm1', 's1')
  await page.keyboard.press('Control+c')
  await s.item('m2').click()
  await s.edits((d) => [shots(d), span(d.audio.at(-1))], () => page.keyboard.press('Control+v'),
    [['clip 0-3', 'quad 3-6', 'clip 6-9', 'brown 9-13'], '6.5-8.5'])
  await s.expectTime(6)
  await page.keyboard.press('Control+z')
  await page.getByTitle('Main track magnet').click()
  await s.seek(8)
  await s.edits((d) => [shots(d).length, d.overlays.length, span(d.overlays.at(-1))], () => page.keyboard.press('Control+v'), [3, 4, '8-11'])
  await page.keyboard.press('Control+z')
  await page.keyboard.press('End')
  await s.edits(shots, () => page.keyboard.press('Control+v'), ['clip 0-3', 'quad 3-6', 'brown 6-10', 'clip 10-13'])
})

test('[CPY-03] the clipboard survives a change of timeline', async ({ studio: s, page }, info) => {
  await start(s, info)
  await pick(s, 'Low title', 'Top title')
  await page.keyboard.press('Control+c')
  await page.locator('.sequence-trigger').click()
  await s.click('New timeline')
  await s.click('Create timeline')
  await s.expectDraft((d) => d.texts?.length ?? 0, 0)
  await page.keyboard.press('Control+v')
  await s.expectDraft((d) => [d.tracks.map(({ kind }: Draft) => kind), d.texts.map((x: Draft) => `${x.text} ${span(x)}`)], [
    ['main', 'title', 'title'], ['Low title 0-3', 'Top title 2-5'],
  ])
})

test('[ATT-01] chosen attributes go to all selected items in one step', async ({ studio: s, page }, info) => {
  await start(s, info, {
    segments: [shot('m1', 'clip', 0, 3, { visual: { rotation: 10, opacity: 0.7, hue: 30 }, mix: { volume: 0.4 }, speed: 2 }), shot('m2', 'quad', 3, 6), shot('m3', 'clip', 6, 10)],
    follow: { text: false, audio: false, overlay: false },
  })
  await s.item('m1').click()
  await page.keyboard.press('Control+Alt+c')
  await expect(s.notice).toContainText('Attributes copied')
  await pick(s, 'm3', 'o-low')
  await page.keyboard.press('Control+Alt+v')
  const groups = dialog(page).getByRole('checkbox')
  await expect(groups).toHaveCount(5)
  for (const [name, on] of [['Position and size', true], ['Opacity and blend', true], ['Colour and filter', true], ['Sound', true], ['Speed', false]] as const)
    await expect(dialog(page).getByLabel(name)).toBeChecked({ checked: on })
  await dialog(page).getByLabel('Opacity and blend').uncheck()
  await dialog(page).getByLabel('Speed').check()
  const read = (d: Draft) => [d.segments[2].visual, d.segments[2].mix, d.segments[2].speed, span(d.segments[2]), d.overlays[0].visual, d.overlays[0].speed ?? null]
  await s.edits(read, () => s.button('Apply', dialog(page)).click(), [{ rotation: 10, hue: 30 }, { volume: 0.4 }, 2, '6-8', { rotation: 10, hue: 30 }, null])
  await expect(dialog(page)).toHaveCount(0)
})

test('[ATT-02] the dialog works with the keyboard, and only offers what fits', async ({ studio: s, page }, info) => {
  await start(s, info, { texts: [{ id: 'a', kind: 'title', text: 'a', start: 0, end: 2, track: 't1', color: '#ff0000', size: 12 }, { id: 'b', kind: 'title', text: 'b', start: 3, end: 5, track: 't1', font: 'Mono' }] })
  const bar = page.locator('.selection'), entry = (name: string) => page.getByRole('menuitem', { name: new RegExp('^' + name) })
  await page.getByTitle('More').click()
  await expect(entry('Paste attributes')).toBeDisabled()
  await expect(entry('Paste').first()).toBeDisabled()
  await page.keyboard.press('Escape')
  await s.item('a').click()
  await page.getByTitle('More').click()
  await entry('Copy attributes').click()
  await s.item('s1').click()
  await page.getByTitle('More').click()
  await expect(entry('Paste attributes')).toBeDisabled()
  await page.keyboard.press('Escape')
  await pick(s, 's1', 'b')
  await s.button('Paste attributes', bar).click()
  await expect(dialog(page).getByRole('checkbox')).toHaveCount(1)
  await dialog(page).getByLabel('Text style').focus()
  await page.keyboard.press('Space')
  await expect(s.button('Apply', dialog(page))).toBeDisabled()
  await page.keyboard.press('Space')
  await s.edits((d) => [d.texts[1].color, d.texts[1].size, d.texts[1].font ?? '', d.texts[1].text], () => page.keyboard.press('Enter'), ['#ff0000', 12, '', 'b'])
  await s.button('Paste attributes', bar).click()
  await page.keyboard.press('Escape')
  await expect(dialog(page)).toHaveCount(0)
})
