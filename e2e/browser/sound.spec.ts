import { readFileSync } from 'node:fs'
import type { Page } from '@playwright/test'
import { test, expect, type Studio } from '../studio'

type Piece = { when: number; offset: number; end: number }
declare global {
  interface Window { __sound: { pieces: Piece[]; ramps: [number, number][]; sinks: string[]; resolved: string[] }; __devices: { deviceId: string; label: string; kind: string }[]; __stopped: number }
}
/** Records what is sent to the output, and which device it goes to. */
const listen = (page: Page) => page.addInitScript(() => {
  window.__sound = { pieces: [], ramps: [], sinks: [], resolved: [] }
  const { start, stop } = AudioBufferSourceNode.prototype
  AudioBufferSourceNode.prototype.start = function (when = 0, offset = 0) {
    if (this.context instanceof AudioContext) window.__sound.pieces.push({ when, offset, end: 0 })
    return start.call(this, when, offset)
  }
  AudioBufferSourceNode.prototype.stop = function (when) {
    const last = window.__sound.pieces.at(-1)
    if (when && last && !last.end) last.end = when
    return stop.call(this, when)
  }
  const ramp = AudioParam.prototype.linearRampToValueAtTime
  AudioParam.prototype.linearRampToValueAtTime = function (value, time) {
    window.__sound.ramps.push([value, time])
    return ramp.call(this, value, time)
  }
})
const pieces = (s: Studio) => s.page.evaluate(() => window.__sound.pieces)
const clear = (s: Studio) => s.page.evaluate(() => { window.__sound.pieces = []; window.__sound.ramps = [] })
async function scrubSound(s: Studio, on: boolean) {
  await s.click('Settings')
  await s.dialog('Settings').getByLabel('Sound while scrubbing').setChecked(on)
  await s.page.keyboard.press('Escape')
}

test('[SND-01] dragging the playhead and frame steps play 80 ms from the new time, when that is chosen', async ({ studio: s, page }) => {
  await listen(page)
  await s.start('clip.mp4')
  await s.seek(1)
  await page.keyboard.press('ArrowRight')
  await page.waitForTimeout(150)
  expect(await pieces(s)).toEqual([])
  await scrubSound(s, true)
  // The first move only decodes.
  await page.keyboard.press('ArrowRight')
  await expect(async () => {
    await page.keyboard.press('ArrowRight')
    await page.waitForTimeout(80)
    expect((await pieces(s)).length).toBeGreaterThan(0)
  }).toPass()
  await clear(s)
  await page.keyboard.press('ArrowRight')
  await expect.poll(async () => (await pieces(s)).length).toBe(1)
  const [piece] = await pieces(s)
  const share = await page.locator('.cursor').evaluate((el) => parseFloat((el as HTMLElement).style.left) / 100)
  expect(Math.abs(piece.offset - share * 3)).toBeLessThan(0.002)
  expect(piece.end - piece.when).toBeCloseTo(0.08, 3)
  const ramps = await page.evaluate(() => window.__sound.ramps)
  const rise = ramps.find(([value, at]) => value === 1 && Math.abs(at - piece.when - 0.005) < 0.0001)
  expect(rise, 'fades in within 5 ms').toBeTruthy()
  expect(ramps.some(([value, at]) => value === 0 && Math.abs(at - piece.end) < 0.0001), 'and out').toBe(true)

  // A drag plays pieces at most every 60 ms, each from its place.
  await clear(s)
  const box = (await page.locator('.ruler').boundingBox())!
  await page.mouse.move(box.x + 100, box.y + 8)
  await page.mouse.down()
  const began = Date.now()
  for (let i = 1; i <= 40; i++) { await page.mouse.move(box.x + 100 + i * 5, box.y + 8); await page.waitForTimeout(8) }
  await page.mouse.up()
  const took = Date.now() - began, dragged = await pieces(s)
  expect(dragged.length).toBeGreaterThan(2)
  expect(dragged.length).toBeLessThanOrEqual(took / 60 + 1)
  for (const [i, one] of dragged.entries()) if (i) {
    expect(one.when - dragged[i - 1].when).toBeGreaterThan(0.045)
    expect(one.offset).toBeGreaterThan(dragged[i - 1].offset)
  }
  // Other jumps are silent, and so are a muted preview and the preview under the pointer.
  await clear(s)
  await page.keyboard.press('Home')
  await page.getByTitle(/^Preview under pointer/).click()
  await s.shots.first().hover({ position: { x: 200, y: 20 } })
  await page.waitForTimeout(150)
  expect(await pieces(s)).toEqual([])
  await page.getByTitle('Toggle audio').click()
  await page.keyboard.press('ArrowRight')
  await page.waitForTimeout(150)
  expect(await pieces(s)).toEqual([])
  await page.getByTitle('Toggle audio').click()
  // A muted track is not heard at the next move.
  await page.keyboard.press('ArrowRight')
  await expect.poll(async () => (await pieces(s)).length).toBe(1)
  await s.track('Video').getByRole('button', { name: /mute/i }).click()
  await clear(s)
  await page.waitForTimeout(80)
  await page.keyboard.press('ArrowRight')
  await page.waitForTimeout(150)
  expect(await pieces(s)).toEqual([])
  await page.reload()
  await s.idle()
  await s.click('Settings')
  await expect(s.dialog('Settings').getByLabel('Sound while scrubbing')).toBeChecked()
})

