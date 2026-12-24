import { execFileSync } from 'node:child_process'
import type { Page } from '@playwright/test'
import { cue, layers, openProject, project, shot, small, tone } from '../project'
import { test, expect, frameBytes, patchWorker, type Draft, type Studio } from '../studio'

/** Loudness of a file in steps of a tenth of a second. */
function sounding(path: string, count: number) {
  const raw = execFileSync('ffmpeg', ['-v', 'error', '-i', path, '-ac', '1', '-ar', '48000', '-f', 'f32le', 'pipe:1'], { maxBuffer: 64 * 1024 * 1024 })
  const samples = new Float32Array(raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength - (raw.byteLength % 4)))
  return Array.from({ length: count }, (_, i) => {
    // The middle of each step, so that encoder padding at a cut does not count.
    const part = samples.slice(i * 4800 + 1600, i * 4800 + 3200)
    return Math.sqrt(part.reduce((sum, v) => sum + v * v, 0) / Math.max(1, part.length)) > 0.005
  })
}
const steps = (count: number, ...spans: [number, number][]) =>
  Array.from({ length: count }, (_, i) => spans.some(([from, to]) => i / 10 >= from - 0.01 && i / 10 < to - 0.01))
const canvasBytes = async (s: Studio) =>
  Buffer.from(await s.canvas.evaluate((canvas: HTMLCanvasElement) => {
    const copy = new OffscreenCanvas(canvas.width, canvas.height).getContext('2d', { willReadFrequently: true })!
    copy.drawImage(canvas, 0, 0)
    const { data } = copy.getImageData(0, 0, canvas.width, canvas.height)
    let text = ''
    for (let i = 0; i < data.length; i += 8192) text += String.fromCharCode(...data.subarray(i, i + 8192))
    return btoa(text)
  }), 'base64')

/** Every sound the preview starts, as [start, end] on the timeline. */
async function recordPreviewSound(page: Page) {
  await page.addInitScript(() => {
    const played: [number, number][] = []
    Object.assign(window, { played })
    const create = AudioContext.prototype.createBufferSource
    AudioContext.prototype.createBufferSource = function () {
      const node = create.call(this)
      const { start, stop } = node
      let from = 0
      node.start = (when = 0, ...rest) => { from = when; start.call(node, when, ...rest) }
      node.stop = (when) => { if (when) played.push([from, when]); stop.call(node, when) }
      return node
    }
  })
  return async () => {
    await page.evaluate(() => { (window as unknown as { played: unknown[] }).played.length = 0 })
    await page.keyboard.press('Home')
    await page.keyboard.press('Space')
    await expect(page.getByTitle('Pause (Space)')).toBeVisible()
    const read = () => page.evaluate(() => (window as unknown as { played: [number, number][] }).played)
    await expect.poll(async () => (await read()).length).toBeGreaterThan(0)
    await page.keyboard.press('Space')
    return read()
  }
}

/** Compares the preview with exported frames at some times, and all three ways to hear the project. */
async function agrees(s: Studio, times: number[], sound: [number, number][], playing: () => Promise<[number, number][]>) {
  const length = Math.round((await s.duration()) * 10)
  const played = await playing()
  const zero = Math.min(...played.map(([start]) => start)) - Math.min(...sound.map(([start]) => start))
  const round = (spans: [number, number][]) => spans.map((span) => span.map((v) => Math.round(v * 100) / 100)).sort((a, b) => a[0] - b[0] || a[1] - b[1])
  expect(round(played.map(([start, end]) => [start - zero, end - zero]))).toEqual(round(sound))
  const video = await s.exportVideo()
  await s.page.keyboard.press('Escape')
  await s.click('Export')
  const wav = await s.download(() => s.click('Save audio as WAV'))
  await s.page.keyboard.press('Escape')
  expect(sounding(wav.path, length), 'sound of the WAV').toEqual(steps(length, ...sound))
  expect(sounding(video.path, length), 'sound of the video').toEqual(steps(length, ...sound))
  for (const time of times) {
    await s.seek(time)
    await s.picture()
    // The frame the preview shows, not the exact time asked for.
    const [preview, exported] = [await canvasBytes(s), frameBytes(video.path, (await s.time()) + 0.01)]
    let sum = 0
    for (let i = 0, j = 0; i < preview.length; i += 4, j += 3)
      for (let channel = 0; channel < 3; channel++) sum += Math.abs(preview[i + channel] - exported[j + channel])
    expect(sum / (preview.length / 4) / 3, `preview and exported frame at ${time}s`).toBeLessThan(4)
  }
}

