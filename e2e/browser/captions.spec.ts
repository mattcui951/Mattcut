import { existsSync, readFileSync } from 'node:fs'
import { test, expect, fixture, type Draft, type Studio } from '../studio'
import { openProject, project, shot } from '../project'
import { fakeTranslator, translate } from '../translator'

const texts = (d: Draft) => (d.texts ?? []).map((c: Draft) => c.text)
const box = (s: Studio, name: string) => s.page.getByRole('combobox', { name, exact: true })
async function captions(s: Studio) {
  await s.start('brown.png')
  await s.tool('Text')
  await s.page.locator('.title-panel input[type=file]').setInputFiles(fixture('captions.srt'))
  await expect(s.lane('texts')).toHaveCount(2)
  await s.saved()
}

test.describe('Caption manager', () => {
  const manage = async (s: Studio) => {
    await s.click('Manage captions (2)')
    const dialog = s.dialog('Manage captions')
    return { dialog, rows: dialog.locator('.batch-list label'), count: dialog.locator('.batch-heading span') }
  }
  test('[CAPM-01][CAPM-02] opens and closes, also with Escape', async ({ studio: s, page }) => {
    await captions(s)
    const { dialog, rows } = await manage(s)
    await expect(rows).toHaveCount(2)
    await dialog.getByTitle('Done').click()
    await expect(dialog).toBeHidden()
    await manage(s)
    await page.keyboard.press('Escape')
    await expect(dialog).toBeHidden()
    await expect(s.lane('texts')).toHaveCount(2)
  })
  test('[CAPM-03] the review filter finds overlaps, fillers and outdated translations', async ({ studio: s, page }) => {
    await fakeTranslator(page)
    await captions(s)
    await translate(s, 'es')
    await page.getByLabel('End (s)', { exact: true }).fill('1.5')
    await page.getByLabel('End (s)', { exact: true }).press('Enter')
    await page.getByLabel('Caption text', { exact: true }).fill('Day 1')
    const { dialog, rows } = await manage(s)
    const filter = dialog.getByRole('combobox', { name: 'Review captions' })
    await expect(filter.getByRole('option')).toHaveText(
      ['All captions (2)', 'Overlapping times (2)', 'Possible English fillers (1)', 'Changed originals (1)'])
    for (const [value, lines] of [['overlaps', 2], ['fillers', 1], ['stale', 1], ['all', 2]] as const) {
      await filter.selectOption(value)
      await expect(rows).toHaveCount(lines)
    }
  })
  test('[CAPM-04] Search in switches between originals and translations', async ({ studio: s, page }) => {
    await fakeTranslator(page)
    await captions(s)
    await translate(s, 'es')
    const { dialog, rows } = await manage(s)
    await dialog.getByRole('combobox', { name: 'Search in' }).selectOption('translation')
    await expect(rows.first()).toContainText('es: Day one')
    await dialog.getByLabel('Find', { exact: true }).fill('es: ')
    await dialog.getByLabel('Replace with').fill('')
    await s.button('Replace selected', dialog).click()
    await s.expectDraft((d) => d.texts.map((c: Draft) => c.translation.text), ['Day one', '第二天 um at the summit'])
    await dialog.getByLabel('Find', { exact: true }).fill('')
    await dialog.getByRole('combobox', { name: 'Search in' }).selectOption('original')
    await expect(rows.first()).toContainText('Day one')
    await expect(rows.first()).not.toContainText('es:')
  })
  test('[CAPM-05][CAPM-06][CAPM-10] find and replace edits only matching captions', async ({ studio: s }) => {
    await captions(s)
    const { dialog, rows } = await manage(s)
    const replace = s.button('Replace selected', dialog)
    await expect(replace).toBeDisabled()
    await dialog.getByLabel('Find', { exact: true }).fill('DAY')
    await expect(dialog.getByText('No matching captions.')).toBeVisible()
    await dialog.getByLabel('Find', { exact: true }).fill('Day')
    await expect(rows).toHaveCount(1)
    await dialog.getByLabel('Replace with').fill('$& Night')
    await replace.click()
    await expect(dialog.getByRole('status')).toHaveText('Updated 1 caption.')
    await s.expectDraft(texts, ['$& Night one', '第二天 um at the summit'])
    await dialog.getByTitle('Done').click()
    await s.page.getByTitle('Undo (Ctrl+Z)').click()
    await s.expectDraft(texts, ['Day one', '第二天 um at the summit'])
  })
  test('[CAPM-07][CAPM-08][CAPM-09][CAPM-11] the selection decides which captions get the active style', async ({ studio: s, page }) => {
    await captions(s)
    await page.locator('.title-style > summary').filter({ hasText: 'Appearance' }).click()
    await page.getByLabel('Size (%)', { exact: true }).fill('9')
    await page.getByLabel('Size (%)', { exact: true }).press('Enter')
    const { dialog, rows, count } = await manage(s)
    const copy = s.button('Copy active style', dialog)
    await s.button('Clear', dialog).click()
    await expect(count).toHaveText('0 of 2 selected')
    await expect(copy).toBeDisabled()
    await s.button('Select all', dialog).click()
    await expect(count).toHaveText('2 of 2 selected')
    await rows.nth(1).getByRole('checkbox').uncheck()
    await expect(count).toHaveText('1 of 2 selected')
    await copy.click()
    await s.expectDraft((d) => d.texts.map((c: Draft) => c.size ?? null), [9, null])
    await rows.nth(1).getByRole('checkbox').check()
    await copy.click()
    await s.expectDraft((d) => d.texts.map((c: Draft) => c.size ?? null), [9, 9])
  })
  test('[CAPM-12][CAPM-13] TXT and WebVTT exports hold every caption', async ({ studio: s }) => {
    await captions(s)
    const { dialog } = await manage(s)
    const txt = await s.download(() => s.button('Export TXT', dialog).click())
    expect(readFileSync(txt.path, 'utf8')).toBe(
      '00:00:00.000 --> 00:00:01.000\tDay one\n\n00:00:01.000 --> 00:00:02.500\t第二天 um at the summit\n')
    const vtt = await s.download(() => s.button('Export WebVTT', dialog).click())
    expect(readFileSync(vtt.path, 'utf8')).toBe(
      'WEBVTT\n\n00:00:00.000 --> 00:00:01.000\nDay one\n\n00:00:01.000 --> 00:00:02.500\n第二天 um at the summit\n')
    expect([txt.name, vtt.name].map((name) => name.split('.').pop())).toEqual(['txt', 'vtt'])
  })
})

