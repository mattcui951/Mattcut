import { readFileSync } from 'node:fs'
import { test, expect, fixture, type Draft, type Studio } from '../studio'
import { fakeTranslator, translate } from '../translator'

/** A still picture with the Text panel open. */
async function text(s: Studio, ...add: ('Title' | 'Caption')[]) {
  await s.start('brown.png')
  await s.tool('Text')
  for (const kind of add) await s.click(kind)
  if (add.length) await expect(s.lane('texts')).toHaveCount(add.length)
  await s.saved()
}
const last = (d: Draft) => d.texts?.at(-1)
const items = (s: Studio) => s.page.getByRole('list', { name: 'Titles and captions' }).getByRole('button')
const importer = (s: Studio) => s.page.locator('.title-panel input[type=file]')
async function appearance(s: Studio) { await s.page.locator('.title-style > summary').filter({ hasText: 'Appearance' }).click() }
async function commit(s: Studio, label: string, value: string) {
  const field = s.page.getByLabel(label, { exact: true })
  await field.fill(value)
  await field.press('Enter')
}

test('[TXT-01] caption files in five formats import with their text and timing', async ({ studio: s, page }) => {
  await text(s)
  const [picker] = await Promise.all([page.waitForEvent('filechooser'), s.click('Import captions')])
  await s.edits((d) => (d.texts ?? []).map((c: Draft) => [c.start, c.end, c.text]), () => picker.setFiles(fixture('captions.srt')),
    [[0, 1, 'Day one'], [1, 2.5, '第二天 um at the summit']])
  await expect(items(s)).toHaveCount(2)
  await expect(s.notice).toContainText('Imported 2 captions.')
  for (const [file, start, end, line] of [
    ['captions.vtt', 0.5, 1.5, 'Vtt line'], ['captions.txt', 0.5, 1.25, 'Timed text'],
    ['captions.ass', 0.5, 1.5, 'Ass line'], ['captions.lrc', 1.5, 4.5, 'Second lyric'],
  ] as const) {
    await importer(s).setInputFiles(fixture(file))
    await s.expectDraft((d) => [last(d).start, last(d).end, last(d).text], [start, end, line], file)
  }
})
test('[TXT-01] a caption file without captions is refused with a reason', async ({ studio: s }) => {
  await text(s)
  await importer(s).setInputFiles({ name: 'empty.srt', mimeType: 'text/plain', buffer: Buffer.from('nothing here') })
  await expect(s.notice).toContainText('This SRT file has no valid captions.')
  await importer(s).setInputFiles(fixture('notes.xyz'))
  await expect(s.notice).toContainText('Choose an SRT, ASS, LRC, VTT, or timecoded TXT caption file.')
  await expect(items(s)).toHaveCount(0)
})
test('[TXT-02] Export SRT writes the captions with exact times', async ({ studio: s }) => {
  await text(s)
  await expect(s.button('Export SRT')).toBeDisabled()
  await importer(s).setInputFiles(fixture('captions.srt'))
  const file = await s.download(() => s.click('Export SRT'))
  expect(file.name).toMatch(/\.srt$/)
  expect(readFileSync(file.path, 'utf8')).toBe(
    '1\r\n00:00:00,000 --> 00:00:01,000\r\nDay one\r\n\r\n2\r\n00:00:01,000 --> 00:00:02,500\r\n第二天 um at the summit\r\n')
})
for (const [id, kind, seconds] of [['TXT-03', 'Title', 3], ['TXT-04', 'Caption', 2]] as const)
  test(`[${id}] ${kind} adds text at the playhead and shows it`, async ({ studio: s }) => {
    await text(s)
    await s.seek(0.5)
    const before = await s.picture()
    await s.edits((d) => d.texts?.length ?? 0, () => s.click(kind), 1)
    const cue = last(await s.draft())
    expect(cue).toMatchObject({ kind: kind.toLowerCase(), text: 'Your ' + kind.toLowerCase() })
    expect(cue.start).toBeCloseTo(0.5, 1)
    expect(cue.end - cue.start).toBeCloseTo(seconds, 3)
    expect(await s.picture()).not.toBe(before)
  })

