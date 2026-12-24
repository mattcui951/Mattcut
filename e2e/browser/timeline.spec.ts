import type { Page } from '@playwright/test'
import { test, expect, type Draft, type Studio } from '../studio'

const round = (v: number) => Math.round(v * 100) / 100
const times = (d: Draft) => d.segments.map((x: Draft) => [round(x.start), round(x.end)])
const order = (d: Draft) => d.segments.map((x: Draft) => d.clips.find((c: Draft) => c.id === x.clipId).name)
test('[PREV-09] five-frame jumps to a whole second show that second', async ({ studio: s, page }) => {
  await s.start('clip.mp4')
  await page.keyboard.press('Home')
  for (let i = 0; i < 6; i++) await page.keyboard.press('Alt+ArrowRight', { delay: 60 })
  await expect(page.locator('.times')).toContainText('00:01:00')
})

const width = async (page: Page) => (await page.locator('.ruler').boundingBox())!.width

test('[TL-01] Split cuts the shot at the playhead', async ({ studio: s, page }) => {
  await s.start('clip.mp4')
  const split = page.getByTitle('Split at playhead (B)')
  await expect(split).toBeDisabled()
  await s.seek(1)
  await s.edits((d) => d.segments.map((x: Draft) => [Math.round(x.end - x.start), Math.round(x.offset)]), () => split.click(), [[1, 0], [2, 1]])
  await s.shots.first().click()
  await page.keyboard.press('l')
  await expect(split).toBeDisabled()
})

test('[TL-02][TL-03] shots can be moved earlier and later', async ({ studio: s, page }) => {
  await s.start('clip.mp4', 'quad.png')
  const earlier = page.getByTitle('Move shot earlier'), later = page.getByTitle('Move shot later')
  await s.shots.first().click()
  await expect(earlier).toBeDisabled()
  await s.edits(order, () => later.click(), ['quad.png', 'clip.mp4'])
  await s.shots.nth(1).click()
  await expect(later).toBeDisabled()
  await s.edits(order, () => earlier.click(), ['clip.mp4', 'quad.png'])
  await s.expectDraft(times, [[0, 3], [3, 8]])
})

test('[TL-04] the lock button protects a shot and disables removing it', async ({ studio: s, page }) => {
  await s.start('clip.mp4')
  await s.edits((d) => d.segments[0].locked, () => page.getByTitle('Keep this shot when recutting (L)').click(), true)
  await expect(page.getByTitle('Remove shot (Delete)')).toBeDisabled()
  await page.getByTitle('Unlock shot (L)').click()
  await s.expectDraft((d) => d.segments[0].locked, false)
})

test('[TL-05] Remove deletes the selected shot, title or audio clip', async ({ studio: s, page }) => {
  await s.start('clip.mp4', 'quad.png')
  const remove = page.getByTitle('Remove shot (Delete)')
  await s.shots.first().click()
  await s.edits(order, () => remove.click(), ['quad.png'])
  await s.tool('Text')
  await s.click('Title')
  await s.edits((d) => d.texts.length, () => remove.click(), 0)
  await s.expectDraft(order, ['quad.png'])
})

test('[TL-06] Add beat and Remove beat edit the marker at the playhead', async ({ studio: s, page }) => {
  await s.start('quad.png', 'beats.wav')
  const near = (d: Draft) => d.beats.filter((b: Draft) => Math.abs(b.time - 1.25) < 0.06).length
  await s.seek(1.25)
  await s.edits(near, () => s.click('Add beat'), 1)
  await s.click('Remove beat')
  await s.expectDraft(near, 0)
})

test('[TL-07][TL-18] dragging a cut moves it, and snaps to a beat only when snapping is on', async ({ studio: s, page }) => {
  await s.start('clip.mp4', 'quad.png', 'beats.wav')
  const beats = (await s.draft()).beats.map((b: Draft) => b.time) as number[]
  const perSecond = (await width(page)) / 8
  const handle = page.locator('.handle')
  const beat = beats.reduce((a, b) => (Math.abs(a - 2) < Math.abs(b - 2) ? a : b))
  const nearby = (beat - 3) * perSecond + 8 // 8 px from the beat is inside the 12 px snap range.
  await s.edits((d) => round(d.segments[1].start), () => s.drag(handle, nearby), round(beat))
  await page.getByTitle('Undo (Ctrl+Z)').click()
  await page.getByTitle('Snap to cuts, beats and markers').click()
  await expect(page.getByTitle('Snap to cuts, beats and markers')).toHaveAttribute('aria-pressed', 'false')
  await s.drag(handle, nearby)
  await expect.poll(async () => Math.abs((await s.draft()).segments[1].start - (beat + 8 / perSecond))).toBeLessThan(0.02)
  const [a, b] = (await s.draft()).segments
  expect(a.end).toBe(b.start)
  expect(b.end).toBe(8)
})

