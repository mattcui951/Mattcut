import type { TestInfo } from '@playwright/test'
import { test, expect, type Draft, type Studio } from '../studio'
import { openProject, pack, project, shot } from '../project'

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

/** Three cameras: clip.mp4 is red and blue, quad.png has four colors, brown.png one. */
const three = (more: Draft = {}) => project({
  compounds: [{
    id: 'Cameras', duration: 8, multicam: { sound: 'a' },
    scene: {
      tracks: [{ id: 'a', kind: 'overlay' }, { id: 'b', kind: 'overlay' }, { id: 'c', kind: 'overlay' }],
      overlays: [shot('in a', 'clip', 0, 8, { track: 'a' }), shot('in b', 'quad', 0, 8, { track: 'b' }), shot('in c', 'brown', 0, 6, { track: 'c' })],
    },
  }],
  segments: [shot('cams', 'Cameras', 0, 8, { angle: 'a' }), shot('end', 'brown', 8, 10)], ...more,
})
const grid = (s: Studio) => s.page.getByRole('group', { name: 'Angles' })
const angle = (s: Studio, n: number) => grid(s).getByRole('button').nth(n - 1)
const parts = (d: Draft) => d.segments.map(({ start, end, angle }: Draft) => [+start.toFixed(2), +end.toFixed(2), angle ?? '-'])
const program = async (s: Studio, x = 0.25, y = 0.75) => (await s.page.getByLabel('Video preview').evaluate((el: HTMLCanvasElement, [x, y]) => {
  const copy = new OffscreenCanvas(el.width, el.height).getContext('2d')!
  copy.drawImage(el, 0, 0)
  return [...copy.getImageData(el.width * x, el.height * y, 1, 1).data.slice(0, 3)]
}, [x, y])).map((value) => Math.round(value / 64)).join()
const red = '4,0,0', blue = '0,0,4', brown = '2,1,0'
async function openAngles(s: Studio, info: TestInfo, data = three()) {
  await s.open()
  await openProject(s, info, data)
  await s.button('Angles').click()
}

test('[ANG-01][ANG-02] with the angles shown, a click or a digit changes the part under the playhead, and Shift cuts there', async ({ studio: s, page }, info) => {
  await s.open()
  await expect(s.button('Angles')).toHaveCount(0)
  await openProject(s, info, three())
  await s.seek(2)
  // Without the angles digits do nothing.
  await page.keyboard.press('2')
  await expect(s.button('Angles')).toHaveAttribute('aria-pressed', 'false')
  await s.button('Angles').click()
  await expect(grid(s).getByRole('button')).toHaveText(['1 clip.mp4', '2 quad.png', '3 brown.png'])
  await expect(angle(s, 1)).toHaveAttribute('aria-pressed', 'true')
  const [left, right] = [await grid(s).boundingBox(), await page.locator('.program').boundingBox()]
  expect(Math.abs(left!.width - right!.width)).toBeLessThan(1)
  expect(left!.x + left!.width).toBeLessThanOrEqual(right!.x + 1)
  // The pictures lie under their buttons.
  await expect.poll(() => grid(s).locator('canvas').evaluate((el: HTMLCanvasElement) => {
    const copy = new OffscreenCanvas(el.width, el.height).getContext('2d')!
    copy.drawImage(el, 0, 0)
    return [[0.12, 0.35], [0.62, 0.35], [0.25, 0.75], [0.75, 0.75]].map(([x, y]) => [...copy.getImageData(el.width * x, el.height * y, 1, 1).data.slice(0, 3)].map((value) => Math.round(value / 64)).join())
  })).toEqual([red, blue, brown, '0,0,0'])
  await expect.poll(() => program(s)).toBe(red)
  await s.edits(parts, () => angle(s, 2).click(), [[0, 8, 'b'], [8, 10, '-']])
  await expect(angle(s, 2)).toHaveAttribute('aria-pressed', 'true')
  await expect.poll(() => program(s)).toBe(blue)
  await s.edits(parts, () => page.keyboard.press('Shift+Digit3'), [[0, 2, 'b'], [2, 8, 'c'], [8, 10, '-']])
  await expect.poll(() => program(s)).toBe(brown)
  await s.seek(4)
  await s.edits(parts, () => angle(s, 1).click({ modifiers: ['Shift'] }), [[0, 2, 'b'], [2, 4, 'c'], [4, 8, 'a'], [8, 10, '-']])
  // The same angle on both sides makes one part again.
  await s.edits(parts, () => page.keyboard.press('3'), [[0, 2, 'b'], [2, 8, 'c'], [8, 10, '-']])
  // Where the camera has no picture it is empty.
  await s.seek(7)
  await expect.poll(() => program(s)).toBe('0,0,0')
  await s.seek(9)
  await expect(grid(s)).toHaveCount(0)
  await s.saved()
  await page.reload()
  await s.idle()
  await s.seek(1)
  await expect(angle(s, 2)).toHaveAttribute('aria-pressed', 'true')
})

