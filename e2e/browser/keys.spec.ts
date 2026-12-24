import { test, expect, type Draft } from '../studio'

const count = (d: Draft) => d.segments.length
const order = (d: Draft) => d.segments.map((x: Draft) => d.clips.find((c: Draft) => c.id === x.clipId).name)

test('[KEY-01] Space plays and pauses', async ({ studio: s, page }) => {
  await s.start('clip.mp4')
  await page.keyboard.press('Space')
  await expect.poll(() => s.time()).toBeGreaterThan(0.2)
  await page.keyboard.press('Space')
  await expect(page.getByTitle('Play (Space)')).toBeVisible()
})

test('[KEY-02][KEY-03][KEY-04] J plays backward, K pauses, P plays forward', async ({ studio: s, page }) => {
  await s.start('clip.mp4', 'quad.png')
  await s.seek(4)
  await page.keyboard.press('j')
  await expect.poll(() => s.time()).toBeLessThan(3.7)
  await page.keyboard.press('k')
  await expect(page.getByTitle('Play (Space)')).toBeVisible()
  const paused = await s.time()
  await page.waitForTimeout(250)
  expect(await s.time()).toBe(paused)
  await page.keyboard.press('p')
  await expect.poll(() => s.time()).toBeGreaterThan(paused + 0.2)
  await page.keyboard.press('k')
})

test('[KEY-05][KEY-06][KEY-07] Home, End and Command with arrows go to the start and end', async ({ studio: s, page }) => {
  await s.start('clip.mp4', 'quad.png')
  for (const [key, time] of [['End', 8], ['Home', 0], ['Meta+ArrowRight', 8], ['Meta+ArrowLeft', 0]] as const) {
    await page.keyboard.press(key)
    await s.expectTime(time, 0.01)
  }
})

test('[KEY-08] Alt with left and right jumps five frames', async ({ studio: s, page }) => {
  await s.start('clip.mp4')
  await page.keyboard.press('Alt+ArrowRight')
  await page.keyboard.press('Alt+ArrowRight')
  await s.expectTime(10 / 30, 0.01)
  await page.keyboard.press('Alt+ArrowLeft')
  await s.expectTime(5 / 30, 0.01)
})

test('[KEY-09] Alt with up and down visits markers', async ({ studio: s, page }) => {
  await s.start('quad.png')
  for (const t of [1, 3]) { await s.seek(t); await page.keyboard.press('Shift+M') }
  await page.keyboard.press('Alt+ArrowUp')
  await s.expectTime(1, 0.06)
  await page.keyboard.press('Alt+ArrowDown')
  await s.expectTime(3, 0.06)
})

test('[KEY-10] left and right step one frame and stop at the ends', async ({ studio: s, page }) => {
  await s.start('clip.mp4')
  await page.keyboard.press('ArrowLeft')
  await s.expectTime(0, 0.001)
  await page.keyboard.press('ArrowRight')
  await expect(page.locator('.times')).toContainText('00:00:01')
  await page.keyboard.press('ArrowRight')
  await expect(page.locator('.times')).toContainText('00:00:02')
  await page.keyboard.press('ArrowLeft')
  await expect(page.locator('.times')).toContainText('00:00:01')
})

test('[KEY-11] Shift with left and right moves between cuts', async ({ studio: s, page }) => {
  await s.start('clip.mp4', 'quad.png')
  await page.keyboard.press('Shift+ArrowRight')
  await s.expectTime(3, 0.01)
  await page.keyboard.press('Shift+ArrowLeft')
  await s.expectTime(0, 0.01)
})

for (const [id, key] of [['KEY-12', 'b'], ['KEY-13', 'Control+b']])
  test(`[${id}] ${key} splits at the playhead`, async ({ studio: s, page }) => {
    await s.start('clip.mp4')
    await s.seek(1)
    await s.edits(count, () => page.keyboard.press(key), 2)
  })

for (const [id, key, end] of [['KEY-14', '[', 2], ['KEY-15', ']', 1]] as const)
  test(`[${id}] ${key} trims to the playhead`, async ({ studio: s, page }) => {
    await s.start('clip.mp4')
    await s.seek(1)
    await s.edits((d) => Math.round(d.segments[0].end * 10) / 10, () => page.keyboard.press(key), end)
  })

test('[KEY-16] L locks and unlocks the shot', async ({ studio: s, page }) => {
  await s.start('clip.mp4')
  await page.keyboard.press('l')
  await s.expectDraft((d) => d.segments[0].locked, true)
  await page.keyboard.press('l')
  await s.expectDraft((d) => d.segments[0].locked, false)
})

test('[KEY-17] M toggles a beat with music and a marker without', async ({ studio: s, page }) => {
  await s.start('quad.png')
  await page.keyboard.press('m')
  await s.expectDraft((d) => d.markers, [0])
  await page.keyboard.press('m')
  await s.expectDraft((d) => d.markers, [])
  await s.import('beats.wav')
  await s.seek(1.25)
  await s.saved()
  const beats = (await s.draft()).beats.length
  await page.keyboard.press('m')
  await s.expectDraft((d) => [d.beats.length, d.markers], [beats + 1, []])
})

