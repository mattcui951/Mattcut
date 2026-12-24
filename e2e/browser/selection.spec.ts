import type { Page } from '@playwright/test'
import { layers, openProject, project, shot } from '../project'
import { test, expect, type Draft, type Studio } from '../studio'

const all = ['m1', 'm2', 'm3', 'o-low', 'o-late', 'o-top', 'First caption', 'Second caption', 'Upper caption', 'Low title', 'Top title', 's1', 's2', 's3']
const picked = (page: Page) => page.locator('[data-item].selected').evaluateAll((items) => items.map((item) => (item as HTMLElement).dataset.item!).sort())
const expectPicked = (page: Page, ...ids: string[]) => expect.poll(() => picked(page)).toEqual([...ids].sort())
const menu = (page: Page) => page.getByRole('menu', { name: 'Selected items' })
const entry = (page: Page, name: string | RegExp) => menu(page).getByRole('menuitem', { name })
const command = (page: Page, name: string) => entry(page, new RegExp(`^${name}( |Ctrl|Delete$|[A-Z]$|$)`)).first()
const every = (d: Draft): Draft[] => [...d.segments, ...d.overlays, ...d.texts, ...d.audio]
const having = (key: string) => (d: Draft) => every(d).filter((item) => item[key]).map(({ id }) => id).sort()
const ids = (d: Draft) => every(d).map(({ id }) => id).sort()

async function start(s: Studio, info: Parameters<typeof openProject>[1], more: Draft = {}) {
  await s.open()
  await openProject(s, info, layers(more))
}
/** Drags over the timeline from a time on one track to a time on another. */
async function box(s: Studio, from: [string, number], to: [string, number], keys: 'Control'[] = []) {
  const at = async ([track, time]: [string, number]) => {
    const row = (await s.page.locator(`[data-track="${track}"]`).boundingBox())!
    return [row.x + (time / (await s.duration())) * row.width, row.y + row.height / 2] as const
  }
  await s.page.locator(`[data-track="${from[0]}"]`).scrollIntoViewIfNeeded()
  const a = await at(from), b = await at(to)
  for (const key of keys) await s.page.keyboard.down(key)
  await s.page.mouse.move(...a)
  await s.page.mouse.down()
  await s.page.mouse.move(...b, { steps: 6 })
  await expect(s.page.locator('.selectbox')).toBeVisible()
  await s.page.mouse.up()
  for (const key of keys) await s.page.keyboard.up(key)
  await expect(s.page.locator('.selectbox')).toHaveCount(0)
}

test('[SEL-01] click, Ctrl+click and Shift+click select, and only a plain click moves the playhead', async ({ studio: s, page }, info) => {
  await start(s, info)
  await s.item('o-top').click()
  await s.expectTime(2.5, 0.06)
  await expectPicked(page, 'o-top')
  await s.item('s2').click({ modifiers: ['Control'] })
  await s.item('m2').click({ modifiers: ['Control'] })
  await expectPicked(page, 'm2', 'o-top', 's2')
  await s.expectTime(2.5, 0.06)
  await expect(page.locator('.selection')).toContainText('3 items selected')
  await expect(page.locator('.shotTitle'), 'the last one is edited').toContainText('quad.png')
  await s.item('m2').click({ modifiers: ['Control'] })
  await expectPicked(page, 'o-top', 's2')
  await expect(page.locator('.audio-clip[aria-pressed=true]')).toHaveCount(1)
  await s.item('o-top').click()
  await s.item('Second caption').click({ modifiers: ['Shift'] })
  // From the lower caption row down to the upper overlay row, from 1 to 5 seconds.
  await expectPicked(page, 'First caption', 'Second caption', 'o-top')
  await s.expectTime(2.5, 0.06)
  await expect(page.locator('.shotTitle'), 'the first one stays the one to edit').toContainText('brown.png')
})

