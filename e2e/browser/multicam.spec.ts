import type { TestInfo } from '@playwright/test'
import { test, expect, type Draft, type Studio } from '../studio'
import { openProject, pack, shot } from '../project'

/** Where each recording begins in the made-up scene. */
const began: Record<string, number> = { one: 5, two: 12.345 }
const names = ['camera one.mp4', 'camera two.webm', 'clip.mp4', 'quad.png']
async function cameras(s: Studio, info: TestInfo, scene: Draft = {}) {
  await openProject(s, info, pack({
    formatVersion: 3, song: null, audio: [], clips: ['one', 'two', 'clip', 'quad'].map((id, index) => ({ id, index, name: names[index] })),
    scene: {
      name: 'Cameras', ratio: '16:9', transition: 'cut', zoom: false, emphasis: 'all', beats: [], duration: 0, magnet: true, texts: [],
      follow: { text: false, audio: false, overlay: false }, options: { every: 4, strongOnly: false, minDuration: 0.2, maxDuration: 8, seed: 0 },
      tracks: [{ id: 'main', kind: 'main' }, { id: 'o1', kind: 'overlay' }, { id: 'o2', kind: 'overlay' }],
      segments: [shot('one', 'one', 0, 25), shot('after', 'quad', 25, 27)],
      overlays: [shot('two', 'two', 0, 20, { track: 'o1', visual: { scale: 0.3, x: 0.2 }, mix: { mute: true } }), shot('clip', 'clip', 1, 4, { track: 'o2' })],
      ...scene,
    },
  }, names))
}
async function pick(s: Studio, ...ids: string[]) {
  for (const [i, id] of ids.entries()) await s.item(id).click({ position: { x: 30, y: 9 }, modifiers: i ? ['Control'] : [] })
}
const dialog = (s: Studio) => s.dialog('Make multicamera clip')
const make = (s: Studio) => s.button('Make multicamera clip', s.page.getByRole('region', { name: 'Selected items' }))
const inner = (d: Draft) => d.otherSequences?.find((one: Draft) => one.multicam)
const starts = (d: Draft) => inner(d)?.timeline.overlays.map(({ start }: Draft) => +start.toFixed(2))

test('[MUL-01][MUL-02] cameras are lined up by their sound, and one without a match can keep its place', async ({ studio: s, page }, info) => {
  await s.open()
  await cameras(s, info)
  const before = await s.draft()
  await pick(s, 'one', 'two', 'clip')
  await make(s).click()
  await expect(dialog(s).getByLabel('Line up by')).toHaveValue('sound')
  await expect(dialog(s).getByLabel('Sound from').locator('option')).toHaveText(['camera one.mp4', 'camera two.webm', 'clip.mp4'])
  await expect(dialog(s).getByLabel('Sound from')).toHaveValue('one')
  await dialog(s).getByLabel('Sound from').selectOption({ label: 'camera two.webm' })
  await s.button('Create', dialog(s)).click()
  await expect(dialog(s).getByRole('progressbar')).toBeVisible()
  await expect(dialog(s).getByRole('alert')).toHaveText('No matching sound was found for "clip.mp4".', { timeout: 30_000 })
  expect((await s.draft()).segments).toEqual(before.segments)
  await s.button('Use its place on the timeline', dialog(s)).click()
  await expect(dialog(s)).toBeHidden()
  await s.expectDraft(starts, [0, +(began.two - began.one).toFixed(2), 1])
  const d = await s.draft(), { timeline, multicam, name } = inner(d)
  expect([name, multicam.sound, timeline.segments]).toEqual(['Multicam 1', timeline.overlays[1].track, []])
  expect([timeline.overlays[1].visual, timeline.overlays[1].mix]).toEqual([undefined, { mute: false }])
  expect(d.segments.map(({ id, end, angle }: Draft) => [id, +end.toFixed(2), angle])).toEqual([['one', 27.35, timeline.overlays[0].track], ['after', 29.35, undefined]])
  await expect(s.item('one')).toContainText('Multicam 1')
  await page.keyboard.press('Control+z')
  await s.expectDraft((now) => [now.segments, now.overlays], [before.segments, before.overlays])
  await page.keyboard.press('Control+y')
  await s.expectDraft((now) => now.segments, d.segments)
  // Inside are all cameras. One that is shown or heard outside cannot lose its track.
  await s.item('one').dblclick()
  await expect(page.locator('.item')).toHaveCount(3)
  for (const id of timeline.overlays.slice(0, 2).map((one: Draft) => one.id)) {
    await s.item(id).click()
    await page.keyboard.press('Delete')
    await expect(s.notice).toHaveText('This angle is used on the timeline.')
    await s.notice.getByTitle('Dismiss').click()
  }
  await s.item(timeline.overlays[2].id).click()
  await page.keyboard.press('Delete')
  await expect(page.locator('.item')).toHaveCount(2)
})

test('[MUL-01][MUL-03] by their place, several main shots go inside, also with the keyboard alone at 390 px', async ({ studio: s, page }, info) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await s.open()
  await cameras(s, info, { segments: [shot('one', 'one', 0, 5), shot('b', 'two', 5, 8), shot('after', 'quad', 8, 10)], overlays: [], tracks: [{ id: 'main', kind: 'main' }] })
  await page.getByRole('button', { name: 'Tools' }).click()
  await pick(s, 'one', 'b')
  await make(s).focus()
  await page.keyboard.press('Enter')
  await expect(dialog(s).getByLabel('Line up by')).toBeFocused()
  await page.keyboard.press('ArrowDown')
  await expect(dialog(s).getByLabel('Line up by')).toHaveValue('place')
  await page.keyboard.press('Tab')
  await page.keyboard.press('Tab')
  await page.keyboard.press('Enter')
  await s.expectDraft(starts, [0, 5])
  await s.expectDraft((d) => d.segments.map(({ start, end }: Draft) => [start, end]), [[0, 8], [8, 10]])
})

test('[MUL-04] what cannot go in says why, and cancelling changes nothing', async ({ studio: s, page }, info) => {
  await s.open()
  await cameras(s, info, { tracks: [{ id: 'main', kind: 'main' }, { id: 'o1', kind: 'overlay' }, { id: 'o2', kind: 'overlay' }], overlays: [shot('two', 'two', 0, 20, { track: 'o1' }), shot('fast', 'clip', 0, 1, { track: 'o2', speed: 2 }), shot('locked', 'clip', 5, 8, { track: 'o2', locked: true })] })
  const before = await s.draft()
  await pick(s, 'one', 'after')
  await expect(make(s)).toBeDisabled()
  for (const [ids, message] of [
    [['one', 'two', 'after'], 'Select only videos for a multicamera clip.'],
    [['one', 'fast'], 'Set the speed of these items to 1x before syncing.'],
    [['one', 'locked'], 'Unlock this item first.'],
  ] as const) {
    await pick(s, ...ids)
    await make(s).click()
    await expect(s.notice).toHaveText(message)
  }
  await pick(s, 'one', 'two')
  for (const stop of ['Cancel', 'Close', 'Escape']) {
    await make(s).click()
    const [worker] = await Promise.all([page.waitForEvent('worker'), s.button('Create', dialog(s)).click()])
    const closed = worker.waitForEvent('close')
    if (stop === 'Escape') await page.keyboard.press('Escape')
    else await s.button(stop, dialog(s)).click()
    await closed
    await expect(dialog(s)).toBeHidden()
  }
  await s.saved()
  expect((await s.draft()).segments).toEqual(before.segments)
})
