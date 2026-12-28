import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import type { Page } from '@playwright/test'
import { test, expect, frameBytes, type Draft, type RGB, type Studio } from '../studio'
import { notOfTheOwner } from '../paths'
import { cue, expectCompound, layers, makeCompound, newCompound, openProject, project, shot, small, tone } from '../project'

/** Two compounds inside each other. The outer one lasts 4 s, and 660 Hz sound from 0 to 2 s. */
const nested = [
  {
    id: 'Outer', duration: 4,
    scene: {
      tracks: [{ id: 'o', kind: 'overlay' }, { id: 't', kind: 'title' }, { id: 'a', kind: 'audio' }],
      segments: [shot('in quad', 'quad', 0, 1), shot('in inner', 'Inner', 1, 3, { transition: 'dissolve', transitionDuration: 0.5 }), shot('in brown', 'brown', 3, 4)],
      overlays: [shot('in small', 'quad', 0.5, 2.5, { track: 'o', ...small(0.3, 0.3) })], texts: [cue('Inside', 'title', 0, 4, { track: 't' })],
    },
    audio: [tone('in tone', 0, 2, { track: 'a' })],
  },
  { id: 'Inner', duration: 2, scene: { segments: [shot('in clip', 'clip', 0, 2, { offset: 0.5, mix: { mute: true } })] } },
]
const look = { cropLeft: 0.1, cropTop: 0.2, rotation: 5, saturation: 0.6, fit: 'fit' }

test('[CMP-05][CMP-06] speed, offset, crop, keyframes, transition and fades of a compound agree in preview, export and sound', async ({ studio: s, page }, info) => {
  test.setTimeout(120_000)
  await s.open()
  await openProject(s, info, project({
    compounds: nested, tracks: [{ id: 'o1', kind: 'overlay' }],
    segments: [
      shot('start', 'brown', 0, 1),
      shot('main', 'Outer', 1, 2.5, {
        offset: 0.5, speed: 2, visual: look, transition: 'wipe-left', transitionDuration: 0.4, mix: { volume: 0.5, fadeIn: 0.2 },
        visualKeyframes: [{ time: 0, x: -0.1 }, { time: 1.5, x: 0.1 }],
      }),
      shot('end', 'quad', 2.5, 4, { transition: 'dissolve', transitionDuration: 0.6 }),
    ],
    overlays: [shot('over', 'Outer', 2.6, 4, { track: 'o1', offset: 1, visual: { fit: 'fit', scale: 0.4, x: 0.25, y: 0.25, opacity: 0.8 }, mix: { mute: true } })],
  }))
  const inWorker = await s.exportVideo()
  await page.getByRole('button', { name: 'Close' }).first().click()
  // Without its worker the export runs on the page.
  await page.route('**/export-worker-*.js', (route) => route.abort())
  s.allow(/export-worker|ERR_FAILED/)
  const onPage = await s.exportVideo()
  await page.getByRole('button', { name: 'Close' }).first().click()

  const points = Array.from({ length: 60 }, (_, i) => [((i % 10) + 0.55) / 10, (Math.floor(i / 10) + 0.55) / 6])
  for (const frame of [15, 35, 45, 60, 70, 85, 105]) {
    const time = frame / 30
    const [a, b] = [inWorker, onPage].map(({ path }) => // The first frame that begins after this time.
      frameBytes(path, time - 0.01))
    let apart = 0
    for (let i = 0; i < a.length; i++) if (Math.abs(a[i] - b[i]) > 16) apart++
    expect(apart / a.length, `worker and page at ${time} s`).toBeLessThan(0.005)
    await s.toFrame(frame)
    await expect.poll(async () => {
      const shown = await s.canvas.evaluate((canvas: HTMLCanvasElement, points) => {
        const copy = new OffscreenCanvas(canvas.width, canvas.height).getContext('2d')!
        copy.drawImage(canvas, 0, 0)
        return points.map(([x, y]) => [...copy.getImageData(Math.floor(x * canvas.width), Math.floor(y * canvas.height), 1, 1).data.slice(0, 3)])
      }, points) as RGB[]
      return points.filter(([x, y], i) => {
        const at = (Math.floor(y * 720) * 1280 + Math.floor(x * 1280)) * 3
        return shown[i].some((value, channel) => Math.abs(value - a[at + channel]) > 24)
      }).length
      // A point can lie on an edge, which the encoder softens.
    }, { message: `preview and file at ${time} s` }).toBeLessThanOrEqual(3)
  }

  const raw = execFileSync('ffmpeg', ['-v', 'error', '-i', inWorker.path, '-ac', '1', '-ar', '48000', '-f', 'f32le', 'pipe:1'], { maxBuffer: 1e8 })
  const samples = new Float32Array(raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.length))
  const part = (from: number, to: number) => samples.subarray(from * 48000, to * 48000)
  const loud = (from: number, to: number) => Math.sqrt(part(from, to).reduce((sum, one) => sum + one * one, 0) / part(from, to).length)
  const crossings = part(1.3, 1.6).reduce((count, one, i, all) => count + (i && one > 0 !== all[i - 1] > 0 ? 1 : 0), 0)
  expect(crossings / 0.6).toBeGreaterThan(1300)
  expect(crossings / 0.6).toBeLessThan(1340)
  // 0.5 s to 2 s of the tone, twice as fast, ends 0.75 s after the start of the shot.
  expect([loud(0, 0.95), loud(1.85, 4)].every((one) => one < 0.001)).toBe(true)
  expect(loud(1, 1.05) / loud(1.3, 1.6)).toBeLessThan(0.3)
  expect(loud(1.3, 1.6)).toBeGreaterThan(0.02)
})

