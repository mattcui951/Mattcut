import { execFileSync } from 'node:child_process'
import type { Locator } from '@playwright/test'
import { test, expect, fixture, probe, type Draft, type Studio } from '../studio'

/** RMS level of part of an audio file, 0 for silence. */
function level(path: string, from: number, to: number) {
  const raw = execFileSync('ffmpeg', ['-v', 'error', '-ss', String(from), '-t', String(to - from), '-i', path, '-ac', '1', '-f', 'f32le', 'pipe:1'],
    { maxBuffer: 64 * 1024 * 1024 })
  const samples = new Float32Array(raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength - (raw.byteLength % 4)))
  return Math.sqrt(samples.reduce((sum, v) => sum + v * v, 0) / Math.max(1, samples.length))
}
/** Mixes the project to a WAV through the Export dialog. */
async function mix(s: Studio) {
  await s.click('Export')
  const file = await s.download(() => s.click('Save audio as WAV'))
  await s.dialog('Export video').getByTitle('Close').click()
  return file.path
}
async function commit(field: Locator, value: string) {
  await field.fill(value)
  await field.press('Enter')
}
async function track(s: Studio, file = 'tone.wav') {
  await s.start('quad.png')
  await s.tool('Audio')
  await s.page.getByLabel('Add audio tracks').setInputFiles(fixture(file))
  await expect(s.lane('audio')).toHaveCount(1)
  await s.saved()
}
const first = (d: Draft) => d.audio[0]
const round = (v: number) => Math.round(v * 1000) / 1000

test('[AUD-01] Add audio places tracks at the playhead', async ({ studio: s, page }) => {
  await s.start('quad.png')
  await s.tool('Audio')
  await s.seek(1)
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), s.click('Add audio')])
  await chooser.setFiles([fixture('tone.wav'), fixture('other tone.wav')])
  await expect(s.lane('audio')).toHaveCount(2)
  await s.expectDraft((d) => d.audio.map((a: Draft) => [a.name, Math.round(a.end - a.start)]), [['tone.wav', 2], ['other tone.wav', 2]])
  await page.getByLabel('Add audio tracks').setInputFiles(fixture('corrupt.mp4'))
  await expect(s.dialog('Some files could not be added')).toContainText('corrupt.mp4 is not a video, picture or sound file')
})

test('[AUD-04] a clip in the list can be selected', async ({ studio: s, page }) => {
  await s.start('quad.png')
  await s.tool('Audio')
  await page.getByLabel('Add audio tracks').setInputFiles([fixture('tone.wav'), fixture('other tone.wav')])
  const list = page.locator('.audio-clip')
  await expect(list.nth(1)).toHaveAttribute('aria-pressed', 'true')
  await list.nth(0).click()
  await expect(list.nth(0)).toHaveAttribute('aria-pressed', 'true')
  await expect(list.nth(1)).toHaveAttribute('aria-pressed', 'false')
})

test('[AUD-05] Start moves the track', async ({ studio: s, page }) => {
  await track(s)
  const start = page.getByLabel('Start (s)')
  await s.edits((d) => [first(d).start, round(first(d).end)], () => commit(start, '1.5'), [1.5, 3.5])
  const wav = await mix(s)
  expect(level(wav, 0, 1.4)).toBeLessThan(0.001)
  expect(level(wav, 1.6, 3.4)).toBeGreaterThan(0.03)
  await commit(start, '-2')
  await s.expectDraft((d) => first(d).start, 0)
  await commit(start, '')
  await expect(start).toHaveValue('0')
})

test('[AUD-06] Duration shortens the track within the length of the file', async ({ studio: s, page }) => {
  await track(s)
  const duration = page.getByLabel('Duration (s)')
  await s.edits((d) => round(first(d).end), () => commit(duration, '1'), 1)
  await commit(duration, '50')
  await s.expectDraft((d) => round(first(d).end), 2)
  await commit(duration, '0')
  await s.expectDraft((d) => round(first(d).end), 0.02)
  await commit(duration, '')
  await expect(duration).toHaveValue('0.02')
})

test('[AUD-07] Source in skips into the file', async ({ studio: s, page }) => {
  await track(s)
  const source = page.getByLabel('Source in (s)')
  await s.edits((d) => [first(d).offset, round(first(d).end)], () => commit(source, '0.5'), [0.5, 1.5])
  await commit(source, '9')
  await s.expectDraft((d) => round(first(d).offset), 1.98)
  await commit(source, '-1')
  await s.expectDraft((d) => first(d).offset, 0)
})