test.describe('Caption tools', () => {
  const tool = async (s: Studio, name = 'Auto captions') => {
    await s.click({ 'Auto captions': 'Auto captions', 'Identify speakers': 'Speakers', 'Translate captions': 'Translate' }[name]!)
    return s.dialog(name)
  }
  test('[AUTO-01][AUTO-04][AUTO-19][AUTO-20] the dialog explains that sound is needed and closes three ways', async ({ studio: s, page }) => {
    await s.start('brown.png')
    await s.tool('Text')
    const dialog = await tool(s)
    await expect(dialog).toContainText('Import a video with speech, add a recording in Audio, or choose a soundtrack first.')
    await s.button('Back to editor', dialog).click()
    await expect(dialog).toBeHidden()
    await tool(s)
    await s.click('Close caption tool')
    await expect(dialog).toBeHidden()
    await tool(s)
    await page.keyboard.press('Escape')
    await expect(dialog).toBeHidden()
  })
  test('[AUTO-03][AUTO-09][AUTO-10][AUTO-11][AUTO-18] Translate offers language pairs and the display (mocked language pack)', async ({ studio: s, page }) => {
    await fakeTranslator(page)
    await captions(s)
    const dialog = await tool(s, 'Translate captions')
    await expect(box(s, 'Translate from')).toHaveValue('en')
    await expect(box(s, 'Translate to')).toHaveValue('zh')
    await box(s, 'Translate from').selectOption('zh')
    await expect(box(s, 'Translate to')).toHaveValue('en')
    await box(s, 'Translate from').selectOption('fr')
    await box(s, 'Translate to').selectOption('de')
    await box(s, 'Caption display').selectOption('translated')
    await s.button('Translate captions', dialog).click()
    await expect(s.notice).toContainText('Translated 2 captions.')
    await s.expectDraft((d) => d.texts.map((c: Draft) => [c.language, c.translation]), [
      ['fr', { text: 'de: Day one', language: 'de', source: 'Day one', view: 'translated' }],
      ['fr', { text: 'de: 第二天 um at the summit', language: 'de', source: '第二天 um at the summit', view: 'translated' }],
    ])
    await page.getByTitle('Undo (Ctrl+Z)').click()
    await s.expectDraft((d) => d.texts.map((c: Draft) => c.translation ?? null), [null, null])
  })
  test('[AUTO-18] an unavailable language pair is explained and cannot be started (mocked language pack)', async ({ studio: s, page }) => {
    await fakeTranslator(page, 'unavailable')
    await captions(s)
    const dialog = await tool(s, 'Translate captions')
    await expect(s.button('Translate captions', dialog)).toBeEnabled()
    await box(s, 'Translate to').selectOption('es')
    await expect(dialog.getByRole('alert')).toContainText('This language pair is unavailable')
    await expect(s.button('Translate captions', dialog)).toBeDisabled()
  })
  test('[AUTO-18] English captions become Chinese with the bundled model', async ({ studio: s, page }) => {
    test.slow()
    await s.start('brown.png')
    await s.tool('Text')
    await s.click('Caption')
    await page.getByLabel('Caption text', { exact: true }).fill('Good morning, my friend.')
    await translate(s, 'zh')
    expect((await s.draft()).texts[0].translation.text).toMatch(/\p{Script=Han}{2}/u)
  })

  test('[AUTO-09] every spoken language has a name, in the order of the alphabet', async ({ studio: s }) => {
    await s.start('tone.wav')
    await s.tool('Text')
    await tool(s)
    const languages = await box(s, 'Spoken language').getByRole('option').evaluateAll((all) =>
      (all as HTMLOptionElement[]).filter(({ value }) => value).map(({ value, text }) => ({ value, text })))
    expect(languages).toHaveLength(99)
    expect(languages.filter(({ value, text }) => text === value || !/^[A-Z]/.test(text))).toEqual([])
    expect(languages).toContainEqual({ value: 'ba', text: 'Bashkir' })
    expect(languages).toContainEqual({ value: 'bo', text: 'Tibetan' })
    const names = languages.map(({ text }) => text)
    expect(names).toEqual([...names].sort((a, b) => a.localeCompare(b)))
  })
  test('[AUTO-05][AUTO-08] clips at 2x and 0.5x are heard at their own pitch, and their captions land where they sound (stand-in for the model)', async ({ studio: s, page }, info) => {
    // Answers with one caption for each piece of speech. Its text is the pitch that the model would hear.
    await page.addInitScript(() => {
      const Real = window.Worker
      window.Worker = new Proxy(Real, { construct(target, args: ConstructorParameters<typeof Worker>) {
        if (!String(args[0]).endsWith('/speech/recognize.js')) return new target(...args)
        const stub = {
          onmessage: undefined as ((event: { data: unknown }) => void) | undefined, terminate() {},
          postMessage({ samples, windows }: { samples: Float32Array; windows: { from: number; start: number; end: number }[] }) {
            const results = windows.map((window) => {
              const { from, start, end } = window, loud: number[] = []
              for (let i = start; i < end; i++) if (Math.abs(samples[i]) > 0.1) loud.push(i)
              const first = loud[0], last = loud.at(-1)!
              let waves = 0
              for (let i = first + 1; i <= last; i++) if (samples[i - 1] <= 0 && samples[i] > 0) waves++
              const hz = (waves * 16000) / (last - first)
              return { window, chunks: [{ text: Math.round(hz / 50) * 50 + ' Hz', timestamp: [(first - from) / 16000, (last - from) / 16000] }] }
            })
            setTimeout(() => stub.onmessage?.({ data: { type: 'done', results } }))
          },
        }
        return stub
      } })
    })
    await s.open()
    await openProject(s, info, project({ segments: [shot('fast', 'clip', 0, 4, { speed: 2 }), shot('slow', 'clip', 4, 12, { speed: 0.5 })] }, 'spoken beeps.mp4'))
    await s.tool('Text')
    const dialog = await tool(s)
    await s.button('Generate captions', dialog).click()
    await expect(dialog).toBeHidden()
    await s.saved()
    const cues = (await s.draft()).texts
    const wanted = [[0.25, 0.5], [1.25, 1.5], [2.25, 2.5], [3.25, 3.5], [5, 6], [9, 10]]
    expect(cues.map((cue: Draft) => cue.text)).toEqual(wanted.map(() => '1000 Hz'))
    for (const [i, [start, end]] of wanted.entries()) {
      expect(Math.abs(cues[i].start - start), `start ${i}`).toBeLessThan(0.02)
      expect(Math.abs(cues[i].end - end), `end ${i}`).toBeLessThan(0.02)
    }
  })

  test.describe('speech', () => {
    test.skip(() => !existsSync(fixture('zira.wav')), 'needs the offline Windows voices')
    test.slow()
    const generate = async (s: Studio) => {
      const dialog = s.dialog('Auto captions')
      await s.button('Generate captions', dialog).click()
      await expect(dialog.locator('.speech-error').or(s.lane('texts').first())).toBeVisible({ timeout: 150_000 })
      await expect(dialog).toBeHidden({ timeout: 90_000 })
      await s.saved()
    }
    const voices = async (s: Studio, ...files: string[]) => {
      await s.start('brown.png')
      await s.tool('Audio')
      for (const file of files) await s.page.getByLabel('Add audio tracks').setInputFiles(fixture(file))
      await expect(s.lane('audio')).toHaveCount(files.length)
      await s.saved()
      await s.tool('Text')
    }
    const said = async (s: Studio) => texts(await s.draft()).join(' ')

    test('[AUTO-05][AUTO-08][AUTO-16] speech in the chosen source becomes timed captions', async ({ studio: s, page }) => {
      const models = new Set<string>()
      page.on('request', (r) => { const m = /speech\/(tiny|base)-v1/.exec(r.url()); if (m) models.add(m[1]) })
      page.context().on('request', (r) => { const m = /speech\/(tiny|base)-v1/.exec(r.url()); if (m) models.add(m[1]) })
      await voices(s, 'zira.wav', 'david.wav')
      await tool(s)
      await box(s, 'Caption model').selectOption('tiny')
      await box(s, 'Audio source').selectOption({ label: 'david.wav · 0s' })
      await generate(s)
      expect(await said(s)).toMatch(/garden/i)
      expect(await said(s)).not.toMatch(/train/i)
      expect([...models]).toEqual(['tiny'])
      const cues = (await s.draft()).texts
      expect(cues[0].start).toBeLessThan(1)
      expect(cues.at(-1).end).toBeLessThan(3)
      await page.getByTitle('Undo (Ctrl+Z)').click()
      await s.expectDraft((d) => texts(d).length, 0)
    })
    test('[AUTO-05][AUTO-09][AUTO-16] the Base model detects the spoken language', async ({ studio: s }) => {
      await voices(s, 'zira.wav')
      await tool(s)
      await expect(box(s, 'Caption model')).toHaveValue('base')
      await box(s, 'Spoken language').selectOption('')
      await expect(box(s, 'Translate to')).toBeDisabled()
      await generate(s)
      expect(await said(s)).toMatch(/train leaves at/i)
    })
    test('[AUTO-06][AUTO-07] separate tracks give each voice its own speaker', async ({ studio: s }) => {
      await voices(s, 'zira.wav', 'david.wav')
      const dialog = await tool(s)
      await box(s, 'Speaker recording').selectOption('tracks')
      const tracks = dialog.locator('.speaker-tracks').getByRole('checkbox')
      await expect(tracks).toHaveCount(2)
      await tracks.first().uncheck()
      await expect(dialog).toContainText('Select at least two tracks.')
      await expect(s.button('Generate captions', dialog)).toBeDisabled()
      await tracks.first().check()
      await generate(s)
      const cues = (await s.draft()).texts
      expect(new Set(cues.map((c: Draft) => c.speaker)).size).toBe(2)
      expect(await said(s)).toMatch(/train/i)
      expect(await said(s)).toMatch(/garden/i)
    })
    test('[AUTO-06] split stereo captions the left and right voices separately', async ({ studio: s }) => {
      await voices(s, 'stereo.wav')
      await tool(s)
      await box(s, 'Speaker recording').selectOption('stereo')
      await expect(box(s, 'Audio source').getByRole('option')).toHaveText(['stereo.wav · 0s'])
      await generate(s)
      const by = new Map<string, string>()
      for (const c of (await s.draft()).texts) by.set(c.speaker, (by.get(c.speaker) ?? '') + c.text)
      expect([...by.values()].filter((line) => /train/i.test(line) !== /garden/i.test(line))).toHaveLength(2)
    })
    test('[AUTO-10][AUTO-11] captions are translated to Chinese while they are generated', async ({ studio: s }) => {
      await voices(s, 'zira.wav')
      await tool(s)
      await box(s, 'Caption model').selectOption('tiny')
      await box(s, 'Translate to').selectOption('zh')
      await box(s, 'Caption display').selectOption('translated')
      await generate(s)
      const [cue] = (await s.draft()).texts
      expect(cue.text).toMatch(/train/i)
      expect(cue.translation).toMatchObject({ language: 'zh', view: 'translated' })
      expect(cue.translation.text).toMatch(/\p{Script=Han}/u)
    })
    test('[AUTO-12] speaker identification separates two voices on one track', async ({ studio: s }) => {
      await voices(s, 'dialogue.wav')
      await tool(s)
      await box(s, 'Speaker identification').selectOption('2')
      await generate(s)
      const cues = (await s.draft()).texts
      expect(new Set(cues.map((c: Draft) => c.speaker))).toEqual(new Set(['Speaker 1', 'Speaker 2']))
    })
    test('[AUTO-02][AUTO-12][AUTO-17] Speakers labels captions that already exist', async ({ studio: s, page }) => {
      await voices(s, 'dialogue.wav')
      const importer = page.locator('.title-panel input[type=file]')
      await importer.setInputFiles({ name: 'two.srt', mimeType: 'text/plain', buffer: Buffer.from(
        '1\n00:00:00,000 --> 00:00:02,500\nThe train leaves at nine.\n\n2\n00:00:03,900 --> 00:00:05,400\nWelcome to the garden.\n') })
      await expect(s.lane('texts')).toHaveCount(2)
      const dialog = await tool(s, 'Identify speakers')
      await box(s, 'Speaker identification').selectOption('1')
      await s.button('Identify speakers', dialog).click()
      await expect(dialog).toBeHidden({ timeout: 90_000 })
      await expect(s.notice).toContainText('Found 1 speaker group.')
      await s.expectDraft((d) => d.texts.map((c: Draft) => c.speaker), ['Speaker 1', 'Speaker 1'])
      await tool(s, 'Identify speakers')
      await box(s, 'Speaker identification').selectOption('0')
      await s.button('Identify speakers', dialog).click()
      await expect(dialog).toBeHidden({ timeout: 90_000 })
      await s.expectDraft((d) => d.texts.map((c: Draft) => c.speaker), ['Speaker 1', 'Speaker 2'])
    })
    test('[AUTO-13] existing captions are kept or replaced as chosen, titles always stay', async ({ studio: s }) => {
      await voices(s, 'zira.wav')
      await s.click('Title')
      await s.click('Caption')
      for (const choice of ['keep', 'replace']) {
        const dialog = await tool(s)
        await box(s, 'Caption model').selectOption('tiny')
        await box(s, 'Existing captions').selectOption(choice)
        await s.button('Generate captions', dialog).click()
        await expect(dialog).toBeHidden({ timeout: 120_000 })
        await s.saved()
        const all = texts(await s.draft())
        expect(all).toContain('Your title')
        expect(all.includes('Your caption')).toBe(choice === 'keep')
        expect(all.filter((line: string) => /train/i.test(line))).toHaveLength(1)
      }
    })
    test('[AUTO-14] Cancel stops the job and adds nothing', async ({ studio: s }) => {
      await voices(s, 'zira.wav')
      const dialog = await tool(s)
      await s.button('Generate captions', dialog).click()
      await expect(dialog.locator('.speech-progress')).toBeVisible()
      await expect(box(s, 'Caption model')).toBeDisabled()
      await s.button('Cancel', dialog).click()
      await expect(dialog).toBeHidden()
      await tool(s)
      await expect(s.button('Generate captions', dialog)).toBeEnabled()
      expect(texts(await s.draft())).toEqual([])
    })
    test('[AUTO-15] captions survive a failed translation when asked', async ({ studio: s, page }) => {
      s.allow(/Failed to load resource/, /translate\.js/)
      await page.context().route('**/translation/**', (route) => route.abort())
      await voices(s, 'zira.wav')
      const dialog = await tool(s)
      await box(s, 'Caption model').selectOption('tiny')
      await box(s, 'Translate to').selectOption('zh')
      await s.button('Generate captions', dialog).click()
      await expect(dialog.getByRole('alert')).toContainText('Could not start local translation', { timeout: 120_000 })
      expect(texts(await s.draft())).toEqual([])
      await s.button('Keep generated captions', dialog).click()
      await expect(dialog).toBeHidden()
      await s.expectDraft((d) => texts(d).some((line: string) => /train/i.test(line)), true)
    })
  })
})