test('[ANG-03] switches during playback show at once and become cuts in one step when it stops', async ({ studio: s, page }, info) => {
  await openAngles(s, info)
  const before = await s.draft()
  await s.seek(0.5)
  const at = async (time: number, act: () => Promise<unknown>) => {
    await expect.poll(() => s.time(), { intervals: [10] }).toBeGreaterThan(time)
    await act()
  }
  await page.keyboard.press('Space')
  await at(1, () => page.keyboard.press('2'))
  await expect.poll(() => program(s), { intervals: [20] }).toBe(blue)
  await expect(page.locator('.switchline')).toHaveCount(1)
  await at(2, () => angle(s, 3).click())
  await expect.poll(() => program(s), { intervals: [20] }).toBe(brown)
  await at(3, () => page.keyboard.press('1'))
  await expect(page.locator('.play .lucide-pause')).toBeVisible()
  await expect(page.locator('.switchline')).toHaveCount(3)
  await expect(s.shots, 'cuts only come at the end').toHaveCount(2)
  await at(3.5, () => page.keyboard.press('Space'))
  await expect(page.locator('.switchline')).toHaveCount(0)
  await expect(s.shots).toHaveCount(5)
  await s.saved()
  const after = await s.draft(), cuts = after.segments.slice(0, 4)
  expect(cuts.map((one: Draft) => one.angle)).toEqual(['a', 'b', 'c', 'a'])
  for (const [i, near] of [[1, 1], [2, 2], [3, 3]]) {
    expect(Math.abs(cuts[i].start - near)).toBeLessThan(0.4)
    expect(Math.abs(cuts[i].start * 30 - Math.round(cuts[i].start * 30)), 'on a frame').toBeLessThan(1e-6)
    expect(cuts[i].offset).toBeCloseTo(cuts[i].start, 6)
  }
  await page.keyboard.press('Control+z')
  await s.expectDraft((d) => d.segments, before.segments)
  await page.keyboard.press('Control+y')
  await s.expectDraft((d) => d.segments, after.segments)
})

test('[ANG-04] Escape throws the switches away, undo takes them back, and an edit keeps both steps', async ({ studio: s, page }, info) => {
  await openAngles(s, info)
  const before = await s.draft()
  const record = async () => {
    await s.seek(1)
    await page.keyboard.press('Space')
    await expect.poll(() => s.time(), { intervals: [10] }).toBeGreaterThan(1.1)
    await page.keyboard.press('2')
    await expect(page.locator('.switchline')).toHaveCount(1)
    await expect.poll(() => s.time(), { intervals: [10] }).toBeGreaterThan(1.5)
  }
  await record()
  await page.keyboard.press('Escape')
  await expect(page.locator('.play .lucide-pause')).toHaveCount(0)
  await expect(page.locator('.switchline')).toHaveCount(0)
  await s.saved()
  expect((await s.draft()).segments).toEqual(before.segments)
  await expect(page.getByTitle('Undo (Ctrl+Z)')).toBeDisabled()

  await record()
  await page.keyboard.press('Control+z')
  await expect(page.locator('.switchline')).toHaveCount(0)
  await expect(s.shots).toHaveCount(2)
  await page.keyboard.press('Control+y')
  await expect(s.shots).toHaveCount(4)
  await page.keyboard.press('Control+z')
  await expect(s.shots).toHaveCount(2)

  await record()
  await page.getByTitle('Main track magnet').click()
  await s.expectDraft((d) => [d.segments.length, d.magnet], [4, false])
  await page.keyboard.press('Control+z')
  await s.expectDraft((d) => [d.segments.length, d.magnet], [4, true])
  await page.keyboard.press('Control+z')
  await s.expectDraft((d) => d.segments, before.segments)
})

test('[ANG-05] the panel chooses the angle and the sound, and the cuts can be dragged and have transitions', async ({ studio: s, page }, info) => {
  await openAngles(s, info, three({ segments: [shot('cams', 'Cameras', 0, 4, { angle: 'a' }), shot('two', 'Cameras', 4, 8, { angle: 'b', offset: 4, transition: 'cut' })] }))
  await s.item('two').click()
  const panel = page.locator('.shotPanel')
  await expect(panel.getByLabel('Angle').locator('option')).toHaveText(['1 · clip.mp4', '2 · quad.png', '3 · brown.png'])
  await s.edits((d) => d.otherSequences[0].multicam.sound, () => panel.getByLabel('Sound from').selectOption({ label: '2 · quad.png' }), 'b')
  await s.edits(parts, () => panel.getByLabel('Angle').selectOption({ label: '3 · brown.png' }), [[0, 4, 'a'], [4, 8, 'c']])
  await s.edits((d) => d.segments[1].transition, () => panel.getByLabel('Transition in').selectOption('dissolve'), 'dissolve')
  await s.drag(page.locator('.filmstrip .handle').first(), -80)
  await s.expectDraft((d) => d.segments[0].end === d.segments[1].start && d.segments[1].start < 3.9 && Math.abs(d.segments[1].offset - d.segments[1].start) < 1e-6, true)
  await s.item('two').click()
  await page.keyboard.press('l')
  await page.keyboard.press('1')
  await expect(s.notice).toHaveText('Unlock this item first.')
})

