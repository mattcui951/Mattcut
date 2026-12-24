import { test, expect, type Draft, type Studio } from '../studio'

const fresh = async (s: Studio) => {
  await s.click('Projects')
  await s.click('New project')
  await s.saved()
}
const kept = (d: Draft) => [d.ratio, d.resolution ?? 720, d.fps ?? 30, d.stillSeconds ?? 5, d.frameStep ?? 5, d.magnet, d.follow]
const usual = ['16:9', 720, 30, 5, 5, true, { text: true, audio: true, overlay: true }]
const chosen = ['9:16', 1080, 25, 2.5, 12, false, { text: false, audio: true, overlay: false }]
async function fill(s: Studio) {
  const section = s.dialog('Settings').getByRole('region', { name: 'New projects' })
  await section.getByLabel('Aspect ratio').selectOption('9:16')
  await section.getByLabel('Canvas resolution').selectOption('1080')
  await section.getByLabel('Timeline frame rate').selectOption('25')
  await section.getByLabel('Still duration (s)').fill('2.5')
  await section.getByLabel('Frame jump').fill('12')
  await section.getByLabel('Main track magnet').uncheck()
  await section.getByLabel('Titles and captions').uncheck()
  await section.getByLabel('Overlays').uncheck()
  return section
}

test('[NEW-01][NEW-02][NEW-03][NEW-04][NEW-05][NEW-06][NEW-07] new projects get the chosen defaults, and nothing else does', async ({ studio: s, page }) => {
  await s.start('clip.mp4')
  await s.click('Settings')
  await fill(s)
  await page.keyboard.press('Escape')
  await s.saved()
  expect(kept(await s.draft()), 'the open project stays').toEqual(usual)
  await fresh(s)
  await s.expectDraft(kept, chosen)
  await expect(page.locator('.stub')).toHaveText('25 FPS')
  // A new timeline takes over what its project has, except the magnet and the linked items.
  await page.locator('.sequence-trigger').click()
  await s.click('New timeline')
  await s.click('Create timeline')
  await s.expectDraft((d) => [d.magnet, d.follow], [true, usual[6]])
  await s.click('Projects')
  await s.click('Open sample')
  await s.idle()
  await s.saved()
  expect(kept(await s.draft())).toEqual(usual)
  await page.reload()
  await s.idle()
  await fresh(s)
  await s.expectDraft(kept, chosen)
})

test('[NEW-08][NEW-09] the defaults come from the open project, or go back to the start', async ({ studio: s, page }) => {
  await s.start('clip.mp4')
  await page.getByLabel('Canvas aspect ratio').selectOption('1:1')
  await page.getByLabel('Main track magnet').click()
  await s.click('Settings')
  const section = s.dialog('Settings').getByRole('region', { name: 'New projects' })
  await s.click("Use the open project's settings")
  await expect(section.getByLabel('Aspect ratio')).toHaveValue('1:1')
  await expect(section.getByLabel('Main track magnet')).not.toBeChecked()
  // Values outside the limits do not stay.
  await section.getByLabel('Still duration (s)').fill('700')
  await section.getByLabel('Still duration (s)').press('Enter')
  await expect(section.getByLabel('Still duration (s)')).toHaveValue('5')
  await section.getByLabel('Frame jump').fill('0')
  await section.getByLabel('Frame jump').press('Enter')
  await expect(section.getByLabel('Frame jump')).toHaveValue('5')
  await section.getByLabel('Frame jump').fill('7')
  await section.getByLabel('Frame jump').press('Enter')
  await s.button('Reset', section).click()
  await expect(section.getByLabel('Aspect ratio')).toHaveValue('16:9')
  await expect(section.getByLabel('Frame jump')).toHaveValue('5')
  await page.keyboard.press('Escape')
  await fresh(s)
  await s.expectDraft(kept, usual)
})

test('[NEW-10] the empty project of a start without a readable draft has the defaults too', async ({ studio: s, page }) => {
  await s.start('clip.mp4')
  await s.click('Settings')
  await fill(s)
  await page.keyboard.press('Escape')
  await s.saved()
  // The newest draft comes from a later version.
  await page.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((ok) => { const r = indexedDB.open('mattcut-studio', 1); r.onsuccess = () => ok(r.result) })
    const store = db.transaction('projects', 'readwrite').objectStore('projects')
    await new Promise((ok) => { store.put({ id: 'later', name: 'Later', updated: Date.now() + 1000, formatVersion: 99 }).onsuccess = ok })
    db.close()
  })
  await page.reload()
  await s.idle()
  await expect(s.notice).toContainText('newer version')
  await expect(page.locator('.stub')).toHaveText('25 FPS')
  await expect(page.getByLabel('Canvas aspect ratio')).toHaveValue('9:16')
})