test('[CMP-05] a compound at 2x whose beginning was cut off between two samples plays and exports', async ({ studio: s, page }, info) => {
  await s.open()
  await openProject(s, info, project({ compounds: nested, segments: [shot('main', 'Outer', 0, 1.8701, { speed: 2, offset: 0.00001 })] }))
  // The offset puts the cut between two samples, though it is made on a whole frame.
  await s.seek(0.5)
  await page.keyboard.press('b')
  await s.expectDraft((d) => d.segments.length, 2)
  await s.item('main').click({ position: { x: 12, y: 8 } })
  await page.keyboard.press('Delete')
  await s.expectDraft((d) => d.segments.map(({ start }: Draft) => start), [0])
  const { offset } = (await s.draft()).segments[0], part = (offset * 48000) % 1
  expect(Math.min(part, 1 - part), `the cut at ${offset} s lies between two samples`).toBeGreaterThan(0.01)

  await page.keyboard.press('Home')
  await page.getByTitle('Play (Space)').click()
  await expect.poll(() => s.time()).toBeGreaterThan(0.5)
  await expect(page.getByTitle('Play (Space)')).toBeVisible()
  await s.click('Export')
  const dialog = s.dialog('Export video'), saved = page.waitForEvent('download')
  await s.click('Save audio as WAV')
  const path = await Promise.race([saved.then((file) => file.path()), dialog.getByRole('alert').innerText({ timeout: 0 })])
  expect(path, 'a file, not a message').toMatch(/^([A-Z]:)?[\\/]/)
  const raw = execFileSync('ffmpeg', ['-v', 'error', '-i', path, '-ac', '1', '-ar', '48000', '-f', 'f32le', 'pipe:1'])
  const samples = new Float32Array(raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.length)).subarray(0, 0.3 * 48000)
  // The tone of 660 Hz is heard from the first moment, twice as high.
  const crossings = samples.reduce((count, one, i) => count + (i && one > 0 !== samples[i - 1] > 0 ? 1 : 0), 0)
  expect(crossings / 0.6).toBeGreaterThan(1300)
  expect(crossings / 0.6).toBeLessThan(1340)
  await page.keyboard.press('Escape')
  await s.exportVideo()
})

const menu = (page: Page) => page.getByRole('menu', { name: 'Selected items' })
const entry = (page: Page, name: string) => menu(page).getByRole('menuitem', { name })
const inner = (d: Draft, name = 'Compound 1') => d.otherSequences.find((one: Draft) => one.name === name)?.timeline
const spans = (list: Draft[]) => list.map(({ start, end }) => [+start.toFixed(3), +end.toFixed(3)])
const chosen = (page: Page) => page.locator('[data-item].selected')
/** Every new command is one step, and undo and redo bring back exactly the states around it. */
async function oneStep(s: Studio, before: Draft) {
  const strip = ({ activeSequence: _, updated: __, revision: ___, ...d }: Draft) => d
  const after = await s.draft()
  await s.page.keyboard.press('Control+z')
  await s.saved()
  expect(strip(await s.draft())).toEqual(strip(before))
  await s.page.keyboard.press('Control+y')
  await s.saved()
  expect(strip(await s.draft())).toEqual(strip(after))
}

