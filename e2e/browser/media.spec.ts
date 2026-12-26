import type { Page } from '@playwright/test'
import { test, expect, fixture, framePixel, type Draft, type Studio } from '../studio'

const names = (d: Draft) => d.clips.map((c: Draft) => c.name)
const shotNames = (d: Draft) => d.segments.map((x: Draft) => d.clips.find((c: Draft) => c.id === x.clipId).name)
const pick = async (page: Page, act: () => Promise<unknown>, files: string | string[]) => {
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), act()])
  await chooser.setFiles(Array.isArray(files) ? files.map(fixture) : fixture(files))
}

for (const [id, name] of [['MEDIA-01', 'Import'], ['MEDIA-03', /Drop footage here/], ['MEDIA-04', 'Drop files anywhere'], ['PREV-03', /Add footage to your edit/]] as const)
  test(`[${id}] ${name} opens a file picker and places the files on the timeline`, async ({ studio: s, page }) => {
    await s.start()
    await pick(page, () => s.click(name), ['clip.mp4', 'quad.png'])
    await expect(s.shots).toHaveCount(2)
    await s.expectDraft((d) => d.segments.map((x: Draft) => [x.start, x.end]), [[0, 3], [3, 8]])
    await s.expectPixel(0.25, 0.25, [254, 0, 0])
  })

test('[MEDIA-02] Import folder adds nested media in natural order and skips hidden and unsupported files', async ({ studio: s, page }) => {
  await s.start()
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), s.click('Import folder')])
  await chooser.setFiles(fixture('folder'))
  await s.idle()
  await s.expectDraft(shotNames, ['shot 2.png', 'shot 9.png', 'shot 10.png'])
})

test('[MEDIA-05] a thumbnail tells assistive technology what it adds', async ({ studio: s }) => {
  await s.start('clip.mp4')
  await expect(s.button('Add clip.mp4 to timeline')).toHaveAttribute('title', 'Add clip.mp4 to timeline')
})
test('[MEDIA-05] clicking a thumbnail appends the source and selects it', async ({ studio: s, page }) => {
  await s.start('clip.mp4', 'quad.png')
  await s.edits(shotNames, () => page.getByTitle('Add clip.mp4 to timeline').click(), ['clip.mp4', 'quad.png', 'clip.mp4'])
})

test('[MEDIA-06] Add overlay places the source above the video at the playhead', async ({ studio: s, page }) => {
  await s.start('clip.mp4', 'quad.png')
  await s.seek(1)
  await s.edits((d) => (d.overlays ?? []).map((o: Draft) => [Math.round(o.start * 10) / 10, Math.round(o.end * 10) / 10]),
    () => s.click('Add overlay · quad.png'), [[1, 6]])
  await expect(s.lane('overlays')).toHaveCount(1)
  // The inset is 34% wide, centred at 77%, 76%. Its top left quadrant is red over the blue video.
  await s.expectPixel(0.7, 0.68, [254, 0, 0])
  await expect(page.locator('.shotTitle')).toContainText('Overlay')
})

test('[MEDIA-07] Remove deletes the source and its shots, and Undo brings them back', async ({ studio: s }) => {
  await s.start('clip.mp4', 'quad.png')
  await s.edits((d) => [names(d), shotNames(d), d.duration], () => s.click('Remove clip.mp4'), [['quad.png'], ['quad.png'], 5])
})

test('[MEDIA-07] Remove is refused while another timeline uses the source', async ({ studio: s, page }) => {
  await s.start('quad.png')
  await page.locator('.sequence-trigger').click()
  await s.click('New timeline')
  await s.click('Create timeline')
  await expect(s.shots).toHaveCount(0)
  await s.click('Remove quad.png')
  await expect(s.notice).toContainText('still in use on another timeline')
  await s.expectDraft(names, ['quad.png'])
})

test('[MEDIA-08] Relink replaces the source in every shot', async ({ studio: s, page }) => {
  await s.start('quad.png')
  await page.getByTitle('Add quad.png to timeline').click()
  await s.edits(shotNames, () => pick(page, () => s.click('Relink quad.png'), 'brown.png'), ['brown.png', 'brown.png'])
  await s.expectPixel(0.25, 0.25, [128, 64, 32])
})

