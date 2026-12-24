import { test, expect, fixture, type Draft, type RGB, type Studio } from '../studio'

const shot = (d: Draft) => d.segments[0]
const visual = (d: Draft) => d.segments[0].visual ?? {}
const background: RGB = [17, 17, 17]
const red: RGB = [254, 0, 0], green: RGB = [0, 255, 0], blue: RGB = [0, 0, 254], yellow: RGB = [255, 255, 0]
const near = (value: number, places = 3) => Math.round(value * 10 ** places) / 10 ** places

async function commit(s: Studio, label: string, value: string) {
  const field = s.page.locator('.right').getByLabel(label, { exact: true })
  await field.fill(value)
  await field.press('Enter')
}

for (const tool of [['TAB-01', 'Clip', '.shotPanel'], ['TAB-02', 'Audio', '.audio-panel'], ['TAB-03', 'Text', '.title-panel'], ['TAB-04', 'Beat Cut', '.analysis']] as const)
  test(`[${tool[0]}] ${tool[1]} tab shows its tools`, async ({ studio: s, page }) => {
    await s.start('quad.png')
    await s.tool(tool[1] === 'Clip' ? 'Audio' : 'Clip')
    await s.tool(tool[1])
    await expect(page.locator(tool[2])).toBeVisible()
    await expect(s.button(tool[1], page.locator('.edit-tabs'))).toHaveAttribute('aria-pressed', 'true')
  })

test('[CLIP-01] Duplicate shot inserts a copy after the shot', async ({ studio: s, page }) => {
  await s.start('clip.mp4', 'quad.png')
  await s.seek(1)
  await s.edits((d) => d.segments.map((x: Draft) => [x.start, x.end, x.clipId === d.clips[0].id]),
    () => page.getByTitle('Duplicate shot').click(), [[0, 3, true], [3, 6, true], [6, 11, false]])
})

test('[CLIP-02] Lock shot blocks editing until it is unlocked', async ({ studio: s, page }) => {
  await s.start('clip.mp4')
  await s.edits((d) => shot(d).locked, () => page.locator('.shotTitle').getByTitle('Lock shot').click(), true)
  await expect(page.getByText('Unlock the shot or track to edit it.')).toBeVisible()
  await expect(page.getByLabel('Length (s)')).toBeDisabled()
  await page.locator('.shotTitle').getByTitle('Unlock shot').click()
  await s.expectDraft((d) => shot(d).locked, false)
  await expect(page.getByLabel('Length (s)')).toBeEnabled()
})

test('[CLIP-03] At (s) moves an overlay and clamps below zero', async ({ studio: s }) => {
  await s.start('clip.mp4', 'quad.png')
  await s.click('Add overlay · quad.png')
  const at = (d: Draft) => [near(d.overlays[0].start), near(d.overlays[0].end)]
  await s.edits(at, () => commit(s, 'At (s)', '2.5'), [2.5, 7.5])
  await commit(s, 'At (s)', '-4')
  await s.expectDraft(at, [0, 5])
  await commit(s, 'At (s)', '')
  await s.saved()
  expect(at(await s.draft())).toEqual([0, 5])
  await commit(s, 'At (s)', '86400')
  await s.expectDraft(at, [86400, 86405])
})

test('[CLIP-04] Source in changes which frames are shown, within the source', async ({ studio: s }) => {
  await s.start('clip.mp4')
  // The white bar is at x = 200 px per second, so the picture proves the source time.
  await s.edits((d) => shot(d).offset, () => commit(s, 'Source in', '1.5'), 1.5)
  await s.expectPixel(310 / 640, 320 / 360, [255, 255, 255], 20)
  await commit(s, 'Source in', '99')
  await s.expectDraft((d) => near(shot(d).offset, 2), 2.99)
  await commit(s, 'Source in', '-1')
  await s.expectDraft((d) => shot(d).offset, 0)
  await commit(s, 'Source in', '')
  await s.saved()
  expect(shot(await s.draft()).offset).toBe(0)
})