test('[CMP-07][CMP-08] Alt+G makes a compound clip and Alt+Shift+G breaks it apart, each in one step', async ({ studio: s, page }, info) => {
  await s.open()
  await openProject(s, info, layers())
  await s.item('m2').click()
  for (const id of ['m3', 'Second caption', 'o-late', 's2']) await s.item(id).click({ modifiers: ['Control'], position: { x: 12, y: 8 } })
  await expect(s.button('Make compound clip', page.locator('.selection'))).toHaveAttribute('title', 'Make compound clip (Alt+G)')
  let before = await s.draft()
  await page.keyboard.press('Alt+g')
  await s.expectDraft((d) => spans(d.segments), [[0, 3], [3, 10]])
  await s.expectDraft((d) => [inner(d).segments, inner(d).overlays, inner(d).texts, inner(d).audio].map(spans), [[[0, 3], [3, 7]], [[2, 4]], [[0, 2]], [[1, 3]]])
  await expect(chosen(page)).toHaveCount(1)
  await expect(chosen(page)).toContainText('Compound 1')
  await expect(chosen(page).getByLabel('Compound clip')).toBeVisible()
  // The picture of the first shot inside, not an empty one.
  expect(await chosen(page).locator('.stripframes').evaluate((el) => getComputedStyle(el).backgroundImage)).toMatch(/^url\("(data|blob):/)
  await oneStep(s, before)

  await page.locator('.filmstrip', { hasText: 'Compound 1' }).click()
  before = await s.draft()
  await expect(page.locator('.shotTitle')).toContainText('Compound clip · 7')
  await expect(s.button('Break apart', page.locator('.shotPanel'))).toHaveAttribute('title', 'Break apart (Alt+Shift+G)')
  await page.keyboard.press('Alt+Shift+G')
  await s.expectDraft((d) => [d.segments, d.overlays, d.texts, d.audio].map((list) => spans(list).sort((a, b) => a[0] - b[0])), [
    [[0, 3], [3, 6], [6, 10]], [[0.5, 2.5], [1, 4], [5, 7]], [[0, 2], [0, 3], [1, 3], [2, 5], [3, 5]], [[0.5, 2.5], [1, 3], [4, 6]],
  ])
  await expect(chosen(page)).toHaveCount(5)
  await oneStep(s, before)
})

test('[CMP-07][CMP-08] what stands against making or breaking apart is said', async ({ studio: s, page }, info) => {
  await s.open()
  await openProject(s, info, layers({
    compounds: [{ id: 'Gaps', duration: 4, scene: { magnet: false, segments: [shot('in a', 'quad', 0, 1), shot('in b', 'brown', 2, 4)] } }],
    segments: [shot('m1', 'clip', 0, 3), shot('m2', 'quad', 3, 6, { locked: true }), shot('m3', 'brown', 6, 7), shot('gaps', 'Gaps', 7, 10, { speed: 0.5, visual: { scale: 0.5 } }), shot('last', 'quad', 10, 11)],
  }))
  const pick = async (first: string, ...rest: string[]) => {
    await s.item(first).click({ position: { x: 12, y: 8 } })
    for (const id of rest) await s.item(id).click({ modifiers: ['Control'], position: { x: 12, y: 8 } })
  }
  for (const [ids, message] of [
    [['m1', 'm3'], 'Select shots that follow each other.'],
    [['m3', 'o-low'], 'The selected items must lie within the time of the selected shots.'],
    [['s1'], 'Select at least one shot, overlay or text.'],
    [['m2'], 'Unlock this item first.'],
  ] as const) {
    await pick(ids[0], ...ids.slice(1))
    await page.keyboard.press('Alt+g')
    await expect(s.notice).toHaveText(message)
  }
  await pick('gaps')
  await page.keyboard.press('Alt+Shift+G')
  await expect(s.notice).toHaveText('Set the speed of this compound clip to 1x first.')
  await page.locator('.shotPanel').getByLabel('Speed').selectOption('1')
  await s.expectDraft((d) => d.segments[3].speed, 1)
  await page.keyboard.press('Alt+Shift+G')
  await expect(s.notice).toHaveText("The main track magnet was turned off, because the clip has gaps. The compound clip's own look and sound settings were removed.")
  await s.expectDraft((d) => d.magnet, false)
})

test('[CMP-09][CMP-10] a compound opens with Enter, a double-click and from the menu, and going back keeps the place', async ({ studio: s, page }, info) => {
  await s.open()
  await openProject(s, info, project({ compounds: nested, segments: [shot('start', 'brown', 0, 1), shot('main', 'Outer', 1, 3, { offset: 0.5 }), shot('end', 'quad', 3, 4)], markers: [2.2] }))
  const back = page.locator('.sequence-back'), open = page.locator('.sequence-open')
  await s.seek(1.8)
  await s.item('main').focus()
  await page.keyboard.press('Enter')
  await expect(open).toHaveText('Outer')
  await expect(back).toBeFocused()
  await expect(back).toHaveText('Back to Timeline 1')
  await expect(page.getByRole('button', { name: /^Timelines/ })).toHaveCount(0)
  await s.expectTime(1.3)
  // One level deeper, with a double-click.
  await s.item('in inner').dblclick()
  await expect(open).toHaveText('Inner')
  await expect(back).toHaveText('Back to Outer')
  await s.seek(1.5)
  await back.click()
  await expect(open).toHaveText('Outer')
  await s.expectTime(2.5)
  await expect(s.item('in inner')).toHaveAttribute('aria-pressed', 'true')
  await expect(s.item('in inner')).toBeFocused()
  // Outside of what the shot shows, the playhead of the outer timeline stays.
  await s.seek(3.5)
  await back.press('Enter')
  await expect(page.getByRole('button', { name: /^Timelines/ })).toBeVisible()
  await s.expectTime(1.8)
  await expect(s.item('main')).toBeFocused()

  await page.keyboard.press('Shift+F10')
  await expect(entry(page, 'Open compound clip')).toContainText('Enter')
  await entry(page, 'Open compound clip').press('Enter')
  await expect(open).toHaveText('Outer')
  await page.locator('.sequence-rename').click()
  await page.getByLabel('Timeline name').fill('Opening')
  await page.keyboard.press('Enter')
  await expect(open).toHaveText('Opening')
  await expect(page.locator('.sequence-rename')).toBeFocused()
  // A project opens outside of its compounds.
  await s.saved()
  await page.reload()
  await s.idle()
  await expect(s.item('main')).toContainText('Opening')
  await expect(back).toHaveCount(0)
})

test('[CMP-11] an edit inside changes the length of whole shots, in one step across opening and going back', async ({ studio: s, page }, info) => {
  const segments = [shot('whole', 'Outer', 0, 4), shot('part', 'Outer', 4, 7, { offset: 1 }), shot('end', 'quad', 7, 8)]
  const file = (more: Draft = {}) => project({ compounds: [{ ...nested[0], scene: { ...nested[0].scene, texts: [] } }, nested[1]], segments, ...more })
  await s.open()
  await openProject(s, info, file())
  const before = await s.draft()
  await s.item('whole').dblclick()
  await s.item('in brown').click()
  await page.keyboard.press('Delete')
  await s.expectDraft((d) => spans(d.segments), [[0, 3], [3, 5], [5, 6]], 'the whole one and the one past the end')
  await page.keyboard.press('Control+z')
  await s.expectDraft((d) => d.segments, before.segments)
  await expect(page.locator('.sequence-open'), 'still inside').toHaveText('Outer')
  await page.keyboard.press('Control+y')
  await page.locator('.sequence-back').click()
  await expect(s.shots).toHaveCount(3)
  // Back out of the compound, the steps lead through it again.
  await page.keyboard.press('Control+z')
  await expect(page.locator('.sequence-open')).toHaveText('Outer')
  await page.keyboard.press('Control+z')
  await page.keyboard.press('Control+z')
  await expect(page.locator('.sequence-open')).toHaveCount(0)
  await s.expectDraft((d) => d.segments, before.segments)

  await openProject(s, info, file({ segments: [{ ...segments[0], locked: true }, ...segments.slice(1)] }))
  await s.item('part').dblclick({ position: { x: 40, y: 8 } })
  await s.item('in brown').click()
  await page.keyboard.press('Delete')
  await expect(s.notice).toHaveText('Unlock this shot first.')
  await expect(s.item('in brown')).toBeVisible()
})

test('[CMP-12] commands that need a file are off for a compound, and say why', async ({ studio: s, page }, info) => {
  await s.open()
  await openProject(s, info, project({ compounds: nested, segments: [shot('a', 'Outer', 0, 4), shot('b', 'clip', 4, 6)] }))
  await s.item('a').click()
  const reason = 'Open the compound clip to do this.'
  for (const name of ['Freeze frame', 'Split at scene changes']) {
    await expect(s.button(name, page.locator('.shotPanel'))).toBeDisabled()
    await expect(s.button(name, page.locator('.shotPanel'))).toHaveAttribute('title', reason)
  }
  await s.tool('Audio')
  await expect(s.button('Extract to audio clip')).toBeDisabled()
  await expect(s.button('Extract to audio clip')).toHaveAttribute('title', reason)
  await s.item('a').click({ button: 'right' })
  for (const name of ['Freeze frame', 'Split at scene changes', 'Sync by sound']) await expect(entry(page, name)).toHaveAttribute('title', reason)
  await page.keyboard.press('Escape')
  await s.item('b').click({ modifiers: ['Control'] })
  await expect(s.button('Sync by sound', page.locator('.selection'))).toHaveAttribute('title', reason)
  // Compounds are not among the sources.
  await expect(page.locator('footer')).toContainText('3 sources')
})

test('[CMP-13] a copy is independent, and both halves of a split compound share their timeline', async ({ studio: s, page }, info) => {
  await s.open()
  await openProject(s, info, project({ compounds: nested, segments: [shot('a', 'Outer', 0, 4)] }))
  await s.item('a').click()
  await page.keyboard.press('Control+d')
  await s.expectDraft((d) => [new Set(d.segments.map((one: Draft) => one.clipId)).size, d.otherSequences.map((one: Draft) => one.name)], [2, ['Outer', 'Inner', 'Inner copy', 'Outer copy']])
  await s.item('a').click()
  await s.seek(2)
  await page.keyboard.press('b')
  await s.expectDraft((d) => d.segments.map((one: Draft) => one.clipId === 'Outer'), [true, true, false])
  await s.item('a').dblclick()
  await s.item('in quad').click()
  await page.keyboard.press('v')
  await s.saved()
  await page.locator('.sequence-back').click()
  await s.expectDraft((d) => ['Outer', 'Outer copy'].map((name) => !!inner(d, name).segments[0].disabled), [true, false])
})

test('[CMP-14] on a phone a compound is made, opened and left with the keyboard alone', async ({ studio: s, page }, info) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await s.open()
  await openProject(s, info, layers())
  await s.item('m2').focus()
  await page.keyboard.press('Enter')
  await page.keyboard.press('Shift+F10')
  await entry(page, 'Make compound clip').press('Enter')
  const made = page.locator('.filmstrip', { hasText: 'Compound 1' })
  await made.locator('button').focus()
  await page.keyboard.press('Enter')
  await expect(page.locator('.sequence-back')).toBeFocused()
  await page.keyboard.press('Tab')
  await expect(page.locator('.sequence-rename')).toBeFocused()
  await page.keyboard.press('Shift+Tab')
  await page.keyboard.press('Enter')
  await expect(made.locator('button')).toBeFocused()
  await page.keyboard.press('Alt+Shift+G')
  await expect(made).toHaveCount(0)
  await expect(s.shots).toHaveCount(3)
})

/** What a project holds, apart from its own id, the files and where the playhead was. */
const contents = ({ segments, overlays, texts, audio, tracks, clips, otherSequences }: Draft) => ({
  segments, overlays, texts, tracks, clips: clips.map(({ id, kind, name, duration, sequence, width, height }: Draft) => ({ id, kind, name, duration, sequence, width, height })),
  audio: audio.map(({ file: _, ...one }: Draft) => one),
  inner: (otherSequences ?? []).map(({ id, name, compound, multicam, timeline }: Draft) => ({ id, name, compound, multicam, segments: timeline.segments, overlays: timeline.overlays, texts: timeline.texts, tracks: timeline.tracks })),
})
const manifest = (path: string) => {
  const data = readFileSync(path)
  return JSON.parse(data.subarray(12, 12 + data.readUInt32BE(8)).toString())
}
async function saveFile(s: Studio) {
  await s.click('Projects')
  const { path } = await s.download(() => s.click('Save file'))
  await s.page.keyboard.press('Escape')
  return path
}

test('[CMP-15] nested compounds, the halves of a split one and a multicamera clip with switches survive a reload and a file', async ({ studio: s, page }, info) => {
  await s.open()
  await openProject(s, info, project({
    compounds: [...nested, {
      id: 'Cameras', duration: 6, multicam: { sound: 'a' },
      scene: { tracks: [{ id: 'a', kind: 'overlay' }, { id: 'b', kind: 'overlay' }], overlays: [shot('in a', 'clip', 0, 6, { track: 'a' }), shot('in b', 'quad', 0, 6, { track: 'b' })] },
    }],
    segments: [shot('whole', 'Outer', 0, 4), shot('cams', 'Cameras', 4, 10, { angle: 'a' })],
  }))
  await s.item('whole').click()
  await s.seek(2)
  await page.keyboard.press('b')
  await s.expectDraft((d) => d.segments.length, 3)
  await s.item('cams').click({ position: { x: 12, y: 8 } })
  await s.button('Angles').click()
  await s.seek(6)
  await page.keyboard.press('Shift+Digit2')
  await s.expectDraft((d) => d.segments.map((one: Draft) => [one.clipId, +one.end.toFixed(2), one.angle]), [['Outer', 2, null], ['Outer', 4, null], ['Cameras', 6, 'a'], ['Cameras', 10, 'b']].map((row) => row.map((one) => one ?? undefined)))
  await s.saved()
  const before = contents(await s.draft())
  await page.reload()
  await s.idle()
  await expect(s.shots).toHaveCount(4)
  expect(contents(await s.draft())).toEqual(before)
  const path = await saveFile(s)
  await openProject(s, info, readFileSync(path), 'again.mattcut')
  await expect(s.shots).toHaveCount(4)
  expect(contents(await s.draft())).toEqual(before)
})

test('[CMP-15] the file of a new project with a compound clip opens again when the playhead is at the beginning', async ({ studio: s }, info) => {
  notOfTheOwner({ 'The project file': info.outputPath('again.mattcut') })
  await newCompound(s)
  const { id } = await s.draft()
  await openProject(s, info, readFileSync(await saveFile(s)), 'again.mattcut')
  expect((await s.draft()).id, 'the file is open').not.toBe(id)
  await expectCompound(s)
})

test('[CMP-15] a new project with a compound clip opens again in a browser that stores no files', async ({ studio: s, page }) => {
  await page.addInitScript(() => {
    const put = IDBObjectStore.prototype.put
    IDBObjectStore.prototype.put = function (value, ...key) {
      if (!('packed' in value) && value.clips?.some((c: { file?: File }) => c.file)) throw new DOMException('No files here', 'DataCloneError')
      if ('packed' in value) {
        const { activeSequence } = JSON.parse(new TextDecoder().decode(new Uint8Array(value.packed, 12, new DataView(value.packed).getUint32(8))))
        if (!activeSequence?.playhead) document.documentElement.dataset.atBeginning = value.changed
      }
      return put.call(this, value, ...key)
    }
  })
  await makeCompound(s)
  const { updated } = await s.draft()
  await page.keyboard.press('Home')
  // A moved playhead is stored a moment after it rests, and the page does not say so.
  await expect.poll(async () => {
    const { updated: now } = await s.draft()
    return now > updated && (await page.locator('html').getAttribute('data-at-beginning')) === String(now)
  }, { message: 'the playhead at the beginning is stored' }).toBe(true)
  const draft = await s.draft()
  expect('packed' in draft).toBe(true)
  await page.reload()
  await s.idle()
  await expectCompound(s)
  await s.saved()
  expect((await s.draft()).id).toBe(draft.id)
})

test('[CMP-16] a file from before compound clips opens and is saved without any new field', async ({ studio: s, page }, info) => {
  await s.open()
  const data = layers({ sequences: [{ id: 'two', name: 'Second cut', playhead: 0, song: null, audio: [], scene: { ratio: '16:9', transition: 'cut', zoom: false, emphasis: 'all', beats: [], duration: 2, magnet: true, follow: { text: false, audio: false, overlay: false }, options: { every: 4, strongOnly: false, minDuration: 0.2, maxDuration: 8, seed: 0 }, tracks: [{ id: 'main', kind: 'main' }], segments: [shot('other', 'brown', 0, 2)], overlays: [], texts: [] } }] })
  const given = JSON.parse(data.subarray(12, 12 + data.readUInt32BE(8)).toString())
  await openProject(s, info, data)
  const saved = manifest(await saveFile(s))
  for (const part of ['segments', 'overlays', 'texts', 'tracks']) expect(saved.scene[part], part).toMatchObject(given.scene[part])
  expect(saved.sequences.map((one: Draft) => [one.name, one.scene.segments.length])).toEqual([['Second cut', 1]])
  expect(JSON.stringify(saved)).not.toMatch(/"(compound|multicam|angle|sequence)":/)
  await expect(page.locator('.sequence-trigger')).toHaveText('Timeline 1')
})

test('[CMP-17] a locked track refuses every compound and multicamera command', async ({ studio: s, page }, info) => {
  const cameras = {
    id: 'Cameras', duration: 4, multicam: { sound: 'a' },
    scene: { tracks: [{ id: 'a', kind: 'overlay' }, { id: 'b', kind: 'overlay' }], overlays: [shot('in a', 'clip', 0, 4, { track: 'a' }), shot('in b', 'quad', 0, 4, { track: 'b' })] },
  }
  const file = project({
    compounds: [{ ...nested[0], scene: { ...nested[0].scene, texts: [] } }, nested[1], cameras], tracks: [{ id: 'o1', kind: 'overlay', locked: true }],
    segments: [shot('free', 'clip', 0, 1), shot('last', 'brown', 1, 8)],
    overlays: [shot('comp', 'Outer', 0, 4, { track: 'o1' }), shot('cams', 'Cameras', 4, 6, { track: 'o1', angle: 'a' }), shot('video', 'clip', 6, 7, { track: 'o1' })],
  })
  await s.open()
  await openProject(s, info, file)
  const before = contents(await s.draft())
  const refused = async (act: () => Promise<unknown>) => {
    await act()
    await expect(s.notice).toHaveText(/^Unlock (this|the) (track|item|shot) first\.$/)
    await s.notice.getByTitle('Dismiss').click()
  }
  await s.item('comp').click()
  await refused(() => page.keyboard.press('Alt+g'))
  await refused(() => page.keyboard.press('Alt+Shift+G'))
  await s.item('cams').click()
  await s.button('Angles').click()
  await s.seek(5)
  await refused(() => page.keyboard.press('2'))
  await refused(() => page.keyboard.press('Shift+Digit2'))
  await s.item('video').click()
  await s.item('free').click({ modifiers: ['Control'] })
  await refused(() => s.button('Make multicamera clip', page.locator('.selection')).click())
  // Inside, the length would change on the locked track.
  await s.item('comp').dblclick()
  await s.item('in quad').click()
  await page.keyboard.press('Delete')
  await expect(s.notice).toHaveText(/^Unlock (this|the) (track|item|shot) first\.$/)
  await page.locator('.sequence-back').click()
  await s.saved()
  expect(contents(await s.draft())).toEqual(before)
})

test('[CMP-18] media that is only used inside a compound cannot be removed', async ({ studio: s, page }, info) => {
  await s.open()
  await openProject(s, info, project({ compounds: nested, segments: [shot('a', 'Outer', 0, 4)] }))
  const before = contents(await s.draft())
  await page.getByRole('button', { name: 'Remove brown.png' }).click()
  await expect(s.notice).toHaveText('This source is still in use on another timeline.')
  await s.saved()
  expect(contents(await s.draft())).toEqual(before)
})