/** A 3 s video with sound while scrubbing, decoded. `x` is where the pointer aims at a time `part` of a picture away from that picture. */
async function scrubbing(s: Studio, page: Page) {
  await listen(page)
  await s.start('clip.mp4')
  await scrubSound(s, true)
  // The first move only decodes.
  await expect(async () => {
    await page.keyboard.press('ArrowRight')
    await page.waitForTimeout(80)
    expect((await pieces(s)).length).toBeGreaterThan(0)
  }).toPass()
  await page.waitForTimeout(100)
  await clear(s)
  const box = (await page.locator('.ruler').boundingBox())!, wide = box.width / 90
  expect(wide).toBeGreaterThan(8)
  return { y: box.y + 8, x: (picture: number, part = 0) => box.x + (picture + part) * wide }
}
/** After 100 ms, so that the 60 ms between two pieces are over. */
const move = async (page: Page, x: number, y: number) => {
  await page.mouse.move(x, y)
  await page.waitForTimeout(100)
}
/** Waits for the pieces to be at these pictures. */
const heard = (s: Studio, pictures: number[]) => expect(async () => {
  const offsets = (await pieces(s)).map(({ offset }) => offset)
  expect(offsets).toHaveLength(pictures.length)
  for (const [i, picture] of pictures.entries()) expect(Math.abs(offsets[i] - picture / 30)).toBeLessThan(0.002)
}).toPass()

test('[SND-04] while dragging, a sound comes with each new picture, also on the way back, and none while the playhead stays', async ({ studio: s, page }) => {
  const { x, y } = await scrubbing(s, page)
  await move(page, x(30, 0.1), y)
  await page.mouse.down()
  for (const part of [-0.2, 0.2]) await move(page, x(30, part), y)
  await heard(s, [])
  await move(page, x(31), y)
  await heard(s, [31])
  for (const part of [-0.2, 0.2, 0.1]) await move(page, x(31, part), y)
  await heard(s, [31])
  await move(page, x(32), y)
  await heard(s, [31, 32])
  await move(page, x(31), y)
  await heard(s, [31, 32, 31])
  for (const part of [-0.2, 0.2, 0.1]) await move(page, x(31, part), y)
  await heard(s, [31, 32, 31])
  await page.mouse.up()
  await page.waitForTimeout(100)
  await heard(s, [31, 32, 31])
})

