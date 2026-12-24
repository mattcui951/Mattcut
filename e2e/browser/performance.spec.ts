import { copyButton, expectVideos, makeCopy, renderAll, renderedLines, store, stored, watchVideos } from '../cache'
import { test, expect, fixture, type Studio } from '../studio'

const section = (s: Studio) => s.dialog('Settings').getByRole('region', { name: 'Performance' })
async function settings(s: Studio) {
  await s.click('Settings')
  await expect(section(s)).toBeVisible()
}

test('[PRF-01] the Performance settings stand between Playback and New projects, and choices stay', async ({ studio: s, page }) => {
  await s.open()
  await settings(s)
  await expect(s.dialog('Settings').getByRole('heading', { level: 3 })).toHaveText(['Playback', 'Performance', 'New projects', 'Shortcuts'])
  const copies = section(s).getByRole('combobox', { name: 'Preview copies' }), limit = section(s).getByLabel('Storage limit')
  await expect(copies).toHaveValue('ask')
  await expect(copies.locator('option')).toHaveText(['When I ask', 'Automatically for large videos'])
  await expect(limit).toHaveValue('10')
  await expect(limit.locator('option')).toHaveText(['2 GB', '5 GB', '10 GB', '20 GB', '50 GB'])
  await expect(section(s)).toContainText('Preview copies 0 MB, rendered parts 0 MB')
  await expect(section(s)).toContainText(/Video is drawn by \S/)
  await copies.selectOption('auto')
  await limit.selectOption('5')
  expect(await page.evaluate(() => [localStorage.getItem('mattcut-preview-copies'), localStorage.getItem('mattcut-cache-limit')])).toEqual(['auto', '5'])
  await page.reload()
  await s.idle()
  await settings(s)
  await expect(copies).toHaveValue('auto')
  await expect(limit).toHaveValue('5')
})

test('[PRF-02] a smaller limit removes the files used longest ago at once', async ({ studio: s, page }) => {
  await s.open()
  await store(page, [{ name: 'copy-a', size: 3e9, used: 3 }, { name: 'copy-b', size: 1.5e9, used: 1 }, { name: 'render-c', kind: 'render', size: 1.2e9, used: 2 }])
  await page.reload()
  await s.idle()
  await settings(s)
  await expect(section(s)).toContainText('Preview copies 4.5 GB, rendered parts 1.2 GB')
  await section(s).getByLabel('Storage limit').selectOption('5')
  await expect(section(s)).toContainText('Preview copies 3.0 GB, rendered parts 1.2 GB')
  await section(s).getByLabel('Storage limit').selectOption('2')
  await expect(section(s)).toContainText('Preview copies 0 MB, rendered parts 0 MB')
  expect(await stored(page)).toEqual({ files: {}, records: [] })
})

test('[PRF-03] both remove buttons ask first, work with the keyboard, and free the space while the project uses the files', async ({ studio: s, page }) => {
  test.setTimeout(90_000)
  await watchVideos(page)
  await s.start('numbers.mp4')
  await makeCopy(s, 'numbers.mp4')
  await expectVideos(page, 540)
  await renderAll(s, 1)
  await settings(s)
  for (const [name, left] of [['Remove preview copies', ['render']], ['Remove rendered parts', []]] as const) {
    const button = s.button(name, section(s)), cancel = s.button('Cancel', section(s))
    await button.focus()
    await page.keyboard.press('Enter')
    await expect(section(s).getByRole('alert')).toContainText('Your originals and projects stay.')
    await expect(cancel).toBeFocused()
    await page.keyboard.press('Enter')
    await expect(button).toBeFocused()
    await expect(section(s).getByRole('alert')).toHaveCount(0)
    await page.keyboard.press('Enter')
    await page.keyboard.press('Shift+Tab')
    await page.keyboard.press('Enter')
    await expect(button).toBeFocused()
    await expect.poll(async () => (await stored(page)).records.map(({ kind }) => kind)).toEqual(left)
    expect(Object.keys((await stored(page)).files)).toHaveLength(left.length)
  }
  await expect(section(s)).toContainText('Preview copies 0 MB, rendered parts 0 MB')
  await page.keyboard.press('Escape')
  await expectVideos(page, 720)
  await s.expectPixel(0.06, 0.7, [200, 60, 40])
  await expect(copyButton(s, 'numbers.mp4', 'Make')).toBeAttached()
  await expect(renderedLines(s)).toHaveCount(0)
})

for (const [raw, line] of [
  ['ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (Subzero) (0x0000C0DE)), SwiftShader driver)', 'Video is drawn by the processor. Turn on graphics acceleration for smooth playback.'],
  ['ANGLE (NVIDIA, NVIDIA GeForce RTX 3060 (0x00002504) Direct3D11 vs_5_0 ps_5_0, D3D11)', 'Video is drawn by NVIDIA GeForce RTX 3060'],
  ['WebKit WebGL', undefined],
] as const)
  test('[PRF-04] the settings name what draws the video: ' + (line ?? 'nothing where the name is hidden'), async ({ studio: s, page }) => {
    await page.addInitScript((raw) => {
      const read = WebGL2RenderingContext.prototype.getParameter
      WebGL2RenderingContext.prototype.getParameter = function (name) { return name === 0x9246 ? raw : read.call(this, name) }
    }, raw)
    await s.open()
    await settings(s)
    if (line) await expect(section(s).getByText(/^Video is drawn by/)).toHaveText(line)
    else await expect(section(s)).not.toContainText('Video is drawn by')
  })

test('[PRF-05] without private storage the settings are off and say why', async ({ studio: s, page }) => {
  await page.addInitScript(() => Object.defineProperty(StorageManager.prototype, 'getDirectory', { value: undefined }))
  await s.open()
  await settings(s)
  await expect(section(s)).toContainText('This browser cannot store working copies.')
  for (const control of [section(s).getByRole('combobox', { name: 'Preview copies' }), section(s).getByLabel('Storage limit'), s.button('Remove preview copies', section(s)), s.button('Remove rendered parts', section(s))]) {
    await expect(control).toBeDisabled()
    await expect(control).toHaveAttribute('title', 'This browser cannot store working copies.')
  }
  await page.keyboard.press('Escape')
  await s.click('Smooth playback')
  const popover = s.dialog('Smooth playback')
  await expect(popover).toContainText('This browser cannot store working copies.')
  await expect(s.button('Render the timeline', popover)).toBeDisabled()
})

test('[PRF-06] at 390 px the controls fit and can be used', async ({ studio: s, page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await s.open()
  await s.click('Smooth playback')
  const popover = s.dialog('Smooth playback')
  await expect(popover).toBeVisible()
  const box = (await popover.boundingBox())!
  expect(box.x).toBeGreaterThanOrEqual(0)
  expect(box.x + box.width).toBeLessThanOrEqual(390)
  await expect(s.button('Render the timeline', popover)).toBeInViewport({ ratio: 1 })
  await page.keyboard.press('Escape')
  await settings(s)
  await section(s).getByLabel('Storage limit').selectOption('20')
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390)
  await page.keyboard.press('Escape')
  await page.getByLabel('Import footage and music').setInputFiles([fixture('numbers.mp4')])
  await s.idle()
  await s.button('Media', page.locator('.mobiletabs')).click()
  await makeCopy(s, 'numbers.mp4')
  expect(await copyButton(s, 'numbers.mp4', 'Remove').evaluate((one) => getComputedStyle(one).opacity)).toBe('1')
})