test('[CLIP-05] Length changes the shot and shifts later shots', async ({ studio: s }) => {
  await s.start('clip.mp4', 'quad.png')
  const times = (d: Draft) => d.segments.map((x: Draft) => [near(x.start), near(x.end)])
  await s.edits(times, () => commit(s, 'Length (s)', '1.5'), [[0, 1.5], [1.5, 6.5]])
  await commit(s, 'Length (s)', '0')
  await s.expectDraft(times, [[0, 0.06], [0.06, 5.06]])
  await commit(s, 'Length (s)', '')
  await s.saved()
  expect(times(await s.draft())).toEqual([[0, 0.06], [0.06, 5.06]])
  await commit(s, 'Length (s)', '86401')
  await s.expectDraft(times, [[0, 86400], [86400, 86405]])
})

test('[CLIP-06] Speed changes the shot length and playback rate at every setting', async ({ studio: s, page }) => {
  await s.start('clip.mp4')
  const speed = page.getByLabel('Speed')
  await s.edits((d) => [shot(d).speed ?? 1, near(shot(d).end)], () => speed.selectOption('2'), [2, 1.5])
  await s.seek(1)
  await s.expectPixel(410 / 640, 320 / 360, [255, 255, 255], 20)
  for (const value of [0.25, 0.5, 0.75, 1, 1.25, 1.5, 3, 4, 8]) {
    await speed.selectOption(String(value))
    await s.expectDraft((d) => [shot(d).speed, near(shot(d).end)], [value, near(3 / value)])
  }
})

for (const [id, name, expected] of [['CLIP-07', 'Trim start', [1, 0, 2]], ['CLIP-08', 'Trim end', [0, 0, 1]]] as const)
  test(`[${id}] ${name} cuts the shot at the playhead`, async ({ studio: s }) => {
    await s.start('clip.mp4')
    await s.click(name)
    await expect(s.notice).toContainText('Move the playhead inside the selected shot')
    await s.seek(1)
    await s.edits((d) => [near(shot(d).offset, 1), shot(d).start, near(shot(d).end, 1)], () => s.click(name), expected)
  })

test('[CLIP-09][CLIP-10] Send back and Bring forward change the drawing order', async ({ studio: s, page }) => {
  await s.start('clip.mp4', 'quad.png', 'brown.png')
  await s.click('Add overlay · quad.png')
  await s.click('Add overlay · brown.png')
  const order = (d: Draft) => d.tracks.flatMap((t: Draft) => d.overlays.filter((o: Draft) => o.track === t.id))
    .map((o: Draft) => d.clips.find((c: Draft) => c.id === o.clipId).name)
  await s.expectPixel(0.7, 0.68, [128, 64, 32])
  await expect(s.button('Bring forward')).toBeDisabled()
  await s.edits(order, () => s.click('Send back'), ['brown.png', 'quad.png'])
  await s.expectPixel(0.7, 0.68, red)
  await s.lane('overlays').filter({ hasText: 'brown.png' }).click()
  await expect(s.button('Send back')).toBeDisabled()
  await s.click('Bring forward')
  await s.expectDraft(order, ['quad.png', 'brown.png'])
  await expect(page.locator('.lane.overlays')).toHaveCount(2)
})

test('[CLIP-11][CLIP-12] each transition changes the picture at the cut, for the chosen duration', async ({ studio: s, page }) => {
  await s.start('quad.png', 'brown.png')
  await s.shots.nth(1).click()
  const second = (d: Draft) => d.segments[1]
  const select = page.getByLabel('Transition in')
  await expect(select).toHaveValue('')
  await s.edits((d) => second(d).transition, () => select.selectOption('dissolve'), 'dissolve')
  const duration = page.locator('.right').getByLabel('Duration (s)')
  await s.edits((d) => second(d).transitionDuration, () => commit(s, 'Duration (s)', '2'), 2)
  await s.seek(6)
  await s.expectPixel(0.25, 0.25, [191, 32, 16], 14) // Half quad red, half brown.
  const pictures = new Set([await s.picture()])
  for (const value of ['dip', 'flash', 'wipe-left', 'wipe-right', 'cut']) {
    await select.selectOption(value)
    await s.expectDraft((d) => second(d).transition, value)
    await expect.poll(async () => pictures.has(await s.picture())).toBe(false)
    pictures.add(await s.picture())
  }
  await expect(duration).toHaveCount(0)
  await select.selectOption('dissolve')
  for (const [typed, saved] of [['0', 0.05], ['9', 4], ['', 4]] as const) {
    await commit(s, 'Duration (s)', typed)
    await s.expectDraft((d) => second(d).transitionDuration, saved)
  }
  await select.selectOption('')
  await s.expectDraft((d) => second(d).transition, null)
})