test('[MEDIA-09] dragging a source onto a shot replaces that shot', async ({ studio: s, page }) => {
  await s.start('clip.mp4', 'quad.png')
  await s.edits(shotNames, () => page.locator('.asset').nth(1).dragTo(s.shots.first()), ['quad.png', 'quad.png'])
  await s.expectDraft((d) => d.segments[0].end, 3)
})

for (const [id, name] of [['MEDIA-10', 'Choose music'], ['MEDIA-13', /Add music/]] as const)
  test(`[${id}] ${name} imports a soundtrack and detects its beats`, async ({ studio: s, page }) => {
    await s.start('quad.png')
    await pick(page, () => page.locator('.left').getByRole('button', { name }).click(), 'beats.wav')
    await expect(page.locator('.song')).toContainText('beats.wav')
    await expect(page.locator('.song')).toContainText('120 BPM')
    await s.expectDraft((d) => d.song.name, 'beats.wav')
  })

test('[MEDIA-11][MEDIA-12] the soundtrack can be replaced and removed', async ({ studio: s, page }) => {
  await s.start('quad.png', 'beats.wav')
  await s.edits((d) => d.song?.name, () => pick(page, () => page.getByTitle('Replace soundtrack').click(), 'tone.wav'), 'tone.wav')
  await s.edits((d) => [d.song, d.beats], () => page.getByTitle('Remove soundtrack').click(), [null, []])
  await expect(page.locator('.song')).toHaveCount(0)
})

test('[MEDIA-14][STATE-08] files dropped anywhere are imported, with a drop hint while dragging', async ({ studio: s, page }) => {
  await s.start()
  const data = await page.evaluateHandle(async () => {
    const blob = await (await fetch('/mattcut/demo/1.jpg')).blob()
    const transfer = new DataTransfer()
    transfer.items.add(new File([blob], 'dropped.jpg', { type: 'image/jpeg' }))
    return transfer
  })
  await page.dispatchEvent('.timeline', 'dragover', { dataTransfer: data })
  await expect(page.getByText('Drop to import')).toBeVisible()
  await page.dispatchEvent('.app', 'dragleave', { dataTransfer: data })
  await expect(page.getByText('Drop to import')).toHaveCount(0)
  await page.dispatchEvent('.timeline', 'drop', { dataTransfer: data })
  await s.expectDraft(names, ['dropped.jpg'])
})

test('[STATE-01] an empty project explains how to start', async ({ studio: s, page }) => {
  await s.start()
  await expect(page.getByText('Import a video or photo to start')).toBeVisible()
  await expect(page.getByText('Add music to detect beats')).toBeVisible()
  await expect(page.getByTitle('Play (Space)')).toBeDisabled()
  await s.tool('Beat Cut')
  await expect(page.getByText('Add a soundtrack to cut automatically.')).toBeVisible()
  await expect(s.button('Cut to beat')).toBeDisabled()
})

for (const [id, file, text] of [
  ['STATE-02', 'corrupt.mp4', 'corrupt.mp4 is not a video, picture or sound file that MattCut can read.'],
  ['STATE-03', 'notes.xyz', 'notes.xyz is not a video, picture or sound file that MattCut can read.'],
  ['STATE-04', 'broken.mattcut', 'incomplete or has an unsupported format'],
] as const)
  test(`[${id}] importing ${file} reports the problem and keeps the edit`, async ({ studio: s }) => {
    await s.start('quad.png')
    const before = await s.draft()
    await s.import(file)
    await expect(id === 'STATE-04' ? s.notice : s.dialog('Some files could not be added')).toContainText(text)
    await s.saved()
    const after = await s.draft()
    expect([after.id, after.segments]).toEqual([before.id, before.segments])
  })

test('[STATE-02] a corrupt file in a batch is skipped by name and the rest are imported', async ({ studio: s }) => {
  await s.start()
  await s.import('corrupt.mp4', 'quad.png')
  await expect(s.dialog('Some files could not be added')).toContainText('corrupt.mp4')
  await s.expectDraft(names, ['quad.png'])
})