test('[SEL-02] a box selects what it touches, and a click on an empty place clears the selection', async ({ studio: s, page }, info) => {
  await start(s, info)
  await box(s, ['t1', 6], ['o1', 4.2])
  await expectPicked(page, 'Second caption', 'o-late')
  await box(s, ['a1', 3], ['a1', 3.5], ['Control'])
  await expectPicked(page, 'Second caption', 'o-late')
  await box(s, ['a1', 3], ['a1', 4.5], ['Control'])
  await expectPicked(page, 'Second caption', 'o-late', 's2')
  const time = await s.time()
  // Escape gives up the box and keeps the selection.
  await page.locator('[data-track=o2]').scrollIntoViewIfNeeded()
  const row = (await page.locator('[data-track=o2]').boundingBox())!
  await page.mouse.move(row.x + row.width * 0.9, row.y + 10)
  await page.mouse.down()
  await page.mouse.move(row.x + row.width * 0.2, row.y + 12, { steps: 4 })
  await page.keyboard.press('Escape')
  await expect(page.locator('.selectbox')).toHaveCount(0)
  await page.mouse.up()
  await expectPicked(page, 'Second caption', 'o-late', 's2')
  expect(await s.time()).toBe(time)
  await page.mouse.click(row.x + row.width * 0.8, row.y + 10)
  await s.expectTime(8, 0.06)
  await expect(page.locator('.selection')).toHaveCount(0)
  // The shot under the playhead is still the one to edit.
  await expectPicked(page, 'm3')
})

test('[SEL-03] a single shot follows the playhead, anything else stays selected', async ({ studio: s, page }, info) => {
  await s.open()
  await openProject(s, info, project({ magnet: false, segments: [shot('m1', 'quad', 0, 2), shot('m2', 'brown', 4, 6)] }))
  await s.item('m1').click()
  await s.seek(5)
  await expectPicked(page, 'm2')
  await s.seek(3)
  await expectPicked(page)
  await expect(page.locator('.shotPanel .tip').first()).toBeVisible()
  await page.keyboard.press('Home')
  await expectPicked(page, 'm1')
  await openProject(s, info, layers())
  await s.item('o-late').click()
  await s.seek(1)
  await page.keyboard.press('End')
  await expectPicked(page, 'o-late')
  await s.item('m1').click()
  await s.item('m2').click({ modifiers: ['Control'] })
  await s.seek(8)
  await expectPicked(page, 'm1', 'm2')
})

test('[SEL-04] Ctrl+A selects everything that is not locked, and stays a text command in a field', async ({ studio: s, page }, info) => {
  await start(s, info)
  await s.track('Overlay 1').getByTitle('Lock track').click()
  await s.item('s3').click()
  await page.keyboard.press('l')
  await s.expectDraft(having('locked'), ['s3'])
  await page.keyboard.press('Control+a')
  await expectPicked(page, ...all.filter((id) => !['o-low', 'o-late', 's3'].includes(id)))
  await s.item('Low title').click()
  await page.getByLabel('Title text').press('Control+a')
  await expectPicked(page, 'Low title')
  await page.getByLabel('Title text').press('Delete')
  await s.expectDraft((d) => d.texts.length, 5)
})

test('[SEL-05] Ctrl+G groups and merges groups, one click takes a whole group, Ctrl+Shift+G ungroups', async ({ studio: s, page }, info) => {
  await start(s, info)
  const groups = (d: Draft) => {
    const names = [...new Set(every(d).map(({ group }) => group).filter(Boolean))]
    return names.map((name) => every(d).filter(({ group }) => group === name).map(({ id }) => id).sort().join())
  }
  await s.item('m1').click()
  await s.item('s1').click({ modifiers: ['Control'] })
  await s.edits(groups, () => page.keyboard.press('Control+g'), ['m1,s1'])
  await s.item('o-top').click()
  await expectPicked(page, 'o-top')
  await s.item('s1').click()
  await expectPicked(page, 'm1', 's1')
  await s.item('o-top').click({ modifiers: ['Control'] })
  await s.edits(groups, () => s.button('Group', page.locator('.selection')).click(), ['m1,o-top,s1'])
  await expect(s.button('Group', page.locator('.selection'))).toBeDisabled()
  await s.edits(groups, () => page.keyboard.press('Control+Shift+g'), [])
  await expect(s.button('Ungroup', page.locator('.selection'))).toBeDisabled()
})