test('[SND-05] the picture that a fast drag ends on sounds with the next small movement', async ({ studio: s, page }) => {
  const { x, y } = await scrubbing(s, page)
  await move(page, x(10), y)
  await page.mouse.down()
  // Five pictures at once, within the 60 ms that follow the first of them.
  await page.locator('.sequence').evaluate((el, places) => {
    for (const clientX of places) el.dispatchEvent(new PointerEvent('pointermove', { pointerId: 1, clientX, bubbles: true }))
  }, [11, 12, 13, 14, 15].map((picture) => x(picture)))
  await page.waitForTimeout(100)
  expect((await pieces(s)).filter(({ offset }) => Math.abs(offset - 15 / 30) < 0.002), 'the last picture did not sound').toEqual([])
  await clear(s)
  await move(page, x(15, 0.1), y)
  await heard(s, [15])
  await move(page, x(15, -0.1), y)
  await heard(s, [15])
  await page.mouse.up()
})

const outputs = (...names: string[]) => names.map((name) => ({ deviceId: 'id ' + name, label: name, kind: 'audiooutput' }))
/** Replaces the computer's devices. */
async function devices(page: Page, list: ReturnType<typeof outputs>) {
  await page.addInitScript((given) => {
    window.__devices = given
    window.__stopped = 0
    navigator.mediaDevices.enumerateDevices = async () => window.__devices as never
    navigator.mediaDevices.getUserMedia = async () => ({ getTracks: () => [{ stop: () => { window.__stopped++ } }] }) as never
    const proto = AudioContext.prototype as unknown as { setSinkId: (id: string) => Promise<void> }
    Object.defineProperty(proto, 'sinkId', { get() { return this.__sink ?? '' } })
    proto.setSinkId = async function (this: { __sink?: string }, id: string) {
      window.__sound.sinks.push(id)
      if (id === 'id Broken') throw new DOMException('No', 'NotFoundError')
      this.__sink = id
    }
  }, list)
}
const plug = (s: Studio, list: ReturnType<typeof outputs>) => s.page.evaluate((given) => {
  window.__devices = given
  navigator.mediaDevices.dispatchEvent(new Event('devicechange'))
}, list)
const select = (s: Studio) => s.dialog('Settings').getByLabel('Output device')
const names = (s: Studio) => select(s).locator('option').allInnerTexts()
const sinks = (s: Studio) => s.page.evaluate(() => window.__sound.sinks)

test('[SND-02] the chosen output device is used at once, kept, and replaced by the system default while it is away', async ({ studio: s, page }) => {
  await listen(page)
  await devices(page, [{ deviceId: 'default', label: 'Default - Speakers', kind: 'audiooutput' }, ...outputs('Speakers', 'Headphones')])
  await s.start('clip.mp4', 'quad.png', 'brown.png')
  await s.click('Settings')
  expect(await names(s)).toEqual(['System default', 'Speakers', 'Headphones'])
  await select(s).selectOption('Headphones')
  await page.keyboard.press('Escape')
  await page.getByTitle(/^Play( |$)/).click()
  await expect(page.getByTitle(/^Pause/)).toBeVisible()
  await expect.poll(() => sinks(s)).toEqual(['id Headphones'])
  // During playback the change takes effect and the picture goes on.
  await s.click('Settings')
  await select(s).selectOption('Speakers')
  await expect.poll(() => sinks(s)).toEqual(['id Headphones', 'id Speakers'])
  await select(s).selectOption('Headphones')
  await page.keyboard.press('Escape')
  await expect(page.getByTitle(/^Pause/)).toBeVisible()
  await plug(s, outputs('Speakers'))
  await expect(s.notice).toHaveText('"Headphones" is not connected. Sound plays on the system default.')
  await expect.poll(async () => (await sinks(s)).at(-1)).toBe('')
  await plug(s, outputs('Speakers', 'Headphones', 'Television'))
  await expect.poll(async () => (await sinks(s)).at(-1)).toBe('id Headphones')
  await s.click('Settings')
  expect(await names(s)).toEqual(['System default', 'Speakers', 'Headphones', 'Television'])
  await expect(select(s)).toHaveValue('id Headphones')
  await page.keyboard.press('Escape')
  // Only once per opening.
  await expect(s.notice).toHaveCount(0, { timeout: 8000 })
  await plug(s, outputs('Speakers'))
  await expect.poll(async () => (await sinks(s)).at(-1)).toBe('')
  await expect(s.notice).toHaveCount(0)
  expect(await page.evaluate(() => localStorage.getItem('mattcut-output-device'))).toBe('{"id":"id Headphones","name":"Headphones"}')
  await page.evaluate(() => localStorage.setItem('mattcut-output-device', '{"id":"id Old","name":"Old"}'))
  await page.reload()
  await expect(s.notice).toHaveText('"Old" is not connected. Sound plays on the system default.')
  // Opening the project does not clear it.
  await s.idle()
  await page.waitForTimeout(1000)
  await expect(s.notice).toHaveText('"Old" is not connected. Sound plays on the system default.')
  await s.click('Settings')
  await select(s).selectOption('System default')
  expect(await page.evaluate(() => localStorage.getItem('mattcut-output-device'))).toBe(null)
})