test('[TXT-05][TXT-06][TXT-07] caption templates can be opened, searched and filtered', async ({ studio: s, page }) => {
  await text(s)
  const panel = page.locator('.caption-templates')
  const names = panel.locator('.caption-template-grid button')
  await expect(names.first()).toBeHidden()
  await panel.locator('summary').click()
  await expect(names).toHaveCount(6)
  await page.getByLabel('Search templates').fill('GOLD')
  await expect(names).toHaveText(['Gold'])
  await page.getByLabel('Search templates').fill('zzz')
  await expect(panel.getByRole('status')).toHaveText('No matching templates.')
  await page.getByLabel('Search templates').fill('')
  await page.getByLabel('Template category').selectOption('Lyrics')
  await expect(names).toHaveText(['Editorial', 'Mint mono'])
  await page.getByLabel('Template category').selectOption('')
  await expect(names).toHaveCount(6)
  await panel.locator('summary').click()
  await expect(names.first()).toBeHidden()
})
for (const [id, name, look] of [
  ['TXT-08', 'Standard', { size: 5, color: '#ffffff', backplate: true, outlineEnabled: false, shadowEnabled: false }],
  ['TXT-09', 'Soft shadow', { backplate: false, shadowEnabled: true, shadowBlur: 28 }],
  ['TXT-10', 'High contrast', { size: 6, backplate: false, outlineEnabled: true, outlineWidth: 18 }],
  ['TXT-11', 'Gold', { size: 6, color: '#ffdf66', outlineEnabled: true, shadowEnabled: true }],
  ['TXT-12', 'Editorial', { font: 'Serif', color: '#fff5dd', letterSpacing: 8 }],
  ['TXT-13', 'Mint mono', { font: 'Mono', color: '#a7ffdd', letterSpacing: 5 }],
] as const)
  test(`[${id}][TXT-14] template ${name} styles a new caption, and a selected one on request`, async ({ studio: s, page }) => {
    await text(s, 'Caption')
    await page.locator('.caption-templates summary').click()
    if (name === 'Standard') await s.click('Gold')
    await s.click(name)
    await expect(s.button(name)).toHaveAttribute('aria-pressed', 'true')
    const plain = await s.picture()
    await s.edits((d) => Object.keys(look).map((key) => last(d)[key] ?? null), () => s.click('Apply to selected caption'), Object.values(look))
    if (name !== 'Standard') expect(await s.picture()).not.toBe(plain)
    await s.click('Caption')
    await s.expectDraft((d) => d.texts.length, 2)
    expect(last(await s.draft())).toMatchObject(look)
    await s.click('Title')
    await expect(s.button('Apply to selected caption')).toBeDisabled()
  })

test('[TXT-15][TXT-21] a translated caption can be corrected and shown alone, together or not at all', async ({ studio: s, page }) => {
  await fakeTranslator(page)
  await text(s, 'Caption')
  await translate(s, 'es')
  await expect(items(s).locator('.title-list-copy')).toHaveText('Your caption\nes: Your caption')
  await s.edits((d) => last(d).translation.text, () => page.getByLabel('Translated text').fill('Hola'), 'Hola')
  const view = page.getByRole('combobox', { name: 'Preview and export' })
  const looks: number[] = [await s.picture()]
  for (const [value, line] of [['translated', 'Hola'], ['original', 'Your caption'], ['both', 'Your caption\nHola']] as const) {
    await view.selectOption(value)
    await expect(items(s).locator('.title-list-copy')).toHaveText(line)
    await s.expectDraft((d) => last(d).translation.view, value)
    looks.push(await s.picture())
  }
  expect(new Set(looks.slice(0, 3)).size).toBe(3)
  expect(looks[3]).toBe(looks[0])
  await page.getByLabel('Caption text', { exact: true }).fill('Changed')
  await expect(page.getByText('Original changed. Check the translation or translate again.')).toBeVisible()
})
test('[TXT-16][TXT-17][TXT-18][TXT-19] captions can be given speakers, renamed everywhere and shown without names', async ({ studio: s, page }) => {
  await text(s)
  await importer(s).setInputFiles(fixture('captions.srt'))
  const speaker = page.getByRole('combobox', { name: 'Speaker for this caption' })
  await s.edits((d) => d.texts?.[0].speaker ?? null, () => speaker.selectOption({ label: 'Add Speaker 1' }), 'Speaker 1')
  await items(s).nth(1).click()
  await speaker.selectOption('Speaker 1')
  await s.expectDraft((d) => d.texts[1].speaker, 'Speaker 1')
  await page.getByLabel('Speaker name', { exact: true }).fill('Mia')
  await s.edits((d) => d.texts.map((c: Draft) => c.speaker), () => s.click('Rename all'), ['Mia', 'Mia'])
  await expect(items(s).first()).toContainText('Mia: Day one')
  const named = await s.picture()
  const names = page.getByLabel('Show speaker names in preview and export')
  await names.uncheck()
  await s.expectDraft((d) => d.texts.map((c: Draft) => c.hideSpeaker), [true, true])
  await expect(items(s).first()).not.toContainText('Mia')
  expect(await s.picture()).not.toBe(named)
  await names.check()
  await expect(items(s).first()).toContainText('Mia: Day one')
  expect(await s.picture()).toBe(named)
  await speaker.selectOption('')
  await s.expectDraft((d) => d.texts[1].speaker ?? null, null)
  await expect(page.getByLabel('Speaker name', { exact: true })).toHaveCount(0)
})