test('[TRK-01] gaps before the first shot and in the middle show the background, and preview, export and sound agree', async ({ studio: s, page }, info) => {
  test.slow()
  const playing = await recordPreviewSound(page)
  await s.open()
  await openProject(s, info, project({
    magnet: false, background: '#205880', transition: 'dissolve',
    tracks: [{ id: 'o', kind: 'overlay' }, { id: 't', kind: 'title' }],
    segments: [shot('m1', 'clip', 1, 2.5), shot('m2', 'quad', 3.5, 5), shot('m3', 'clip', 5, 6)],
    overlays: [shot('o1', 'brown', 0, 3, { track: 'o', ...small(-0.3, -0.3) })],
    texts: [cue('Title', 'title', 2, 4, { track: 't' })],
  }))
  for (const time of [0.5, 3.2]) {
    await s.seek(time)
    await s.expectPixel(0.9, 0.9, [32, 88, 128])
  }
  await s.expectPixel(0.2, 0.2, [32, 88, 128])
  await s.seek(0.5)
  await s.expectPixel(0.2, 0.2, [128, 64, 32])
  // The shot after the gap starts at once, without the project's dissolve.
  await s.seek(3.53)
  await s.expectPixel(0.1, 0.1, [254, 0, 0])
  await agrees(s, [0.5, 1.5, 2.8, 3.2, 3.6, 4.5, 5.5], [[1, 2.5], [5, 6]], playing)
})

test('[TRK-02] hidden, muted and disabled tracks and items: preview, export and sound agree', async ({ studio: s, page }, info) => {
  test.slow()
  const playing = await recordPreviewSound(page)
  await s.open()
  await openProject(s, info, project({
    background: '#205880',
    tracks: [
      { id: 'hidden', kind: 'overlay', hidden: true }, { id: 'muted', kind: 'overlay', muted: true },
      { id: 'text', kind: 'title' }, { id: 'quiet', kind: 'title', hidden: true },
      { id: 'sound', kind: 'audio' }, { id: 'silent', kind: 'audio', muted: true },
    ],
    segments: [shot('m1', 'quad', 0, 1), shot('m2', 'clip', 1, 2, { disabled: true }), shot('m3', 'quad', 2, 5)],
    overlays: [
      shot('unseen', 'clip', 2, 3, { track: 'hidden', ...small(-0.3, -0.3) }), shot('unheard', 'clip', 3, 4, { track: 'muted', ...small(0.3, -0.3) }),
      shot('off', 'clip', 4.2, 5, { track: 'muted', disabled: true, ...small(-0.3, 0.3) }),
    ],
    texts: [cue('Shown', 'title', 0, 2, { track: 'text' }), cue('Off', 'title', 2, 5, { track: 'text', disabled: true }), cue('Hidden', 'title', 0, 5, { track: 'quiet', position: 'top' })],
    audio: [
      tone('a', 0, 0.8, { track: 'sound' }), tone('b', 3.5, 4.5, { track: 'sound', disabled: true }), tone('c', 0, 2, { track: 'silent' }),
      tone('d', 4.5, 4.9, { track: 'sound' }),
    ],
  }))
  expect(await s.duration()).toBe(5)
  await s.seek(1.5)
  await s.expectPixel(0.1, 0.1, [32, 88, 128])
  await agrees(s, [0.5, 1.5, 2.5, 3.5, 4.6], [[0, 0.8], [2, 3], [4.5, 4.9]], playing)
})

const labels = (page: Page) => page.locator('.tracklabels [role=group]').evaluateAll((all) => all.map((e) => e.getAttribute('aria-label')))
const flag = (id: string, key: string) => (d: Draft) => !!d.tracks.find((t: Draft) => t.id === id)[key]