test('[SEL-06] V disables and L locks the whole selection, a mixed selection first becomes all on', async ({ studio: s, page }, info) => {
  await start(s, info)
  await s.item('o-low').click()
  await s.edits(having('disabled'), () => page.keyboard.press('v'), ['o-low'])
  await expect(s.item('o-low').locator('..')).toHaveCSS('opacity', '0.4')
  await s.item('Low title').click({ modifiers: ['Control'] })
  await s.item('s2').click({ modifiers: ['Control'] })
  await s.edits(having('disabled'), () => s.button('Disable', page.locator('.selection')).click(), ['Low title', 'o-low', 's2'])
  await s.edits(having('disabled'), () => page.keyboard.press('v'), [])
  await s.edits(having('locked'), () => page.keyboard.press('l'), ['Low title', 'o-low', 's2'])
  await page.keyboard.press('v')
  await expect(s.notice).toContainText('Unlock this item first.')
  await s.edits(having('locked'), () => s.button('Unlock', page.locator('.selection')).click(), [])
})

test('[SEL-07] Delete removes the whole selection in one step, or nothing when one item is locked', async ({ studio: s, page }, info) => {
  await start(s, info)
  await s.item('m1').click()
  await s.item('o-late').click({ modifiers: ['Control'] })
  await s.item('s1').click({ modifiers: ['Control'] })
  const left = all.filter((id) => !['m1', 'o-late', 's1'].includes(id)).sort()
  const state = (d: Draft) => [ids(d), d.segments.map((x: Draft) => x.start)]
  await s.edits(state, () => page.keyboard.press('Delete'), [left, [0, 3]])
  await page.getByTitle('Main track magnet').click()
  await s.item('m2').click()
  await s.button('Clip', page.locator('.right')).click()
  await s.edits(state, () => s.button('Remove shot').click(), [left.filter((id) => id !== 'm2'), [3]])
  await s.item('Low title').click()
  await page.keyboard.press('l')
  await s.item('s3').click({ modifiers: ['Control'] })
  await expect(page.locator('.tools').getByTitle('Delete (Delete)')).toBeDisabled()
  await page.keyboard.press('Delete')
  await expect(s.notice).toContainText('Unlock this item first.')
  await s.expectDraft(ids, left.filter((id) => id !== 'm2'))
})

test('[SEL-08] the menu opens with a right-click, More, the menu key and Shift+F10', async ({ studio: s, page }, info) => {
  await start(s, info)
  await s.item('o-top').click({ button: 'right' })
  await expect(menu(page)).toBeVisible()
  await expectPicked(page, 'o-top')
  await s.expectTime(0)
  await expect(command(page, 'Disable')).toContainText('V')
  await expect(command(page, 'Ungroup')).toBeDisabled()
  await expect(command(page, 'Split')).toBeDisabled()
  await s.edits(having('disabled'), () => command(page, 'Disable').click(), ['o-top'])
  await expect(menu(page)).toBeHidden()
  // Right-clicking a selected item keeps the selection.
  await s.item('s1').click({ modifiers: ['Control'] })
  await s.item('o-top').click({ button: 'right' })
  await expectPicked(page, 'o-top', 's1')
  await page.keyboard.press('Escape')
  await expect(menu(page)).toBeHidden()
  await page.getByTitle('More').click()
  await expect(menu(page)).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(page.getByTitle('More')).toBeFocused()
  for (const key of ['ContextMenu', 'Shift+F10']) {
    await s.item('Low title').focus()
    await page.keyboard.press(key)
    await expect(menu(page)).toBeVisible()
    await expectPicked(page, 'Low title')
    await page.keyboard.press('Escape')
    await expect(menu(page)).toBeHidden()
    await expect(s.item('Low title')).toBeFocused()
  }
})