test('[SND-02] a missing output device and missing media are both told when the project opens', async ({ studio: s, page }) => {
  await devices(page, outputs('Speakers'))
  await s.start('clip.mp4')
  await s.click('Projects')
  const { path } = await s.download(() => s.click('Save file'))
  // Damage the video, as if this browser could not play it.
  const bytes = readFileSync(path), video = bytes.indexOf('ftyp')
  bytes.fill(0, video - 4, video + 30_000)
  await page.getByLabel('Open MattCut project').setInputFiles({ name: 'offline.mattcut', mimeType: 'application/octet-stream', buffer: bytes })
  await expect(page.getByText('Still preview · relink video')).toBeVisible()
  await s.idle()
  await s.saved()
  await page.evaluate(() => localStorage.setItem('mattcut-output-device', '{"id":"id Old","name":"Old"}'))
  await page.reload()
  await expect(s.notice).toHaveText('Video unavailable here. Relink it in Media or try Chrome. Only a still preview is shown. "Old" is not connected. Sound plays on the system default.')
})

test('[SND-03] hidden device names appear after the microphone is allowed', async ({ studio: s, page }) => {
  await listen(page)
  await devices(page, [{ deviceId: '', label: '', kind: 'audiooutput' }])
  await s.open()
  await s.click('Settings')
  expect(await names(s)).toEqual(['System default'])
  await page.evaluate(() => { window.__devices = [{ deviceId: 'id Broken', label: 'Broken', kind: 'audiooutput' }] })
  await s.click('Show device names')
  await expect.poll(() => names(s)).toEqual(['System default', 'Broken'])
  await expect(s.button('Show device names')).toHaveCount(0)
  expect(await page.evaluate(() => window.__stopped)).toBe(1)
  // A device that cannot be opened falls back as well.
  await select(s).selectOption('Broken')
  await page.keyboard.press('Escape')
  await page.getByTitle(/^Play( |$)/).click()
  await expect(s.notice).toHaveText('"Broken" is not connected. Sound plays on the system default.')
  await expect.poll(() => sinks(s)).toEqual(['id Broken'])
})

test('[SND-02] without setSinkId the choice is off and says why', async ({ studio: s, page }) => {
  await page.addInitScript(() => { delete (AudioContext.prototype as unknown as { setSinkId?: unknown }).setSinkId })
  await s.open()
  await s.click('Settings')
  await expect(select(s)).toBeDisabled()
  await expect(s.dialog('Settings')).toContainText("This browser always uses the system's output device.")
  await expect(s.button('Show device names')).toHaveCount(0)
})