test('[TRK-03] rows run from titles over overlays to the main track, music and sound', async ({ studio: s, page }, info) => {
  await s.open()
  await openProject(s, info, layers())
  expect(await labels(page)).toEqual(['Title 2', 'Title 1', 'Caption 2', 'Caption 1', 'Overlay 2', 'Overlay 1', 'Video', 'Music', 'Audio 1', 'Audio 2'])
  const rows = await page.locator('.sequence > [data-track], .soundrow').evaluateAll((all) =>
    all.map((e) => [(e as HTMLElement).dataset.track ?? 'music', e.getBoundingClientRect().top] as const).sort((a, b) => a[1] - b[1]).map(([id]) => id))
  expect(rows).toEqual(['t2', 't1', 'c2', 'c1', 'o2', 'o1', 'main', 'music', 'a1', 'a2'])
  // The main track is in view although four text and two overlay rows lie above it.
  await expect(s.shots.first()).toBeInViewport({ ratio: 0.9 })
  const film = page.locator('.filmrow'), scroller = page.locator('.scroll'), ruler = page.locator('.ruler')
  const aligned = async () => {
    for (const [name, row] of [['Video', film], ['Audio 1', page.locator('[data-track=a1]')], ['Title 1', page.locator('[data-track=t1]')]] as const) {
      const [a, b] = [(await s.track(name).boundingBox())!, (await row.boundingBox())!]
      expect(Math.abs(a.y - b.y) + Math.abs(a.height - b.height), `${name} label and row`).toBeLessThan(1)
    }
  }
  const top = (await ruler.boundingBox())!.y
  for (const zoom of [false, true]) {
    if (zoom) await page.getByTitle('Zoom in').click()
    for (const y of [0, 50, 10_000]) {
      await scroller.evaluate((el, value) => { el.scrollTop = value }, y)
      await expect.poll(async () => page.locator('.tracklabels').evaluate((el) => el.scrollTop)).toBe(await scroller.evaluate((el) => el.scrollTop))
      await aligned()
      expect((await ruler.boundingBox())!.y).toBeCloseTo(top, 0)
    }
  }
  // A track button that is scrolled out of view comes into view on focus, and the rows follow.
  await s.track('Title 2').getByTitle('Hide track').focus()
  // The row is wider than the window at this zoom.
  await expect(page.locator('[data-track=t2]')).toBeInViewport({ ratio: 0.6 })
  await expect(s.track('Title 2').getByTitle('Hide track')).toBeInViewport({ ratio: 1 })
  await aligned()
})

test('[TRK-04] track buttons hide, mute and lock a track, and undo restores it', async ({ studio: s, page }, info) => {
  await s.open()
  await openProject(s, info, layers())
  for (const [name, id, buttons] of [
    ['Video', 'main', ['Hide', 'Mute', 'Lock']], ['Overlay 1', 'o1', ['Hide', 'Mute', 'Lock']], ['Title 2', 't2', ['Hide', 'Lock']],
    ['Caption 1', 'c1', ['Hide', 'Lock']], ['Audio 2', 'a2', ['Mute', 'Lock']],
  ] as const) {
    const label = s.track(name)
    expect(await label.getByRole('button').evaluateAll((all) => all.map((e) => (e as HTMLElement).title))).toEqual(buttons.map((b) => b + ' track'))
    for (const button of buttons) {
      const key = { Hide: 'hidden', Mute: 'muted', Lock: 'locked' }[button], off = { Hide: 'Show', Mute: 'Unmute', Lock: 'Unlock' }[button]
      await s.edits(flag(id, key), () => label.getByTitle(button + ' track').click(), true)
      if (button === 'Hide') await expect(s.item(id === 'main' ? 'm1' : id === 'o1' ? 'o-low' : id === 't2' ? 'Top title' : 'First caption').locator('..')).toHaveCSS('opacity', '0.4')
      await label.getByTitle(off + ' track').click()
      await s.expectDraft(flag(id, key), false)
    }
  }
})

test('[TRK-05] items on a locked track show a lock, can be selected and cannot be changed', async ({ studio: s, page }, info) => {
  await s.open()
  await openProject(s, info, layers())
  for (const [name, id, field] of [['Overlay 2', 'o-top', 'Length (s)'], ['Video', 'm2', 'Length (s)'], ['Title 1', 'Low title', 'Title text'], ['Audio 1', 's1', 'Start (s)']]) {
    await s.item(id).click()
    await expect(page.locator('.right').getByLabel(field).first()).toBeEnabled()
    await s.track(name).getByTitle('Lock track').click()
    await expect(s.item(id).locator('svg.lucide-lock-keyhole')).toBeVisible()
    await s.item(id).click()
    await expect(s.item(id)).toHaveAttribute('aria-pressed', 'true')
    await expect(page.locator('.right').getByText('Unlock the item or track to edit it.').first()).toBeVisible()
    await expect(page.locator('.right').getByLabel(field).first()).toBeDisabled()
    await s.saved()
    const before = await s.draft()
    await s.drag(s.item(id), 90)
    await page.keyboard.press('Delete')
    await expect(s.notice).toContainText(/Unlock the .*track first/)
    await s.saved()
    expect(await s.draft()).toMatchObject({ segments: before.segments, overlays: before.overlays, texts: before.texts, audio: before.audio })
    await s.track(name).getByTitle('Unlock track').click()
  }
})