test('[SEL-09] every menu entry works with the keyboard alone', async ({ studio: s, page }, info) => {
  await start(s, info)
  const choose = async (name: string) => {
    await page.keyboard.press('Shift+F10')
    await expect(menu(page)).toBeVisible()
    await expect(menu(page).locator('button:enabled').first()).toBeFocused()
    for (let i = 0; i < 25; i++) {
      if (await command(page, name).evaluate((el) => el === document.activeElement)) break
      await page.keyboard.press('ArrowDown')
    }
    await expect(command(page, name)).toBeFocused()
    await page.keyboard.press('Enter')
    await expect(menu(page)).toBeHidden()
  }
  await page.keyboard.press('Shift+F10')
  await page.keyboard.press('End')
  await expect(command(page, 'Delete')).toBeFocused()
  await page.keyboard.press('ArrowDown')
  await expect(menu(page).locator('button:enabled').first()).toBeFocused()
  await page.keyboard.press('Escape')
  const focus = async (id: string) => {
    await s.item(id).focus()
    await page.keyboard.press('Enter')
    await expectPicked(page, id)
  }
  await focus('o-low')
  await s.edits((d) => d.tracks.find((t: Draft) => t.id === 'o1').hidden, () => choose('Hide track'), true)
  await choose('Show track')
  await s.edits((d) => d.tracks.find((t: Draft) => t.id === 'o1').muted, () => choose('Mute track'), true)
  await choose('Unmute track')
  await s.edits((d) => d.tracks.find((t: Draft) => t.id === 'o1').locked, () => choose('Lock track'), true)
  await choose('Unlock track')
  await s.edits(having('locked'), () => choose('Lock'), ['o-low'])
  await choose('Unlock')
  await s.edits(having('disabled'), () => choose('Disable'), ['o-low'])
  await choose('Enable')
  await focus('m2')
  await s.expectTime(3)
  await choose('Select everything before the playhead')
  await expectPicked(page, 'm1', 'o-low', 'First caption', 'Upper caption', 'Low title', 's1', 's3')
  await choose('Select everything after the playhead')
  await expectPicked(page, 'm2', 'm3', 'o-late', 'Second caption', 's2')
  await s.edits((d) => new Set(every(d).map(({ group }) => group).filter(Boolean)).size, () => choose('Group'), 1)
  await s.edits((d) => having('group')(d).length, () => choose('Ungroup'), 0)
  await choose('Select all')
  await expectPicked(page, ...all)
  await s.edits((d) => ids(d).length, () => choose('Delete'), 0)
})

test('[SEL-10] at 390 px the More menu offers every command, and a tap selects', async ({ browser, baseURL }, info) => {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, baseURL, serviceWorkers: 'block' })
  const { Studio } = await import('../studio')
  const s = new Studio(await context.newPage()), { page } = s
  await s.open()
  await page.getByTitle('Projects and file options').tap()
  const path = info.outputPath('layers.mattcut')
  ;(await import('node:fs')).writeFileSync(path, layers())
  await page.getByLabel('Open MattCut project').setInputFiles(path)
  await expect(s.shots).toHaveCount(3)
  await page.locator('.scroll').evaluate((el) => { el.scrollTop = 0 })
  await s.item('Top title').tap()
  await expectPicked(page, 'Top title')
  const choose = async (name: string) => {
    await page.getByTitle('More').tap()
    await expect(menu(page)).toBeVisible()
    const box = (await menu(page).boundingBox())!
    expect(box.x >= 0 && box.x + box.width <= 390 && box.y >= 0 && box.y + box.height <= 844).toBe(true)
    await command(page, name).tap()
    await expect(menu(page)).toBeHidden()
  }
  const track = (d: Draft) => d.tracks.find((t: Draft) => t.id === 't2')
  await choose('Lock track')
  await s.expectDraft((d) => track(d).locked, true)
  await choose('Unlock track')
  await choose('Hide track')
  await s.expectDraft((d) => track(d).hidden, true)
  await choose('Select all')
  await expectPicked(page, ...all)
  await choose('Disable')
  await s.expectDraft((d) => having('disabled')(d).length, all.length)
  await context.close()
})