test('[ANG-07] at 390 px the angles lie above the program and answer to the keyboard, also on an overlay track', async ({ studio: s, page }, info) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await openAngles(s, info, three({
    segments: [shot('main', 'brown', 0, 8)], tracks: [{ id: 'o', kind: 'overlay' }], overlays: [shot('cams', 'Cameras', 0, 8, { angle: 'a', track: 'o' })],
  }))
  await expect(grid(s), 'only the selected overlay counts').toHaveCount(0)
  await s.item('cams').click()
  const above = (await grid(s).boundingBox())!, below = (await page.locator('.program').boundingBox())!
  expect(above.y + above.height).toBeLessThanOrEqual(below.y + 1)
  expect(Math.abs(above.height - below.height)).toBeLessThan(1)
  await angle(s, 2).focus()
  await page.keyboard.press('Enter')
  await s.expectDraft((d) => d.overlays.map((one: Draft) => one.angle), ['b'])
  await expect(angle(s, 2)).toHaveAttribute('aria-pressed', 'true')
})

test('[ANG-08] the angles keep their last pictures while a stopped video is being read', async ({ studio: s, page }, info) => {
  await openAngles(s, info)
  // A slow computer has no picture while it looks for the exact frame.
  await page.evaluate(() => {
    const state = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, 'readyState')!.get!
    Object.defineProperty(HTMLMediaElement.prototype, 'readyState', { get() { return this.seeking ? 1 : state.call(this) } })
  })
  const first = () => grid(s).locator('canvas').evaluate((el: HTMLCanvasElement) => {
    const copy = new OffscreenCanvas(el.width, el.height).getContext('2d')!
    copy.drawImage(el, 0, 0)
    return [...copy.getImageData(el.width * 0.12, el.height * 0.35, 1, 1).data.slice(0, 3)].map((value) => Math.round(value / 64)).join()
  })
  await expect.poll(first).toBe(red)
  const seen = await grid(s).locator('canvas').evaluate(async (el: HTMLCanvasElement) => {
    const seen = new Set<string>(), copy = new OffscreenCanvas(el.width, el.height).getContext('2d', { willReadFrequently: true })!
    const look = async (ms: number) => {
      for (const until = performance.now() + ms; performance.now() < until;) {
        await new Promise(requestAnimationFrame)
        copy.drawImage(el, 0, 0)
        seen.add([...copy.getImageData(el.width * 0.12, el.height * 0.35, 1, 1).data.slice(0, 3)].map((value) => Math.round(value / 64)).join())
      }
    }
    for (let i = 0; i < 3; i++) for (const ms of [700, 400]) {
      document.querySelector<HTMLButtonElement>('.play')!.click()
      await look(ms)
    }
    return [...seen]
  })
  expect(seen).toEqual([red])
})

test('[ANG-09] a reload during playback makes cuts of its switches first, and asks', async ({ studio: s, page }, info) => {
  await openAngles(s, info)
  await s.saved()
  await s.seek(0.5)
  await page.keyboard.press('Space')
  await expect.poll(() => s.time(), { intervals: [10] }).toBeGreaterThan(1)
  await page.keyboard.press('2')
  await expect(page.locator('.switchline')).toHaveCount(1)
  await expect.poll(() => s.time(), { intervals: [10] }).toBeGreaterThan(1.5)
  const asked = page.waitForEvent('dialog')
  await page.evaluate(() => { setTimeout(() => location.reload()) })
  await (await asked).dismiss()
  await expect(page.locator('.switchline')).toHaveCount(0)
  await s.expectDraft((d) => d.segments.slice(0, 2).map((one: Draft) => one.angle), ['a', 'b'])
})

test('[CMP-07][MUL-01] the commands for several items have room for their names', async ({ studio: s, page }, info) => {
  await s.open()
  await cameras(s, info)
  await pick(s, 'one', 'two', 'clip')
  for (const width of [1440, 1280, 1024, 390]) {
    await page.setViewportSize({ width, height: 844 })
    if (width === 390) await page.locator('.mobiletabs').getByRole('button', { name: 'Tools' }).click()
    const buttons = page.getByRole('region', { name: 'Selected items' }).getByRole('button')
    await expect(buttons.first()).toBeVisible()
    expect(await buttons.evaluateAll((all) => all.filter((one) => {
      const text = document.createRange(), box = one.getBoundingClientRect()
      text.selectNodeContents(one)
      const inner = text.getBoundingClientRect()
      return inner.left < box.left || inner.right > box.right
    }).map((one) => one.textContent)), `${width} px`).toEqual([])
  }
})