test('[STATE-05] a failed save is shown until one works, and other notices come beneath it', async ({ studio: s, page }) => {
  await s.start('quad.png')
  await page.evaluate(() => {
    const { put } = IDBObjectStore.prototype
    Object.assign(window, { makeRoom: () => { IDBObjectStore.prototype.put = put } })
    IDBObjectStore.prototype.put = () => { throw new DOMException('Quota', 'QuotaExceededError') }
  })
  await page.getByLabel('Flip horizontally').click()
  await expect(page.locator('.saved')).toHaveText('Not saved')
  const trouble = s.notice.filter({ hasText: 'There is not enough free space, so your last changes are not saved. Free some space, or save the project as a file on another drive.' })
  await expect(trouble.getByRole('button')).toHaveText(['Try again', 'Save as file'])
  // The words and the disk have the colour of an error, but not while a save runs or after one that worked.
  const failed = 'rgb(255, 145, 109)', colours = () => page.locator('.saved, .saved svg').evaluateAll((all) => all.map((one) => getComputedStyle(one).color))
  expect(await colours()).toEqual([failed, failed])
  for (const [button, panel] of [['Projects', 'Projects'], ['Export', 'Export video'], ['Keyboard shortcuts and help', 'Editor help'], ['Settings', 'Settings']]) {
    await s.click(button)
    await expect(s.dialog(panel)).toBeVisible()
    await expect(trouble).toHaveCount(0)
    await page.keyboard.press('Escape')
    await expect(trouble).toBeVisible()
  }
  await s.shots.first().click()
  await page.keyboard.press('Control+c')
  const other = s.notice.filter({ hasText: 'Shot copied' })
  await expect(other).toBeVisible()
  const [above, below] = await Promise.all([trouble, other].map((one) => one.boundingBox()))
  expect(above!.y + above!.height).toBeLessThanOrEqual(below!.y)
  const { name } = await s.download(() => trouble.getByRole('button', { name: 'Save as file' }).click())
  expect(name).toMatch(/\.mattcut$/)
  await s.idle()
  // It is still there when the other one is gone.
  await expect(other).toHaveCount(0, { timeout: 8000 })
  await trouble.getByRole('button', { name: 'Try again' }).click()
  await expect(trouble).toBeVisible()
  await expect(page.locator('.saved')).toHaveText('Not saved')
  await page.evaluate(() => (window as unknown as { makeRoom: () => void }).makeRoom())
  await trouble.getByRole('button', { name: 'Try again' }).click()
  await s.saved()
  await expect(trouble).toHaveCount(0)
  expect(await colours()).not.toContain(failed)
})

test('[STATE-07] a progress overlay covers the editor while files are read', async ({ studio: s, page }) => {
  await s.start()
  const shown = page.waitForFunction(() => /Reading footage/.test(document.querySelector('.wait')?.textContent ?? ''), null, { polling: 5 })
  await page.getByLabel('Import footage and music').setInputFiles(fixture('clip.mp4'))
  await shown
  await s.idle()
  await expect(s.shots).toHaveCount(1)
})

test('[PREV-01] canvas aspect ratio reshapes the preview', async ({ studio: s, page }) => {
  await s.start('quad.png')
  const size = () => s.canvas.evaluate((c: HTMLCanvasElement) => [c.width, c.height])
  for (const [ratio, dimensions] of [['9:16', [720, 1280]], ['1:1', [720, 720]], ['16:9', [1280, 720]]] as const) {
    await page.getByLabel('Canvas aspect ratio').selectOption(ratio)
    await s.expectDraft((d) => d.ratio, ratio)
    expect(await size()).toEqual(dimensions)
    const box = (await s.canvas.boundingBox())!
    expect(box.width / box.height).toBeCloseTo(dimensions[0] / dimensions[1], 1)
  }
})

test('[PREV-02] clicking the picture plays and pauses', async ({ studio: s, page }) => {
  await s.start('clip.mp4')
  await page.getByTitle('Lock shot').click() // The placement layer covers the picture while a shot is editable.
  await s.canvas.click()
  await expect(page.getByTitle('Pause (Space)')).toBeVisible()
  await expect.poll(() => s.time()).toBeGreaterThan(0.2)
  await s.canvas.click()
  await expect(page.getByTitle('Play (Space)')).toBeVisible()
})