test('[TL-08][TL-09][TL-10][TL-11] zoom controls widen the timeline and Fit restores it', async ({ studio: s, page }) => {
  await s.start('clip.mp4', 'quad.png')
  const full = await width(page)
  const zoomIn = page.getByTitle('Zoom in'), zoomOut = page.getByTitle('Zoom out'), slider = page.getByLabel('Timeline zoom')
  const ratio = async () => Math.round((await width(page)) / full * 10) / 10
  await expect(zoomOut).toBeDisabled()
  await zoomIn.click()
  await expect.poll(ratio).toBe(1.6)
  await zoomOut.click()
  await expect.poll(ratio).toBe(1)
  await slider.press('End')
  await expect.poll(ratio).toBe(16)
  await expect(zoomIn).toBeDisabled()
  await slider.press('Home')
  await expect.poll(ratio).toBe(1)
  await zoomIn.click(); await zoomIn.click()
  await page.getByTitle('Fit timeline').click()
  await expect.poll(ratio).toBe(1)
})

test('[TL-12] the video track lock stops cuts and shot edits', async ({ studio: s, page }) => {
  await s.start('clip.mp4', 'quad.png')
  await s.edits((d) => !!d.tracks[0].locked, () => s.track('Video').getByTitle('Lock track').click(), true)
  await s.seek(1)
  await expect(page.getByTitle('Split at playhead (B)')).toBeDisabled()
  await expect(page.locator('.handle')).toHaveCount(0)
  await expect(page.getByLabel('Length (s)')).toBeDisabled()
  await s.import('brown.png')
  await expect(s.notice).toContainText('Video track locked. Footage added to Media.')
  await expect(s.shots).toHaveCount(2)
  await s.track('Video').getByTitle('Unlock track').click()
  await expect(page.getByLabel('Length (s)')).toBeEnabled()
})

for (const [id, name, selector] of [['TL-14', 'ruler', '.ruler'], ['TL-15', 'music row', '.soundrow'], ['TL-16', 'playhead handle', '.cursor > div']] as const)
  test(`[${id}] dragging on the ${name} scrubs the playhead`, async ({ studio: s, page }) => {
    await s.start('clip.mp4', 'quad.png')
    const perSecond = (await width(page)) / 8
    if (id === 'TL-16') {
      await s.seek(1)
      await s.drag(page.locator(selector), perSecond * 3)
      await s.expectTime(4, 0.1)
    } else {
      await s.drag(page.locator(selector), perSecond * 2, 0, { x: perSecond * 2, y: 14 })
      await s.expectTime(4, 0.1)
    }
    await expect(page.locator('.shotTitle')).toContainText('quad.png')
  })

test('[TL-17] clicking a shot selects it and moves the playhead there', async ({ studio: s, page }) => {
  await s.start('clip.mp4', 'quad.png')
  await s.shots.nth(1).click()
  await s.expectTime(5.5, 0.05)
  await expect(s.shots.nth(1)).toHaveClass(/selected/)
  await expect(page.locator('.shotTitle')).toContainText('quad.png')
})

test('[TL-19] a beat marker jumps to its time', async ({ studio: s, page }) => {
  await s.start('quad.png', 'beats.wav')
  const beat = (await s.draft()).beats[3].time
  await page.getByRole('button', { name: /^Beat 4 at/ }).click()
  await s.expectTime(beat, 0.04)
})