test('[KEY-18] Shift+M toggles a marker even with music', async ({ studio: s, page }) => {
  await s.start('quad.png', 'beats.wav')
  await s.edits((d) => d.markers ?? [], () => page.keyboard.press('Shift+M'), [0])
  await page.keyboard.press('Shift+M')
  await s.expectDraft((d) => d.markers, [])
})

test('[KEY-19][KEY-20][KEY-21] copy, cut and paste move shots', async ({ studio: s, page }) => {
  await s.start('clip.mp4', 'quad.png')
  await page.keyboard.press('Control+v')
  await expect(s.notice).toContainText('Copy a shot first.')
  await s.shots.first().click()
  await page.keyboard.press('Control+c')
  await expect(s.notice).toContainText('Shot copied')
  await s.shots.nth(1).click()
  await s.edits(order, () => page.keyboard.press('Control+v'), ['clip.mp4', 'quad.png', 'clip.mp4'])
  await s.shots.first().click()
  await s.edits(order, () => page.keyboard.press('Control+x'), ['quad.png', 'clip.mp4'])
  await s.shots.nth(1).click()
  await page.keyboard.press('Control+v')
  await s.expectDraft(order, ['quad.png', 'clip.mp4', 'clip.mp4'])
})

test('[KEY-22] Ctrl+D duplicates the shot', async ({ studio: s, page }) => {
  await s.start('clip.mp4', 'quad.png')
  await s.shots.first().click()
  await s.edits(order, () => page.keyboard.press('Control+d'), ['clip.mp4', 'clip.mp4', 'quad.png'])
})

test('[KEY-23][KEY-24] Ctrl+Z and Ctrl+Shift+Z undo and redo', async ({ studio: s, page }) => {
  await s.start('clip.mp4')
  await page.getByLabel('Flip horizontally').click()
  const flipped = (d: Draft) => !!d.segments[0].visual?.mirrorX
  await s.expectDraft(flipped, true)
  await page.keyboard.press('Control+z')
  await s.expectDraft(flipped, false)
  await page.keyboard.press('Control+Shift+Z')
  await s.expectDraft(flipped, true)
})

test('[KEY-24][KEY-29] Ctrl+Y and Ctrl+Shift+Z each redo exactly one step, and are listed in Help', async ({ studio: s, page }) => {
  await s.start('clip.mp4')
  const shots = (d: Draft) => d.segments.length
  for (let i = 0; i < 4; i++) await page.keyboard.press('Control+d').catch(() => {})
  await s.expectDraft(shots, 5)
  for (let i = 0; i < 4; i++) await page.keyboard.press('Control+z')
  await s.expectDraft(shots, 1)
  let expected = 1
  for (const key of ['Control+y', 'Control+Shift+Z', 'Control+y', 'Control+Shift+Z']) {
    await page.keyboard.press(key)
    await s.expectDraft(shots, ++expected, key)
  }
  await page.getByTitle('Keyboard shortcuts and help').click()
  await expect(s.dialog('Editor help')).toContainText('RedoCtrl + Y or Ctrl / ⌘ + Shift + Z')
  await page.keyboard.press('Escape')
  await page.keyboard.press('Control+z')
  await s.expectDraft(shots, 4)
  await s.click('Projects')
  await page.getByLabel('Project name').press('Control+y')
  await page.keyboard.press('Escape')
  await s.saved()
  expect(shots(await s.draft()), 'the text field keeps the key').toBe(4)
})

test('[KEY-25] Ctrl+S saves a portable project file', async ({ studio: s, page }) => {
  await s.start('clip.mp4')
  expect((await s.download(() => page.keyboard.press('Control+s'))).name).toBe('Untitled edit.mattcut')
})

test('[KEY-26] Delete and Backspace remove the selection', async ({ studio: s, page }) => {
  await s.start('clip.mp4', 'quad.png')
  await s.shots.first().click()
  await s.edits(order, () => page.keyboard.press('Delete'), ['quad.png'])
  await s.shots.first().click()
  await page.keyboard.press('Backspace')
  await s.expectDraft(count, 0)
})

test('[KEY-27] Escape closes dialogs', async ({ studio: s, page }) => {
  await s.start('quad.png')
  for (const open of [() => s.click('Export'), () => s.click('Projects'), () => page.getByTitle('Keyboard shortcuts and help').click()]) {
    await open()
    await expect(page.locator('.modal[role=dialog]')).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(page.locator('.modal[role=dialog]')).toHaveCount(0)
  }
})

test('[KEY-28] shortcuts do nothing while typing or while a dialog is open', async ({ studio: s, page }) => {
  await s.start('clip.mp4')
  await s.seek(1)
  await s.tool('Text')
  await s.click('Title')
  await page.getByLabel('Title text').fill('')
  await page.getByLabel('Title text').pressSequentially('blm []')
  await page.getByLabel('Title text').press('Delete')
  await s.expectDraft((d) => [d.texts[0].text, count(d), d.segments[0].locked, d.markers ?? []], ['blm []', 1, false, []])
  await s.click('Projects')
  await page.keyboard.press('b')
  await page.keyboard.press('Delete')
  await page.keyboard.press('Escape')
  await s.saved()
  expect(count(await s.draft())).toBe(1)
})