test.describe('direct manipulation on the preview', () => {
  const visual = (d: Draft) => d.segments[0].visual ?? {}
  test('[PREV-04] dragging the picture moves it in one undo step', async ({ studio: s, page }) => {
    await s.start('quad.png')
    const width = (await s.canvas.boundingBox())!.width
    const box = page.getByLabel('Move clip with arrow keys')
    await s.saved()
    await s.drag(box, width * 0.25)
    await expect.poll(async () => Math.abs((visual(await s.draft()).x ?? 0) - 0.25)).toBeLessThan(0.01)
    await s.expectPixel(0.1, 0.1, [17, 17, 17])
    await page.getByTitle('Undo (Ctrl+Z)').click()
    await s.expectDraft((d) => visual(d).x, null)
    await s.expectPixel(0.1, 0.1, [254, 0, 0])
  })
  test('[PREV-05] arrow keys nudge the picture by 1%, or 5% with Shift', async ({ studio: s, page }) => {
    await s.start('quad.png')
    const box = page.getByLabel('Move clip with arrow keys')
    await box.press('ArrowRight')
    await box.press('ArrowDown')
    await s.expectDraft((d) => [visual(d).x, visual(d).y], [0.01, 0.01])
    await box.press('Shift+ArrowLeft')
    await box.press('Shift+ArrowUp')
    await s.expectDraft((d) => [visual(d).x, visual(d).y], [-0.04, -0.04])
  })
  test('[PREV-06] dragging the corner resizes the picture', async ({ studio: s, page }) => {
    await s.start('quad.png')
    await page.getByLabel('Scale (%)').fill('50')
    await s.expectDraft((d) => visual(d).scaleX, 0.5)
    const canvas = (await s.canvas.boundingBox())!
    await s.saved()
    await s.drag(page.getByLabel('Resize clip with arrow keys'), canvas.width * 0.125, canvas.height * 0.125)
    await expect.poll(async () => Math.abs(visual(await s.draft()).scaleX - 0.75)).toBeLessThan(0.03)
    await s.expectPixel(0.18, 0.18, [254, 0, 0])
    await page.getByTitle('Undo (Ctrl+Z)').click()
    await s.expectDraft((d) => visual(d).scaleX, 0.5)
  })
  test('[PREV-07] arrow keys resize the picture', async ({ studio: s, page }) => {
    await s.start('quad.png')
    const corner = page.getByLabel('Resize clip with arrow keys')
    await corner.press('Shift+ArrowLeft')
    await expect.poll(async () => visual(await s.draft()).scaleX).toBeCloseTo(0.95, 2)
    await corner.press('ArrowRight')
    await expect.poll(async () => visual(await s.draft()).scaleX).toBeCloseTo(0.96, 2)
  })
})

test('[PREV-08][PREV-10] previous and next cut buttons move between shots', async ({ studio: s, page }) => {
  await s.start('clip.mp4', 'quad.png')
  await page.getByTitle('Next cut (Shift+Right)').click()
  await s.expectTime(3)
  await page.getByTitle('Next cut (Shift+Right)').click()
  await s.expectTime(8)
  await page.getByTitle('Previous cut (Shift+Left)').click()
  await s.expectTime(3)
  await page.getByTitle('Previous cut (Shift+Left)').click()
  await s.expectTime(0)
})

test('[PREV-09] Play advances the picture, pauses, and stops at the end', async ({ studio: s, page }) => {
  await s.start('clip.mp4')
  const first = await s.picture()
  await page.getByTitle('Play (Space)').click()
  await expect.poll(() => s.time()).toBeGreaterThan(0.5)
  await page.getByTitle('Pause (Space)').click()
  const paused = await s.time()
  await page.waitForTimeout(300)
  expect(await s.time()).toBe(paused)
  expect(await s.picture()).not.toBe(first)
  await page.getByTitle('Play (Space)').click()
  await expect(page.getByTitle('Play (Space)')).toBeVisible({ timeout: 6000 })
  await s.expectTime(3)
  await page.getByTitle('Play (Space)').click()
  await expect.poll(() => s.time()).toBeLessThan(1)
})

test('[PREV-11] the transport speaker button mutes and restores preview sound', async ({ studio: s, page }) => {
  await page.addInitScript(() => {
    const create = AudioContext.prototype.createGain
    AudioContext.prototype.createGain = function () {
      const node = create.call(this)
      ;((window as unknown as { gains: GainNode[] }).gains ??= []).push(node)
      return node
    }
  })
  const gain = () => page.evaluate(() => Math.round((window as unknown as { gains: GainNode[] }).gains[0].gain.value * 100) / 100)
  await s.start('quad.png', 'beats.wav')
  const toggle = page.getByTitle('Toggle audio')
  await page.getByTitle('Play (Space)').click()
  await expect.poll(gain).toBe(1)
  await toggle.click()
  await expect.poll(gain).toBe(0)
  await toggle.click()
  await expect.poll(gain).toBe(1)
})