test.describe('lanes', () => {
  const lanes: [string, 'overlays' | 'texts' | 'audio', (s: Studio) => Promise<void>][] = [
    ['TL-23', 'overlays', async (s) => { await s.click('Add overlay · quad.png') }],
    ['TL-24', 'texts', async (s) => { await s.tool('Text'); await s.click('Title') }],
    ['TL-25', 'audio', async (s) => {
      await s.tool('Audio')
      await s.page.getByLabel('Add audio tracks').setInputFiles((await import('../studio')).fixture('tone.wav'))
      await expect(s.lane('audio')).toHaveCount(1)
    }],
  ]
  for (const [id, key, add] of lanes)
    test(`[TL-22][${id}] ${key} items can be selected and dragged in time`, async ({ studio: s, page }) => {
      await s.start('clip.mp4', 'quad.png')
      await add(s)
      const item = s.lane(key)
      await s.shots.first().click()
      await item.click()
      await expect(item).toHaveAttribute('aria-pressed', 'true')
      await page.getByTitle('Snap to cuts, beats and markers').click()
      const before = (await s.draft())[key][0]
      const duration = await s.duration()
      const perSecond = (await width(page)) / duration
      await s.edits((d) => Math.round(d[key][0].start * 10) / 10, () => s.drag(item, perSecond * 1.5, 0, { x: 12, y: 8 }), 1.5)
      const after = (await s.draft())[key][0]
      expect(after.end - after.start).toBeCloseTo(before.end - before.start, 5)
    })

  test('[TL-26] a dragged item snaps to a cut', async ({ studio: s, page }) => {
    await s.start('clip.mp4', 'quad.png')
    await s.tool('Text')
    await s.click('Title')
    const perSecond = (await width(page)) / 8
    await s.drag(s.lane('texts'), perSecond * 3 - 5, 0, { x: 12, y: 8 })
    await s.expectDraft((d) => [d.texts[0].start, d.texts[0].end], [3, 6])
  })
})

test.describe('markers', () => {
  const markers = (d: Draft) => [d.markers ?? [], (d.markerDetails ?? []).map((m: Draft) => [m.name, m.color])]
  const menu = (page: Page) => page.getByRole('dialog', { name: 'Timeline markers' })
  const open = (page: Page) => page.getByRole('button', { name: 'Timeline markers' }).click()

  test('[MRK-01][MRK-04][MRK-11] a named marker can be added and renamed', async ({ studio: s, page }) => {
    await s.start('quad.png')
    await open(page)
    await menu(page).getByLabel('Marker name').fill('开场 Intro')
    await s.edits(markers, () => s.click('Add marker'), [[0], [['开场 Intro', '#86d2ff']]])
    await expect(page.locator('.flag')).toHaveText('开场 Intro')
    await open(page)
    await expect(menu(page).getByLabel('Marker name')).toHaveValue('开场 Intro')
    await menu(page).getByLabel('Marker name').fill('Start')
    await s.click('Save marker')
    await s.expectDraft(markers, [[0], [['Start', '#86d2ff']]])
  })

  for (const [id, name, color] of [
    ['MRK-05', 'Blue', '#86d2ff'], ['MRK-06', 'Mint', '#93dfc4'], ['MRK-07', 'Yellow', '#f4ca6c'],
    ['MRK-08', 'Coral', '#ff916d'], ['MRK-09', 'Pink', '#f4a9d2'], ['MRK-10', 'Lavender', '#c7b6ff'],
  ])
    test(`[${id}] a marker can be ${name}`, async ({ studio: s, page }) => {
      await s.start('quad.png')
      await open(page)
      await menu(page).locator('.marker-colors label').filter({ hasText: name === 'Blue' ? 'Mint' : 'Blue' }).click()
      await menu(page).locator('.marker-colors label').filter({ hasText: name }).click()
      await expect(menu(page).getByRole('radio', { name })).toBeChecked()
      await s.click('Add marker')
      await s.expectDraft(markers, [[0], [['', color]]])
      expect(await page.locator('.flag').evaluate((el) => (el as HTMLElement).style.getPropertyValue('--marker-color'))).toBe(color)
    })

  test('[MRK-02][MRK-03][TL-20] markers can be visited in order and by clicking a flag', async ({ studio: s, page }) => {
    await s.start('quad.png')
    for (const t of [1, 3]) { await s.seek(t); await page.keyboard.press('Shift+M') }
    await expect(page.locator('.flag')).toHaveCount(2)
    await open(page)
    await expect(menu(page).getByTitle('Next marker (Alt+Down)')).toBeDisabled()
    await menu(page).getByTitle('Previous marker (Alt+Up)').click()
    await s.expectTime(1, 0.06)
    await open(page)
    await expect(menu(page).getByTitle('Previous marker (Alt+Up)')).toBeDisabled()
    await menu(page).getByTitle('Next marker (Alt+Down)').click()
    await s.expectTime(3, 0.06)
    await page.locator('.flag').first().click()
    await s.expectTime(1, 0.06)
  })

  test('[MRK-12][MRK-13][TL-21] right-click edits a marker, which can be removed alone or with all others', async ({ studio: s, page }) => {
    await s.start('quad.png')
    for (const t of [1, 2, 3]) { await s.seek(t); await page.keyboard.press('Shift+M') }
    await expect(page.locator('.flag')).toHaveCount(3)
    const count = (d: Draft) => d.markers.length
    await s.edits(count, async () => {
      await page.locator('.flag').nth(1).click({ button: 'right' })
      await s.click('Remove marker')
    }, 2)
    await s.expectTime(2, 0.06)
    await s.edits(count, async () => { await open(page); await s.click('Clear all markers') }, 0)
  })

  test('[MRK-14] Escape closes the marker menu without changes', async ({ studio: s, page }) => {
    await s.start('quad.png')
    await open(page)
    await menu(page).getByLabel('Marker name').fill('Nope')
    await page.keyboard.press('Escape')
    await expect(menu(page)).toBeHidden()
    await s.saved()
    expect(markers(await s.draft())).toEqual([[], []])
  })
})