test('[CLIP-13] Preview transition plays across the cut and stops', async ({ studio: s, page }) => {
  await s.start('clip.mp4', 'quad.png')
  await s.shots.nth(1).click()
  await s.click('Preview transition')
  await expect(page.getByTitle('Pause (Space)')).toBeVisible()
  await expect(page.getByTitle('Play (Space)')).toBeVisible({ timeout: 6000 })
  await s.expectTime(3.71, 0.07)
})

for (const layer of [false, true])
  test(`[CLIP-14] Remove deletes the selected ${layer ? 'overlay' : 'shot'}`, async ({ studio: s }) => {
    await s.start('clip.mp4', 'quad.png')
    if (layer) await s.click('Add overlay · quad.png')
    await s.edits((d) => [d.segments.length, d.overlays?.length ?? 0], () => s.click(layer ? 'Remove overlay' : 'Remove shot'), layer ? [2, 0] : [1, 0])
  })

test.describe('transform', () => {
  test('[VIS-01] Rotate 90 degrees turns the picture clockwise and wraps', async ({ studio: s }) => {
    await s.start('quad.png')
    await s.edits((d) => visual(d).rotation, () => s.click('Rotate 90 degrees'), 90)
    await s.expectPixel(0.55, 0.4, red)
    for (const angle of [180, -90, 0]) {
      await s.click('Rotate 90 degrees')
      await s.expectDraft((d) => visual(d).rotation, angle)
    }
  })

  test('[VIS-02] Reset visual settings clears every change', async ({ studio: s, page }) => {
    await s.start('quad.png')
    await page.getByLabel('Flip horizontally').click()
    await commit(s, 'Scale (%)', '50')
    await s.edits((d) => visual(d), () => s.click('Reset visual settings'), {})
    await s.expectPixel(0.1, 0.1, red)
  })

  const fields: [string, string, string, number, number, string, number, [number, number, RGB]][] = [
    // id, label, stored key, min, max, typed value, stored value, a pixel that proves it
    ['VIS-03', 'Position X (%)', 'x', -100, 100, '25', 0.25, [0.1, 0.1, background]],
    ['VIS-04', 'Position Y (%)', 'y', -100, 100, '25', 0.25, [0.1, 0.1, background]],
    ['VIS-05', 'Rotation (°)', 'rotation', -180, 180, '90', 90, [0.55, 0.4, red]],
    ['VIS-06', 'Scale (%)', 'scaleX', 10, 400, '50', 0.5, [0.1, 0.1, background]],
    ['VIS-07', 'Width (%)', 'scaleX', 10, 400, '50', 0.5, [0.1, 0.4, background]],
    ['VIS-08', 'Height (%)', 'scaleY', 10, 400, '50', 0.5, [0.4, 0.1, background]],
  ]
  for (const [id, label, key, min, max, typed, stored, pixel] of fields)
    test(`[${id}] ${label} applies, clamps to ${min}..${max} and ignores an empty value`, async ({ studio: s, page }) => {
      await s.start('quad.png')
      if (id === 'VIS-07' || id === 'VIS-08') await page.getByLabel('Uniform scale').uncheck()
      await s.edits((d) => visual(d)[key], () => commit(s, label, typed), stored)
      await s.expectPixel(...pixel)
      const unit = key === 'rotation' ? 1 : 100
      for (const [value, limit] of [[min - 1, min], [max + 1, max]]) {
        await commit(s, label, String(value))
        await s.expectDraft((d) => near(visual(d)[key]), limit / unit)
      }
      await commit(s, label, '')
      await s.saved()
      expect(near(visual(await s.draft())[key])).toBe(max / unit)
      await expect(page.getByLabel(label, { exact: true })).toHaveValue(String(max))
    })

  test('[VIS-09] Uniform scale switches between one and two scale fields', async ({ studio: s, page }) => {
    await s.start('quad.png')
    await s.edits((d) => visual(d).linkScale, () => page.getByLabel('Uniform scale').uncheck(), false)
    await expect(page.getByLabel('Width (%)')).toBeVisible()
    await expect(page.getByLabel('Scale (%)', { exact: true })).toHaveCount(0)
    await commit(s, 'Width (%)', '50')
    await page.getByLabel('Uniform scale').check()
    await commit(s, 'Scale (%)', '25')
    await s.expectDraft((d) => [visual(d).scaleX, visual(d).scaleY], [0.25, 0.5])
  })

  for (const [id, name, axis, value] of [
    ['VIS-10', 'left', 'x', -0.25], ['VIS-11', 'horizontal center', 'x', 0], ['VIS-12', 'right', 'x', 0.25],
    ['VIS-13', 'top', 'y', -0.25], ['VIS-14', 'vertical center', 'y', 0], ['VIS-15', 'bottom', 'y', 0.25],
  ] as const)
    test(`[${id}] Align ${name} moves a half size picture to that edge`, async ({ studio: s }) => {
      await s.start('quad.png')
      await commit(s, 'Scale (%)', '50')
      await commit(s, 'Position X (%)', '7')
      await commit(s, 'Position Y (%)', '7')
      await s.expectDraft((d) => visual(d).y, 0.07)
      await s.edits((d) => near(visual(d)[axis]), () => s.click('Align ' + name), value)
      const edge = { left: [0.02, 0.4, red], right: [0.98, 0.4, green], top: [0.4, 0.02, red], bottom: [0.4, 0.98, blue] }[name as string]
      if (edge) await s.expectPixel(...(edge as [number, number, RGB]))
    })

  test('[VIS-16] Opacity fades to the background, in one undo step when dragged', async ({ studio: s, page }) => {
    await s.start('quad.png')
    const slider = page.locator('.right').getByLabel('Opacity', { exact: true })
    await s.edits((d) => visual(d).opacity, () => slider.press('Home'), 0)
    await s.expectPixel(0.1, 0.1, background)
    await slider.press('End')
    await s.expectPixel(0.1, 0.1, red)
    const width = (await slider.boundingBox())!.width
    await s.saved()
    await s.drag(slider, -width / 2, 0, { x: width - 8, y: 8 })
    await expect.poll(async () => Math.abs(visual(await s.draft()).opacity - 0.5)).toBeLessThan(0.08)
    await page.getByTitle('Undo (Ctrl+Z)').click()
    await s.expectDraft((d) => visual(d).opacity, 1)
  })

  test('[VIS-17] each blend mode mixes an overlay with the video correctly', async ({ studio: s, page }) => {
    await s.start('brown.png')
    await s.import('folder/shot 10.png')
    const base = await s.pixel(0.5, 0.5)
    await s.seek(0.5)
    await s.click('Add overlay · shot 10.png')
    const [x, y] = [0.77, 0.76]
    await expect.poll(() => s.pixel(x, y)).not.toEqual(base)
    const top = await s.pixel(x, y)
    const soft = (b: number, t: number) => t <= 0.5 ? b - (1 - 2 * t) * b * (1 - b)
      : b + (2 * t - 1) * ((b <= 0.25 ? ((16 * b - 12) * b + 4) * b : Math.sqrt(b)) - b)
    const modes: Record<string, (b: number, t: number) => number> = {
      lighten: Math.max, darken: Math.min, multiply: (b, t) => b * t, screen: (b, t) => b + t - b * t,
      difference: (b, t) => Math.abs(b - t), overlay: (b, t) => b <= 0.5 ? 2 * b * t : 1 - 2 * (1 - b) * (1 - t), 'soft-light': soft,
    }
    const select = page.getByLabel('Blend mode')
    await s.edits((d) => d.overlays[0].visual.blendMode, () => select.selectOption('multiply'), 'multiply')
    for (const [mode, mix] of Object.entries(modes)) {
      await select.selectOption(mode)
      await s.expectPixel(x, y, base.map((b, i) => Math.round(255 * mix(b / 255, top[i] / 255))) as RGB, 6)
    }
    await select.selectOption('normal')
    await s.expectPixel(x, y, top)
  })

  const tracks = [
    ['position', 'Position X (%)', 'x', '40', 0.4, 'VIS-19', 'VIS-20', 'VIS-21'],
    ['scale', 'Scale (%)', 'scaleX', '50', 0.5, 'VIS-22', 'VIS-23', 'VIS-24'],
    ['rotation', 'Rotation (°)', 'rotation', '90', 90, 'VIS-25', 'VIS-26', 'VIS-27'],
    ['opacity', 'Opacity', 'opacity', '', 0, 'VIS-28', 'VIS-29', 'VIS-30'],
  ] as const
  for (const [name, label, key, typed, stored, previous, toggle, next] of tracks)
    test(`[VIS-18][${previous}][${toggle}][${next}] ${name} keyframes animate, navigate and can be removed`, async ({ studio: s, page }) => {
      await s.start('quad.png')
      await s.section('Keyframes')
      await s.edits((d) => (shot(d).visualKeyframes ?? []).length, () => s.click(`Add ${name} keyframe`), 1)
      const start = (await s.draft()).segments[0].visualKeyframes[0][key]
      await s.seek(2)
      if (name === 'opacity') await page.locator('.right').getByLabel(label, { exact: true }).press('Home')
      else await commit(s, label, typed)
      await s.expectDraft((d) => shot(d).visualKeyframes.map((k: Draft) => k[key]), [start, stored])
      await s.seek(1)
      const shown = await page.locator('.right').getByLabel(label, { exact: true }).inputValue()
      const percent = name === 'rotation' ? 1 : 100
      expect(Math.abs(Number(shown) - ((start + stored) / 2) * percent)).toBeLessThan(2)
      await s.click(`Next ${name} keyframe`)
      await s.expectTime(2, 0.06)
      await expect(s.button(`Next ${name} keyframe`)).toBeDisabled()
      await s.click(`Previous ${name} keyframe`)
      await s.expectTime(0)
      await expect(s.button(`Previous ${name} keyframe`)).toBeDisabled()
      await s.click(`Remove ${name} keyframe`)
      await s.expectDraft((d) => shot(d).visualKeyframes.length, 1)
      await expect(page.locator('.shotKey')).toHaveCount(1)
    })

  test('[VIS-31] Framing fits or fills a canvas of another shape', async ({ studio: s, page }) => {
    await s.start('quad.png')
    await page.getByLabel('Canvas aspect ratio').selectOption('1:1')
    await page.getByLabel('Framing').selectOption('fill')
    await s.expectPixel(0.25, 0.05, red)
    await s.edits((d) => visual(d).fit, () => page.getByLabel('Framing').selectOption('fit'), 'fit')
    await s.expectPixel(0.25, 0.05, background)
  })

  for (const [id, name, key, color] of [['VIS-32', 'Flip horizontally', 'mirrorX', green], ['VIS-33', 'Flip vertically', 'mirrorY', blue]] as const)
    test(`[${id}] ${name} mirrors the picture and back`, async ({ studio: s, page }) => {
      await s.start('quad.png')
      await s.edits((d) => visual(d)[key], () => page.getByLabel(name).click(), true)
      await s.expectPixel(0.25, 0.25, color)
      await page.getByLabel(name).click()
      await s.expectPixel(0.25, 0.25, red)
      await expect(page.getByLabel(name)).toHaveAttribute('aria-pressed', 'false')
    })

  for (const [id, name, x, y, color] of [
    ['VIS-35', 'Left', 0.25, 0.25, green], ['VIS-36', 'Top', 0.25, 0.25, blue],
    ['VIS-37', 'Right', 0.75, 0.25, red], ['VIS-38', 'Bottom', 0.25, 0.75, red],
  ] as const)
    test(`[VIS-34][${id}] Crop ${name} removes that side, up to 90%`, async ({ studio: s, page }) => {
      await s.start('quad.png')
      await page.getByLabel('Framing').selectOption('fill')
      await s.section('Crop')
      const key = 'crop' + name
      await s.edits((d) => visual(d)[key], () => commit(s, name + ' (%)', '50'), 0.5)
      await s.expectPixel(x, y, color)
      for (const [typed, saved] of [['95', 0.9], ['-3', 0], ['', 0]] as const) {
        await commit(s, name + ' (%)', typed)
        await s.expectDraft((d) => near(visual(d)[key]), saved)
      }
    })
})