test('[TRK-06] the magnet closes all gaps in one step, and refuses when a locked shot would move', async ({ studio: s, page }, info) => {
  await s.open()
  const segments = [shot('m1', 'quad', 1, 3), shot('m2', 'brown', 4, 6), shot('m3', 'quad', 6, 7)]
  await openProject(s, info, project({ magnet: false, segments }))
  const magnet = page.getByTitle('Main track magnet')
  const state = (d: Draft) => [d.magnet, ...d.segments.map((x: Draft) => [x.start, x.end])]
  await expect(magnet).toHaveAttribute('aria-pressed', 'false')
  await s.edits(state, () => magnet.click(), [true, [0, 2], [2, 4], [4, 5]])
  await expect(magnet).toHaveClass(/lit/)
  await s.edits(state, () => magnet.click(), [false, [0, 2], [2, 4], [4, 5]])
  await openProject(s, info, project({ magnet: false, segments: [segments[0], { ...segments[1], locked: true }] }))
  await magnet.click()
  await expect(s.notice).toContainText('Unlock later shots before shifting their timing.')
  await expect(magnet).toHaveAttribute('aria-pressed', 'false')
})

test('[TL-13] the music row button mutes the music in the project', async ({ studio: s }) => {
  await s.start('quad.png')
  await expect(s.track('Music').getByTitle('Mute music')).toBeDisabled()
  await s.import('beats.wav')
  await s.edits((d) => !!d.musicMix?.mute, () => s.track('Music').getByTitle('Mute music').click(), true)
  await s.track('Music').getByTitle('Unmute music').click()
  await s.expectDraft((d) => !!d.musicMix?.mute, false)
})

for (const [width, height] of [[1440, 900], [1024, 768], [390, 844]])
  test(`[TRK-07] a notice stays above the timeline at ${width}x${height}`, async ({ studio: s, page }, info) => {
    await page.setViewportSize({ width, height })
    await s.open()
    await openProjectAt(s, info, width)
    await page.keyboard.press('Control+v')
    await expect(s.notice).toBeVisible()
    const [notice, timeline, preview] = await Promise.all(['.notice', '.timeline', '.preview'].map((name) => page.locator(name).boundingBox()))
    expect(notice!.y + notice!.height).toBeLessThan(timeline!.y)
    expect(notice!.y).toBeGreaterThan(preview!.y + preview!.height / 2)
    expect(notice!.x).toBeGreaterThanOrEqual(preview!.x - 8)
    expect(notice!.x + notice!.width).toBeLessThanOrEqual(preview!.x + preview!.width + 8)
    // In the narrow layout the notice also shows over the other two tabs.
    if (width === 390) {
      await s.click('Tools')
      await expect(s.notice).toBeInViewport({ ratio: 1 })
      expect(await page.locator('.tracklabels').evaluate((el) => el.getBoundingClientRect().width)).toBe(36)
      await expect(page.locator('.tracklabels button').first()).toBeHidden()
    } else expect(await page.locator('.tracklabels').evaluate((el) => el.getBoundingClientRect().width)).toBe(156)
  })
async function openProjectAt(s: Studio, info: Parameters<typeof openProject>[1], width: number) {
  if (width > 800) return openProject(s, info, layers())
  await s.page.getByTitle('Projects and file options').click()
  const path = info.outputPath('small.mattcut')
  ;(await import('node:fs')).writeFileSync(path, layers())
  await s.page.getByLabel('Open MattCut project').setInputFiles(path)
  await s.idle()
  await expect(s.shots).toHaveCount(3)
}

test('[TRK-08] the export size of a project that is too large for this browser is shown in full', async ({ studio: s, page }, info) => {
  await patchWorker(page, `VideoEncoder.isConfigSupported = async (config) => ({ config, supported: config.height < 2000 })`)
  await s.open()
  await openProject(s, info, project({ resolution: 2160, segments: [shot('m1', 'quad', 0, 1)] }))
  await s.click('Export')
  const size = s.dialog('Export video').getByLabel('Resolution')
  await expect(size.locator('option:checked')).toHaveText('3840 × 2160 (not supported here)')
  const [text, room] = await size.evaluate((select: HTMLSelectElement) => {
    const style = getComputedStyle(select), context = new OffscreenCanvas(1, 1).getContext('2d')!
    context.font = style.font
    return [context.measureText(select.selectedOptions[0].text).width, select.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight)]
  })
  expect(text).toBeLessThan(room)
})