test.describe('timelines', () => {
  const list = (d: Draft) => [d.activeSequence?.name ?? 'Timeline 1', ...(d.otherSequences ?? []).map((q: Draft) => q.name)]
  const open = (page: Page) => page.locator('.sequence-trigger').click()

  test('[SEQ-01][SEQ-02][SEQ-03][SEQ-07][SEQ-08] a new timeline has its own edit and can be switched', async ({ studio: s, page }) => {
    await s.start('quad.png')
    await open(page)
    await s.click('New timeline')
    const name = page.getByLabel('Timeline name')
    await expect(name).toHaveValue('Timeline 2')
    await name.fill('   ')
    await expect(s.button('Create timeline')).toBeDisabled()
    await name.fill('短片 cut')
    await s.edits(list, () => s.click('Create timeline'), ['短片 cut', 'Timeline 1'])
    await expect(s.shots).toHaveCount(0)
    await open(page)
    await page.locator('.sequence-options').getByRole('button', { name: 'Timeline 1' }).click()
    await expect(s.shots).toHaveCount(1)
    await s.expectDraft(list, ['Timeline 1', '短片 cut'])
  })

  test('[SEQ-04] a timeline can be renamed', async ({ studio: s, page }) => {
    await s.start('quad.png')
    await open(page)
    await s.click('Rename timeline')
    await page.getByLabel('Timeline name').fill('Main cut')
    await s.edits(list, () => page.keyboard.press('Enter'), ['Main cut'])
    await expect(page.locator('.sequence-trigger')).toHaveText('Main cut')
  })

  test('[SEQ-05] a duplicated timeline is independent of the original', async ({ studio: s, page }) => {
    await s.start('quad.png')
    await open(page)
    await s.click('Duplicate timeline')
    await page.getByRole('dialog').getByRole('button', { name: 'Duplicate timeline' }).click()
    await s.expectDraft(list, ['Timeline 1 copy', 'Timeline 1'])
    await page.getByLabel('Flip horizontally').click()
    await s.expectDraft((d) => [d.segments[0].visual?.mirrorX ?? false, d.otherSequences[0].timeline.segments[0].visual?.mirrorX ?? false], [true, false])
  })

  test('[SEQ-06][SEQ-09] deleting a timeline can be cancelled, confirmed and undone', async ({ studio: s, page }) => {
    await s.start('quad.png')
    await open(page)
    await expect(s.button('Delete timeline')).toBeDisabled()
    await s.click('New timeline')
    await s.click('Create timeline')
    await s.expectDraft(list, ['Timeline 2', 'Timeline 1'])
    const dialog = page.getByRole('dialog', { name: 'Delete timeline' })
    await open(page)
    await s.click('Delete timeline')
    await expect(dialog).toContainText('Delete Timeline 2 and its edits?')
    await dialog.getByRole('button', { name: 'Cancel' }).click()
    await expect(dialog).toHaveCount(0)
    await s.saved()
    expect(list(await s.draft())).toEqual(['Timeline 2', 'Timeline 1'])
    await open(page)
    await s.click('Delete timeline')
    await s.edits(list, () => dialog.getByRole('button', { name: 'Delete timeline' }).click(), ['Timeline 1'])
    await expect(s.shots).toHaveCount(1)
  })
})