test.describe('color', () => {
  test('[VIS-39][VIS-40] filters open and can be searched', async ({ studio: s, page }) => {
    await s.start('brown.png')
    await s.section('Color')
    const looks = page.locator('.color-filter-grid button')
    await expect(looks).toHaveCount(8)
    await page.getByLabel('Search filters').fill('SILVER')
    await expect(looks).toHaveText(['Soft Silver'])
    await page.getByLabel('Search filters').fill('zzz')
    await expect(page.getByText('No matching filters')).toBeVisible()
    await s.section('Color')
    await expect(page.getByLabel('Search filters')).toBeHidden()
  })

  for (const [id, name, looks] of [
    ['VIS-41', 'All', 8], ['VIS-42', 'Natural', 3], ['VIS-43', 'Film', 3], ['VIS-44', 'Black & white', 2],
  ] as const)
    test(`[${id}] ${name} category lists ${looks} filters`, async ({ studio: s, page }) => {
      await s.start('brown.png')
      await s.section('Color')
      const group = page.getByRole('group', { name: 'Filter categories' })
      await group.getByRole('button', { name: name === 'All' ? 'Film' : 'All', exact: true }).click()
      await group.getByRole('button', { name, exact: true }).click()
      await expect(page.locator('.color-filter-grid button')).toHaveCount(looks)
    })

  test('[VIS-45] Filter intensity blends between the original and the full filter', async ({ studio: s, page }) => {
    await s.start('brown.png')
    const original = await s.pixel(0.5, 0.5)
    await s.section('Color')
    await s.click('Monochrome')
    await expect.poll(async () => new Set(await s.pixel(0.5, 0.5)).size).toBe(1)
    const full = await s.pixel(0.5, 0.5)
    const slider = page.getByLabel('Filter intensity')
    await s.edits((d) => visual(d).filterStrength, () => slider.press('Home'), 0)
    await s.expectPixel(0.5, 0.5, original, 2)
    await slider.fill('50')
    await s.expectPixel(0.5, 0.5, original.map((v, i) => (v + full[i]) / 2) as RGB, 4)
    await slider.press('End')
    await s.expectPixel(0.5, 0.5, full, 2)
  })

  for (const [id, name, key] of [
    ['VIS-46', 'None', 'none'], ['VIS-47', 'Vivid', 'vivid'], ['VIS-48', 'Cool Daylight', 'cool'], ['VIS-49', 'Warm', 'warm'],
    ['VIS-50', 'Faded Film', 'faded'], ['VIS-51', 'Amber Print', 'amber'], ['VIS-52', 'Monochrome', 'mono'], ['VIS-53', 'Soft Silver', 'silver'],
  ] as const)
    test(`[${id}] ${name} filter changes the picture`, async ({ studio: s }) => {
      await s.start('brown.png')
      const original = await s.pixel(0.5, 0.5)
      await s.section('Color')
      if (key === 'none') {
        await s.click('Warm')
        await expect.poll(() => s.pixel(0.5, 0.5)).not.toEqual(original)
      }
      await s.edits((d) => visual(d).filter, () => s.click(name), key)
      if (key === 'none') await s.expectPixel(0.5, 0.5, original, 1)
      else await expect.poll(() => s.pixel(0.5, 0.5)).not.toEqual(original)
      await expect(s.button(name)).toHaveAttribute('aria-pressed', 'true')
    })

  // Brown is 128,64,32. The expected colours follow from what each control means.
  const sliders: [string, string, string, number, number, (p: RGB) => boolean, (p: RGB) => boolean][] = [
    ['VIS-54', 'Brightness', 'brightness', 0, 2, (p) => Math.max(...p) < 3, (p) => p[0] > 245 && Math.abs(p[1] - 128) < 8],
    ['VIS-55', 'Exposure', 'exposure', -2, 2, (p) => Math.abs(p[0] - 32) < 5, (p) => p[0] > 245 && p[1] > 245],
    ['VIS-56', 'Contrast', 'contrast', 0, 2, (p) => p.every((v) => Math.abs(v - 127) < 4), (p) => Math.abs(p[0] - 128) < 5 && p[1] < 5],
    ['VIS-57', 'Saturation', 'saturation', 0, 2, (p) => Math.max(...p) - Math.min(...p) < 4, (p) => p[0] - p[2] > 150],
    ['VIS-58', 'Hue', 'hue', -180, 180, (p) => p[2] > p[0], (p) => p[2] > p[0]],
  ]
  for (const [id, label, key, min, max, atMin, atMax] of sliders)
    test(`[${id}] ${label} works at both ends of its range`, async ({ studio: s, page }) => {
      await s.start('brown.png')
      await s.section('Color')
      const slider = page.locator('.right').getByLabel(label, { exact: true })
      await s.edits((d) => visual(d)[key], () => slider.press('Home'), min)
      await expect.poll(async () => atMin(await s.pixel(0.5, 0.5))).toBe(true)
      await s.edits((d) => visual(d)[key], () => slider.press('End'), max)
      await expect.poll(async () => atMax(await s.pixel(0.5, 0.5))).toBe(true)
    })
})