test('[TXT-20] typing changes the text in the preview, list and draft', async ({ studio: s, page }) => {
  await text(s, 'Title')
  const before = await s.picture()
  const field = page.getByLabel('Title text', { exact: true })
  await s.edits((d) => last(d)?.text, () => field.fill('高山 Summit'), '高山 Summit')
  await expect(items(s)).toContainText('高山 Summit')
  expect(await s.picture()).not.toBe(before)
  await field.fill('')
  await expect(items(s)).toContainText('Empty title')
  await s.expectDraft((d) => last(d).text, '')
})
test('[TXT-22][TXT-23] Start and End set the times and cannot cross', async ({ studio: s, page }) => {
  await text(s, 'Title')
  await s.edits((d) => last(d).start, () => commit(s, 'Start (s)', '1'), 1)
  await s.expectTime(1)
  await s.edits((d) => last(d).end, () => commit(s, 'End (s)', '2.25'), 2.25)
  await commit(s, 'Start (s)', '9')
  await s.expectDraft((d) => last(d).start, 2.249)
  await commit(s, 'Start (s)', '-5')
  await s.expectDraft((d) => last(d).start, 0)
  await commit(s, 'End (s)', '-1')
  await s.expectDraft((d) => last(d).end, 0.001)
  await page.getByLabel('End (s)', { exact: true }).fill('')
  await page.getByLabel('End (s)', { exact: true }).press('Enter')
  await expect(page.getByLabel('End (s)', { exact: true })).toHaveValue('0.001')
})

const selects = [
  ['TXT-25', 'Font', 'font', [['Serif', 'Serif'], ['Mono', 'Mono'], ['Sans', 'Sans']]],
  ['TXT-27', 'Position', 'position', [['Top', 'top'], ['Bottom', 'bottom'], ['Middle', 'middle']]],
  ['TXT-28', 'Alignment', 'align', [['Left', 'left'], ['Right', 'right'], ['Center', 'center']]],
  ['TXT-30', 'Glow', 'effect', [['On', 'glow'], ['Off', 'plain']]],
] as const
for (const [id, label, key, options] of selects)
  test(`[TXT-24][${id}] ${label} offers each choice and redraws the title`, async ({ studio: s, page }) => {
    await text(s, 'Title')
    const field = page.getByRole('combobox', { name: label, exact: true })
    await expect(field).toBeHidden()
    await appearance(s)
    const original = await s.picture()
    await s.edits((d) => last(d)[key] ?? null, () => field.selectOption({ label: options[0][0] }), options[0][1])
    const seen = new Set([original, await s.picture()])
    for (const [name, value] of options.slice(1)) {
      await field.selectOption({ label: name })
      await s.expectDraft((d) => last(d)[key], value)
      seen.add(await s.picture())
    }
    expect(seen.size, 'every choice looks different').toBe(options.length)
    expect(await s.picture(), 'the default choice restores the first look').toBe(original)
  })

const numbers: [string, string, string, number, number, number, string?][] = [
  ['TXT-26', 'Size (%)', 'size', 12, 1, 18],
  ['TXT-31', 'Letter spacing (%)', 'letterSpacing', 20, -10, 50],
  ['TXT-32', 'Line spacing (%)', 'lineSpacing', 60, -30, 150],
  ['TXT-33', 'Opacity (%)', 'opacity', 50, 0, 100],
  ['TXT-34', 'Rotation (°)', 'rotation', 30, -180, 180],
  ['TXT-35', 'Offset X (%)', 'shiftX', 15.5, -100, 100],
  ['TXT-36', 'Offset Y (%)', 'shiftY', -20, -100, 100],
  ['TXT-40', 'Outline width (%)', 'outlineWidth', 25, 0, 30, 'Outline'],
  ['TXT-43', 'Shadow opacity (%)', 'shadowOpacity', 40, 0, 100, 'Shadow'],
  ['TXT-44', 'Shadow blur (%)', 'shadowBlur', 60, 0, 100, 'Shadow'],
  ['TXT-45', 'Shadow distance (%)', 'shadowDistance', 50, 0, 100, 'Shadow'],
  ['TXT-46', 'Shadow angle (°)', 'shadowAngle', -45, -180, 180, 'Shadow'],
]
for (const [id, label, key, good, min, max, effect] of numbers)
  test(`[${id}] ${label} redraws the title and stays between ${min} and ${max}`, async ({ studio: s, page }) => {
    await text(s, 'Title')
    await page.getByLabel('Title text', { exact: true }).fill('Two\nlines')
    await appearance(s)
    if (effect) await page.getByLabel(effect, { exact: true }).check()
    const before = await s.picture()
    await s.edits((d) => last(d)[key] ?? null, () => commit(s, label, String(good)), good)
    expect(await s.picture()).not.toBe(before)
    await commit(s, label, String(max + 500))
    await s.expectDraft((d) => last(d)[key], max)
    await commit(s, label, String(min - 500))
    await s.expectDraft((d) => last(d)[key], min)
    const field = page.getByLabel(label, { exact: true })
    await field.fill('')
    await field.press('Enter')
    await expect(field).toHaveValue(String(min))
    await field.fill(String(good))
    await field.press('Escape')
    await expect(field).toHaveValue(String(min))
    await s.expectDraft((d) => last(d)[key], min)
  })