test('[PREV-12] Full screen enters and leaves', async ({ studio: s, page }) => {
  await s.start('quad.png')
  const full = () => page.evaluate(() => document.fullscreenElement?.className ?? '')
  await page.getByTitle('Full screen').click()
  await expect.poll(full).toBe('viewer')
  await page.getByTitle('Full screen').click()
  await expect.poll(full).toBe('')
})

test.describe('Preview quality', () => {
  const size = (s: Studio) => s.canvas.evaluate((c: HTMLCanvasElement) => [c.width, c.height])
  test('[PREV-13] each choice sets the canvas size, keeps the picture and survives a reload', async ({ studio: s, page }) => {
    await s.start('quad.png')
    const choice = page.getByLabel('Preview quality')
    await expect(choice).toHaveValue('auto')
    await s.click('Projects')
    await page.getByLabel('Canvas resolution').selectOption('2160')
    await page.getByTitle('Close').click()
    await s.saved()
    const saved = JSON.stringify(await s.draft())
    for (const [value, dimensions] of [['auto', [1920, 1080]], ['full', [3840, 2160]], ['half', [1920, 1080]], ['quarter', [960, 540]]] as const) {
      await choice.selectOption(value)
      expect(await size(s)).toEqual(dimensions)
      await s.expectPixel(0.1, 0.1, [254, 0, 0])
      await s.expectPixel(0.9, 0.9, [255, 255, 0])
    }
    expect(JSON.stringify(await s.draft()), 'the project is unchanged').toBe(saved)
    await page.reload()
    await s.idle()
    await expect(choice).toHaveValue('quarter')
    expect(await size(s)).toEqual([960, 540])
    await s.click('Export')
    await expect(s.dialog('Export video').getByLabel('Resolution')).toHaveValue('2160')
    await page.evaluate(() => localStorage.setItem('mattcut-preview-quality', 'constructor'))
    await page.reload()
    await s.idle()
    await expect(choice).toHaveValue('auto')
  })
  test('[STATE-09] a lost graphics context comes back with the same frame', async ({ studio: s }) => {
    await s.start('clip.mp4')
    await s.seek(1)
    const before = await s.picture()
    await s.canvas.evaluate((canvas: HTMLCanvasElement) => {
      const lose = canvas.getContext('webgl2')!.getExtension('WEBGL_lose_context')!
      Object.assign(window, { lose })
      lose.loseContext()
    })
    await expect.poll(() => s.picture()).not.toBe(before)
    await s.page.evaluate(() => (window as unknown as { lose: WEBGL_lose_context }).lose.restoreContext())
    await expect.poll(() => s.picture()).toBe(before)
  })
  test('[STATE-10] without WebGL 2 the preview explains it and the project can still be edited and saved', async ({ studio: s, page }) => {
    await page.addInitScript(() => {
      for (const { prototype } of [HTMLCanvasElement, OffscreenCanvas]) {
        const { getContext } = prototype as HTMLCanvasElement
        ;(prototype as HTMLCanvasElement).getContext = function (this: HTMLCanvasElement, type: string, ...rest: unknown[]) {
          return type === 'webgl2' ? null : getContext.call(this, type, ...rest)
        } as typeof getContext
      }
    })
    await s.start('quad.png')
    await expect(page.locator('.preview').getByRole('alert')).toHaveText(
      'MattCut needs WebGL 2 to draw video. Turn on graphics acceleration in your browser settings, or update your browser.')
    await s.section('Color')
    await page.getByRole('button', { name: 'Vivid', exact: true }).click()
    await s.expectDraft((d) => d.segments[0].visual?.filter, 'vivid')
    await s.click('Projects')
    expect((await s.download(() => s.click('Save file'))).name).toBe('Untitled edit.mattcut')
  })
  test('a phone video with rotation metadata stands upright, also in the export', async ({ studio: s }) => {
    await s.start('phone.mp4')
    const upright = async (read: (x: number, y: number) => Promise<number[]> | number[]) => {
      const [top, bottom] = [await read(0.5, 0.25), await read(0.5, 0.75)]
      return top[0] > 200 && top[2] < 60 && bottom[2] > 200 && bottom[0] < 60
    }
    await expect.poll(() => upright((x, y) => s.pixel(x, y))).toBe(true)
    const file = await s.exportVideo()
    expect(await upright((x, y) => framePixel(file.path, 1, x, y))).toBe(true)
  })
})