test.describe('canvas background', () => {
  const corner = (s: Studio) => s.pixel(0.1, 0.1)
  test.beforeEach(async ({ studio: s }) => {
    await s.start('quad.png', 'brown.png')
    await commit(s, 'Scale (%)', '50')
    await s.expectPixel(0.1, 0.1, background)
  })

  test('[FILL-01][FILL-02] solid color fills the space around the picture', async ({ studio: s, page }) => {
    await s.edits((d) => d.background, () => page.getByLabel('Canvas color').fill('#00ff80'), '#00ff80')
    await s.expectPixel(0.1, 0.1, [0, 255, 128])
    const fill = page.getByLabel('Canvas background fill')
    await s.edits((d) => d.canvasFill?.mode, () => fill.selectOption('pattern'), 'pattern')
    await fill.selectOption('solid')
    await s.expectPixel(0.1, 0.1, [0, 255, 128])
  })

  test('[FILL-01][FILL-03] blur uses the clip, and its strength changes the result', async ({ studio: s, page }) => {
    await page.getByLabel('Canvas background fill').selectOption('blur')
    await expect.poll(async () => (await corner(s))[0]).toBeGreaterThan(60)
    const strength = page.getByLabel('Blur strength')
    await s.edits((d) => d.canvasFill.strength, () => strength.press('Home'), 1)
    const sharp = await s.picture()
    await strength.press('End')
    await s.expectDraft((d) => d.canvasFill.strength, 100)
    await expect.poll(() => s.picture()).not.toBe(sharp)
  })

  test('[FILL-01][FILL-04][FILL-05] an image from the bin or a file becomes the background', async ({ studio: s, page }) => {
    await page.getByLabel('Canvas background fill').selectOption('image')
    await page.getByLabel('Media bin image').selectOption({ label: 'brown.png' })
    await s.expectPixel(0.1, 0.1, [128, 64, 32])
    await s.expectDraft((d) => d.canvasFill.name, 'brown.png')
    const choose = async (file: string) => {
      const [chooser] = await Promise.all([page.waitForEvent('filechooser'), s.click('Choose image file')])
      await chooser.setFiles(fixture(file))
    }
    await choose('folder/shot 10.png')
    await s.expectPixel(0.1, 0.1, [32, 192, 192])
    await choose('corrupt.mp4')
    await expect(page.getByRole('alert')).toHaveText('Could not read this image. Try a PNG or JPEG.')
    await s.expectPixel(0.1, 0.1, [32, 192, 192])
  })

  test('[FILL-01][FILL-06] each pattern draws a different background', async ({ studio: s, page }) => {
    await page.getByLabel('Canvas background fill').selectOption('pattern')
    const pictures = new Set<number>()
    for (const pattern of ['checker', 'stripes', 'dots']) {
      await page.getByLabel('Pattern', { exact: true }).selectOption(pattern)
      await s.expectDraft((d) => d.canvasFill.pattern, pattern)
      await expect.poll(async () => pictures.has(await s.picture())).toBe(false)
      pictures.add(await s.picture())
    }
    expect(pictures.size).toBe(3)
  })
})