test.describe('Beat Cut', () => {
  const start = async (s: Studio) => {
    await s.start('quad.png', 'clip.mp4', 'beats.wav')
    await s.tool('Beat Cut')
  }
  const lengths = (d: Draft) => d.segments.slice(0, -1).map((x: Draft) => Math.round((x.end - x.start) * 2) / 2)

  for (const [id, n] of [['BEAT-01', 1], ['BEAT-02', 2], ['BEAT-03', 4], ['BEAT-04', 8]] as const)
    test(`[${id}][BEAT-11] cutting every ${n} beats makes ${n / 2}s shots on the beat`, async ({ studio: s }) => {
      await start(s)
      if (n === 4) await s.click('1 beat')
      await s.click(n === 1 ? '1 beat' : n + ' beats')
      await s.expectDraft((d) => d.options.every, n)
      await s.click('Recut to beat')
      await expect.poll(async () => { const all = lengths(await s.draft()); return all.length > 0 && all.slice(1).every((v: number) => v === n / 2) }).toBe(true)
      const d = await s.draft()
      for (const shot of d.segments.slice(1)) expect(Math.min(...d.beats.map((b: Draft) => Math.abs(b.time - shot.start)))).toBeLessThan(0.02)
      expect(d.duration).toBeCloseTo(8, 1)
    })

  test('[BEAT-05] Beat selection is saved for every available choice', async ({ studio: s, page }) => {
    await start(s)
    const select = page.getByLabel('Beat selection')
    for (const value of ['strong', 'bass', 'sections', 'all']) {
      if (await select.locator(`option[value=${value}]`).isDisabled()) {
        expect(await select.locator(`option[value=${value}]`).textContent()).toContain('(0)')
        continue
      }
      await select.selectOption(value)
      await s.expectDraft((d) => d.emphasis, value)
      await s.click('Recut to beat')
      await expect.poll(async () => (await s.draft()).segments.length).toBeGreaterThan(0)
    }
  })

  test('[BEAT-06] the project transition applies to cuts without their own', async ({ studio: s, page }) => {
    await start(s)
    await s.seek(5.03)
    const cut = await s.picture()
    await s.edits((d) => d.transition, () => page.getByRole('combobox', { name: 'Transition', exact: true }).selectOption('dip'), 'dip')
    await expect.poll(() => s.picture()).not.toBe(cut)
    for (const value of ['dissolve', 'flash', 'wipe-left', 'wipe-right', 'cut']) {
      await page.getByRole('combobox', { name: 'Transition', exact: true }).selectOption(value)
      await s.expectDraft((d) => d.transition, value)
    }
    await expect.poll(() => s.picture()).toBe(cut)
  })

  test('[BEAT-07] Beat zoom pulses the picture on a beat', async ({ studio: s }) => {
    await start(s)
    const beat = (await s.draft()).beats[2].time
    await s.seek(beat + 0.04)
    const plain = await s.picture()
    const toggle = s.page.getByRole('switch', { name: 'Beat zoom' })
    await s.edits((d) => d.zoom, () => toggle.click(), true)
    await expect(toggle).toHaveAttribute('aria-checked', 'true')
    await expect.poll(() => s.picture()).not.toBe(plain)
    await toggle.click()
    await expect.poll(() => s.picture()).toBe(plain)
  })

  test('[BEAT-08][BEAT-09][BEAT-10] shot length limits are respected by a recut', async ({ studio: s, page }) => {
    await start(s)
    const more = page.getByRole('button', { name: /Shot length/ })
    await more.click()
    await expect(more).toHaveAttribute('aria-expanded', 'true')
    await s.click('1 beat')
    await s.edits((d) => d.options.minDuration, () => page.getByLabel('Minimum').selectOption('2'), 2)
    await s.click('Recut to beat')
    await expect.poll(async () => Math.min(...lengths(await s.draft()))).toBeGreaterThanOrEqual(2)
    await page.getByLabel('Minimum').selectOption('0.1')
    await s.click('8 beats')
    await s.edits((d) => d.options.maxDuration, () => page.getByLabel('Maximum').selectOption('1'), 1)
    await s.click('Recut to beat')
    await expect.poll(async () => Math.max(...(await s.draft()).segments.map((x: Draft) => x.end - x.start))).toBeLessThanOrEqual(1.05)
    await more.click()
    await expect(page.getByLabel('Minimum')).toHaveCount(0)
  })

  test('[BEAT-11] a recut keeps locked shots, and is undone in one step', async ({ studio: s, page }) => {
    await start(s)
    await s.shots.first().click()
    await page.keyboard.press('l')
    await s.saved()
    const before = await s.draft()
    await s.click('1 beat')
    await s.click('Recut to beat')
    await expect.poll(async () => (await s.draft()).segments.length).toBeGreaterThan(3)
    const kept = (await s.draft()).segments.find((x: Draft) => x.id === before.segments[0].id)
    expect([kept.start, kept.end, kept.locked]).toEqual([before.segments[0].start, before.segments[0].end, true])
    await page.getByTitle('Undo (Ctrl+Z)').click()
    await s.expectDraft(times, times(before))
  })
})