type Setup = { ids: string[]; section: string; read: (d: Draft) => Draft; prepare: (s: Studio) => Promise<void>; seconds: number }
const mixes: Setup[] = [
  { ids: ['AUD-08', 'AUD-09', 'AUD-10', 'AUD-11'], section: 'Audio clips', read: (d) => d.audio[0].mix, prepare: (s) => track(s), seconds: 2 },
  { ids: ['AUD-14', 'AUD-15', 'AUD-16', 'AUD-17'], section: 'Soundtrack', read: (d) => d.musicMix, seconds: 2,
    prepare: async (s) => { await s.start('quad.png', 'tone.wav'); await s.tool('Audio') } },
  { ids: ['AUD-18', 'AUD-19', 'AUD-20', 'AUD-21'], section: 'Camera audio', read: (d) => d.segments[0].mix, seconds: 3,
    prepare: async (s) => { await s.start('clip.mp4'); await s.tool('Audio') } },
]
for (const { ids, section, read, prepare, seconds } of mixes) {
  const panel = (s: Studio) => s.page.getByRole('region', { name: section, exact: true })
  test(`[${ids[0]}] ${section} volume changes the mix from silent to 200%`, async ({ studio: s }) => {
    await prepare(s)
    const normal = level(await mix(s), 0.2, seconds - 0.2)
    expect(normal).toBeGreaterThan(0.03)
    const slider = panel(s).getByRole('slider')
    await s.edits((d) => read(d)?.volume, () => slider.press('Home'), 0)
    await s.click('Export')
    await s.click('Save audio as WAV')
    await expect(s.page.getByRole('alert')).toHaveText('No audible tracks to export.')
    await s.dialog('Export video').getByTitle('Close').click()
    await slider.press('End')
    await s.expectDraft((d) => read(d).volume, 2)
    expect(level(await mix(s), 0.2, seconds - 0.2) / normal).toBeCloseTo(2, 1)
  })
  test(`[${ids[1]}] ${section} mute silences the mix and can be turned off`, async ({ studio: s }) => {
    await prepare(s)
    const mute = panel(s).getByLabel('Mute audio')
    await s.edits((d) => read(d)?.mute, () => mute.click(), true)
    await expect(mute).toHaveAttribute('aria-pressed', 'true')
    await s.click('Export')
    await s.click('Save audio as WAV')
    await expect(s.page.getByRole('alert')).toHaveText('No audible tracks to export.')
    await s.dialog('Export video').getByTitle('Close').click()
    await mute.click()
    await s.expectDraft((d) => read(d).mute, false)
    expect(level(await mix(s), 0.2, 1.5)).toBeGreaterThan(0.03)
  })
  for (const [id, label, key] of [[ids[2], 'Fade in (s)', 'fadeIn'], [ids[3], 'Fade out (s)', 'fadeOut']] as const)
    test(`[${id}] ${section} ${label} ramps the sound and is limited to the clip`, async ({ studio: s }) => {
      await prepare(s)
      const field = panel(s).getByLabel(label)
      await s.edits((d) => read(d)?.[key], () => commit(field, '1'), 1)
      const wav = await mix(s)
      const start = level(wav, 0.05, 0.25), end = level(wav, seconds - 0.25, seconds - 0.05)
      if (key === 'fadeIn') expect(start).toBeLessThan(end / 2)
      else expect(end).toBeLessThan(start / 2)
      await commit(field, '99')
      await expect.poll(async () => Math.round(read(await s.draft())[key])).toBe(seconds)
      await commit(field, '-1')
      await s.expectDraft((d) => read(d)[key], 0)
      await commit(field, '')
      await expect(field).toHaveValue('0')
    })
}

test('[AUD-12] Split at playhead makes two adjoining clips', async ({ studio: s }) => {
  await track(s)
  const split = s.page.locator('.audio-panel').getByRole('button', { name: 'Split at playhead' })
  await expect(split).toBeDisabled()
  await s.lane('audio').click({ position: { x: 20, y: 5 } })
  await s.page.keyboard.press('ArrowRight')
  await s.edits((d) => d.audio.length, () => split.click(), 2)
  const [a, b] = (await s.draft()).audio
  expect(a.end).toBe(b.start)
  expect(b.offset).toBeCloseTo(a.end, 5)
})

test('[AUD-13] Remove deletes the track', async ({ studio: s }) => {
  await track(s)
  await s.edits((d) => d.audio.length, () => s.page.locator('.audio-panel').getByRole('button', { name: 'Remove' }).click(), 0)
})

test('[AUD-22] Extract to audio clip detaches and mutes the camera sound', async ({ studio: s }) => {
  await s.start('clip.mp4')
  await s.tool('Audio')
  await s.edits((d) => [d.audio?.length ?? 0, d.segments[0].mix?.mute ?? false], () => s.click('Extract to audio clip'), [1, true])
  expect(level(await mix(s), 0.2, 2.8)).toBeGreaterThan(0.03)
})

test('[AUD-22] Extract reports a video without sound', async ({ studio: s }) => {
  await s.start('silent.mp4')
  await s.tool('Audio')
  await s.click('Extract to audio clip')
  await expect(s.notice).toContainText('This clip has no audio track.')
})

test.describe('microphone', () => {
  test.use({ permissions: ['microphone'] })
  test('[AUD-02][AUD-03] Record and Stop recording add a voiceover from a simulated microphone', async ({ studio: s, page }) => {
    await s.start('quad.png')
    await s.tool('Audio')
    await s.click('Record')
    await expect(page.getByText('Recording microphone…')).toBeVisible()
    await page.waitForTimeout(1200)
    await s.click('Stop recording')
    await expect(s.lane('audio')).toHaveCount(1)
    await s.expectDraft((d) => [first(d).name, first(d).start], ['Voiceover.webm', 0])
    expect(first(await s.draft()).end).toBeGreaterThan(0.8)
  })
})

test('[AUD-02] a refused microphone is explained', async ({ studio: s, page }) => {
  await page.addInitScript(() => {
    navigator.mediaDevices.getUserMedia = async () => { throw new DOMException('denied', 'NotAllowedError') }
  })
  await s.start('quad.png')
  await s.tool('Audio')
  await s.click('Record')
  await expect(s.notice).toContainText('Could not start the microphone')
  await expect(s.button('Record')).toBeEnabled()
})

test('[EXP-08] Save audio as WAV writes the whole mix', async ({ studio: s }) => {
  await s.start('clip.mp4', 'quad.png')
  await s.click('Export')
  const file = await s.download(() => s.click('Save audio as WAV'))
  expect(file.name).toBe('Untitled edit.wav')
  const { duration, video } = probe(file.path)
  expect(Math.abs(duration - 8)).toBeLessThan(0.2)
  expect(video).toBeUndefined()
  expect(level(file.path, 0.2, 2.8)).toBeGreaterThan(0.03)
  expect(level(file.path, 3.2, 7.8)).toBeLessThan(0.001)
})
