import { execFileSync } from 'node:child_process'
import type { TestInfo } from '@playwright/test'
import { test, expect, type Draft, type Studio } from '../studio'
import { openProject, pack, shot } from '../project'

/** Where each recording begins in the made-up scene. */
const began: Record<string, number> = { one: 5, two: 12.345, recorder: 1.789 }
const names = ['camera one.mp4', 'camera two.webm', 'recorder.wav', 'unrelated.wav', 'quad.png']
const sound = (id: string, index: number, start: number, end: number, more: Draft = {}) =>
  ({ id, name: names[index], index, start, end, offset: 0, sourceDuration: 25, track: 'a1', ...more })
async function recordings(s: Studio, info: TestInfo, scene: Draft = {}) {
  await openProject(s, info, pack({
    formatVersion: 3, song: null, clips: [{ id: 'one', index: 0, name: names[0] }, { id: 'two', index: 1, name: names[1] }, { id: 'quad', index: 4, name: names[4] }],
    audio: scene.audio ?? [sound('recorder', 2, 0, 20)],
    scene: {
      name: 'Cameras', ratio: '16:9', transition: 'cut', zoom: false, emphasis: 'all', beats: [], duration: 0, magnet: true, texts: [],
      follow: { text: false, audio: false, overlay: false }, options: { every: 4, strongOnly: false, minDuration: 0.2, maxDuration: 8, seed: 0 },
      tracks: [{ id: 'main', kind: 'main' }, { id: 'o1', kind: 'overlay' }, { id: 'a1', kind: 'audio' }],
      segments: scene.segments ?? [shot('one', 'one', 0, 25)], overlays: scene.overlays ?? [shot('two', 'two', 0, 20, { track: 'o1' })],
      ...(scene.magnet === false && { magnet: false }),
    },
  }, names))
}
async function pick(s: Studio, ...ids: string[]) {
  for (const [i, id] of ids.entries()) await s.item(id).click({ position: { x: 30, y: 9 }, modifiers: i ? ['Control'] : [] })
}
const dialog = (s: Studio) => s.dialog('Sync by sound')
const bar = (s: Studio) => s.page.getByRole('region', { name: 'Selected items' }).getByRole('button', { name: 'Sync by sound' })
const items = (d: Draft): Draft[] => [...d.segments, ...(d.overlays ?? []), ...(d.audio ?? [])]
const place = (d: Draft, id: string) => { const one = items(d).find((item) => item.id === id)!; return one.start - one.offset }
/** How far an item is from where its recording belongs, in milliseconds. */
const miss = (d: Draft, reference: string, id: string) => Math.abs(place(d, id) - place(d, reference) - (began[id] - began[reference])) * 1000

test('[SYN-01][SYN-02][SYN-03] recordings with other codecs, rates, volumes and noise line up within 5 ms, and an unrelated one stays', async ({ studio: s, page }, info) => {
  await s.open()
  await recordings(s, info, { audio: [sound('recorder', 2, 0, 20, { offset: 4 }), sound('unrelated', 3, 21, 30)] })
  const before = await s.draft()
  await pick(s, 'one', 'two', 'recorder', 'unrelated')
  await bar(s).click()
  await expect(s.notice).toHaveText('Synced 2 items. No matching sound was found for "unrelated.wav".', { timeout: 30_000 })
  await expect(dialog(s)).toBeHidden()
  await s.expectDraft((d) => miss(d, 'one', 'two') <= 5 && miss(d, 'one', 'recorder') <= 5, true)
  const after = await s.draft()
  console.log('misses in ms', miss(after, 'one', 'two').toFixed(3), miss(after, 'one', 'recorder').toFixed(3))
  expect(after.segments).toEqual(before.segments)
  expect(after.audio[1]).toEqual(before.audio[1])
  await page.keyboard.press('Control+z')
  await s.expectDraft(items, items(before))
  await page.keyboard.press('Control+y')
  await s.expectDraft(items, items(after))
})

test('[SYN-02] without a main shot the item that starts first stays, and what would begin before 0 is trimmed', async ({ studio: s }, info) => {
  await s.open()
  await recordings(s, info, { segments: [shot('still', 'quad', 0, 3)], overlays: [shot('two', 'two', 1, 20, { track: 'o1' })], audio: [sound('recorder', 2, 2, 22)] })
  await pick(s, 'two', 'recorder', 'still')
  await s.page.getByTitle('More').click()
  await s.page.getByRole('menuitem', { name: 'Sync by sound' }).click()
  await expect(s.notice).toHaveText('Synced 1 item.', { timeout: 30_000 })
  await s.expectDraft((d) => [d.overlays[0].start, d.audio[0].start], [1, 0])
  const d = await s.draft()
  expect(miss(d, 'two', 'recorder')).toBeLessThanOrEqual(5)
  expect(d.audio[0].offset).toBeCloseTo(began.two - began.recorder - 1, 2)
})