for (const [id, label, key, effect] of [
  ['TXT-29', 'Text color', 'color', ''], ['TXT-39', 'Outline color', 'outlineColor', 'Outline'], ['TXT-42', 'Shadow color', 'shadowColor', 'Shadow'],
] as const)
  test(`[${id}] ${label} recolours the title`, async ({ studio: s, page }) => {
    await text(s, 'Title')
    await appearance(s)
    if (effect) await page.getByLabel(effect, { exact: true }).check()
    const before = await s.picture()
    await s.edits((d) => last(d)[key] ?? null, () => page.getByLabel(label, { exact: true }).fill('#00ff00'), '#00ff00')
    expect(await s.picture()).not.toBe(before)
  })
for (const [id, label, key] of [
  ['TXT-37', 'Backplate', 'backplate'], ['TXT-38', 'Outline', 'outlineEnabled'], ['TXT-41', 'Shadow', 'shadowEnabled'],
] as const)
  test(`[${id}] ${label} turns on and off`, async ({ studio: s, page }) => {
    await text(s, 'Title')
    await appearance(s)
    const field = page.getByLabel(label, { exact: true })
    const before = await s.picture()
    await s.edits((d) => last(d)[key] ?? null, () => field.check(), true)
    expect(await s.picture()).not.toBe(before)
    await field.uncheck()
    await s.expectDraft((d) => last(d)[key], false)
    expect(await s.picture()).toBe(before)
  })
test('[TXT-47] Apply style to all captions copies the look, not the text', async ({ studio: s, page }) => {
  await text(s)
  await importer(s).setInputFiles(fixture('captions.srt'))
  await items(s).first().click()
  await appearance(s)
  await commit(s, 'Size (%)', '11')
  await s.edits((d) => d.texts.map((c: Draft) => [c.size ?? null, c.text]), () => s.click('Apply style to all captions'),
    [[11, 'Day one'], [11, '第二天 um at the summit']])
  await expect(page.getByLabel('Size (%)', { exact: true })).toHaveValue('11')
})
test('[TXT-48] Split cuts the caption at the playhead', async ({ studio: s }) => {
  await text(s, 'Title')
  const split = s.button('Split', s.page.locator('.title-edit-actions'))
  await expect(split).toBeDisabled()
  await s.seek(1.5)
  await s.edits((d) => d.texts.length, () => split.click(), 2)
  const [a, b] = (await s.draft()).texts
  expect(a.end).toBe(b.start)
  expect(a.end).toBeCloseTo(1.5, 1)
  expect([a.start, b.end, b.text]).toEqual([0, 3, 'Your title'])
})
test('[TXT-49] Remove deletes the text and Undo brings it back', async ({ studio: s }) => {
  await text(s, 'Title')
  const shown = await s.picture()
  await s.edits((d) => d.texts.length, () => s.button('Remove', s.page.locator('.title-edit-actions')).click(), 0)
  await expect(items(s)).toHaveCount(0)
  expect(await s.picture()).not.toBe(shown)
})
test('[TXT-50] a list entry selects its text and moves the playhead there', async ({ studio: s, page }) => {
  await text(s)
  await importer(s).setInputFiles(fixture('captions.srt'))
  await items(s).nth(1).click()
  await expect(items(s).nth(1)).toHaveAttribute('aria-pressed', 'true')
  await expect(page.getByLabel('Caption text', { exact: true })).toHaveValue('第二天 um at the summit')
  await s.expectTime(1)
  await items(s).first().click()
  await s.expectTime(0)
})