test('[SYN-02] offsets, crops, keyframes and loops keep their place, with the magnet on and off', async ({ studio: s }, info) => {
  await s.open()
  for (const magnet of [true, false]) await test.step('magnet ' + magnet, async () => {
    const start = magnet ? 0 : 6
    const more = { track: 'o1', visual: { cropLeft: 0.1 }, visualKeyframes: [{ time: 0, x: -0.2 }, { time: 4, x: 0.2 }] }
    // The overlay is longer than its file, so it repeats.
    await recordings(s, info, { magnet, segments: [shot('one', 'one', start, start + 20, { offset: 3 })], overlays: [shot('two', 'two', 0, 35, { ...more, offset: 5 })] })
    await pick(s, 'one', 'two')
    await bar(s).click()
    await expect(s.notice).toHaveText('Synced 1 item.', { timeout: 30_000 })
    await s.expectDraft((d) => miss(d, 'one', 'two') <= 5, true)
    const [two] = (await s.draft()).overlays
    expect([two.offset, two.end - two.start, two.visual, two.visualKeyframes]).toEqual([5, 35, more.visual, more.visualKeyframes])
  })
})

test('[SYN-01][SYN-04] what cannot be synced says why, and cancelling changes nothing', async ({ studio: s, page }, info) => {
  await s.open()
  await recordings(s, info, { segments: [shot('one', 'one', 0, 10), shot('one b', 'one', 10, 20)] })
  const before = await s.draft()
  await pick(s, 'one', 'one b', 'two')
  await bar(s).click()
  await expect(s.notice).toHaveText('Sync works with one shot of the main track. Put the other cameras on overlay tracks.')
  await pick(s, 'one', 'two')
  for (const stop of ['Cancel', 'Close', 'Escape']) {
    const [worker] = await Promise.all([page.waitForEvent('worker'), bar(s).click()])
    await expect(dialog(s).getByRole('progressbar')).toBeVisible()
    const closed = worker.waitForEvent('close')
    if (stop === 'Escape') await page.keyboard.press('Escape')
    else await s.button(stop, dialog(s)).click()
    await closed
    await expect(dialog(s)).toBeHidden()
  }
  await s.saved()
  expect(items(await s.draft())).toEqual(items(before))
  await s.button('Lock', page.getByRole('region', { name: 'Selected items' })).click()
  await expect(bar(s)).toBeDisabled()
  await recordings(s, info, { overlays: [shot('two', 'two', 0, 5, { track: 'o1', speed: 2 })] })
  await pick(s, 'one', 'two')
  await bar(s).click()
  await expect(s.notice).toHaveText('Set the speed of these items to 1x before syncing.')
})

test('[SYN-02] sound that the worker cannot decode is read as playback reads it', async ({ studio: s, page }, info) => {
  await page.route(/sync-worker.*\.js/, async (route) => {
    const answer = await route.fetch()
    await route.fulfill({ response: answer, body: 'globalThis.AudioDecoder = undefined;' + (await answer.text()) })
  })
  await s.open()
  await recordings(s, info)
  await pick(s, 'one', 'two', 'recorder')
  await bar(s).click()
  await expect(s.notice).toHaveText('Synced 2 items.', { timeout: 30_000 })
  await s.expectDraft((d) => miss(d, 'one', 'two') <= 5 && miss(d, 'one', 'recorder') <= 5, true)
})

test('[SYN-02] the sound of a coded video plays at its own time', async ({ studio: s }) => {
  await s.start('burst.mp4')
  await s.click('Export')
  const { path } = await s.download(() => s.click('Save audio as WAV'))
  const raw = execFileSync('ffmpeg', ['-v', 'error', '-i', path, '-ac', '1', '-ar', '48000', '-f', 'f32le', 'pipe:1'])
  const samples = new Float32Array(raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength))
  expect(Math.abs(samples.findIndex((one) => Math.abs(one) > 0.3) / 48000 - 1)).toBeLessThan(0.002)
})
