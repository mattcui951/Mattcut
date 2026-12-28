import { writeFileSync } from 'node:fs'
import type { Page, TestInfo } from '@playwright/test'
import { test, expect, framePixel, type Draft, type RGB, type Studio } from '../studio'
import { openProject, project, shot } from '../project'

/** A cut between frames, as beat cuts are. At 30 fps it lies just after frame 60. */
const cut = 2.0045351473922906
const green: RGB = [0, 128, 0], red: RGB = [255, 0, 0]
/** An old shot in green and a new one in red, both videos, with the cut at `at`. */
const two = (at: number, end: number) =>
  project({ segments: [shot('old', 'other', 0, at), shot('new', 'clip', at, end)] }, 'clip.mp4', 'silent.mp4')

async function open(s: Studio, info: TestInfo, data: Buffer) {
  await s.open()
  await openProject(s, info, data)
}
const shows = (s: Studio, color: RGB) => s.expectPixel(0.25, 0.25, color, 30)
const undo = async (s: Studio) => {
  await s.page.keyboard.press('Control+z')
  await s.saved()
}
/** The markers of every timeline. A project is stored from outside of its compounds, so those of an open one are among the others. */
const markers = async (s: Studio): Promise<number[]> => {
  const d = await s.draft()
  return [d, ...(d.otherSequences ?? []).map((one: Draft) => one.timeline)].flatMap((one: Draft) => one.markers ?? [])
}
/** The exact time of the playhead, as a marker put there stores it. The marker is taken back. */
async function at(s: Studio) {
  const before = await markers(s)
  await s.page.keyboard.press('Shift+M')
  await expect.poll(async () => (await markers(s)).length, { message: 'a marker is added' }).toBe(before.length + 1)
  const added = (await markers(s)).find((time) => !before.includes(time))!
  await undo(s)
  await expect.poll(() => markers(s)).toEqual(before)
  return added
}
/** The point of the ruler for a time. */
async function onRuler(s: Studio, seconds: number) {
  const total = await s.duration(), box = (await s.page.locator('.ruler').boundingBox())!
  return { x: box.x + (seconds / total) * box.width, y: box.y + box.height - 3 }
}
const press = async (page: Page, key: string, times = 1) => {
  for (let i = 0; i < times; i++) await page.keyboard.press(key)
}

/** Ways to bring the playhead to the cut at 6 s. */
const ways: Record<string, (s: Studio) => Promise<void>> = {
  '180 steps': (s) => press(s.page, 'ArrowRight', 180),
  'a click': async (s) => {
    const to = await onRuler(s, 6.015)
    await s.page.mouse.click(to.x, to.y)
  },
  'a drag': async (s) => {
    const from = await onRuler(s, 2), to = await onRuler(s, 6.015)
    await s.page.mouse.move(from.x, from.y)
    await s.page.mouse.down()
    await s.page.mouse.move(to.x, to.y, { steps: 8 })
    await s.page.mouse.up()
  },
  'next cut': (s) => press(s.page, 'Shift+ArrowRight'),
}
for (const [way, move] of Object.entries(ways))
  test(`after ${way} to the cut at 6 s the preview, Freeze frame, a keyframe and a marker mean the new shot`, async ({ studio: s, page }, info) => {
    await open(s, info, two(6, 9))
    await move(s)
    await shows(s, red)
    expect(await at(s), 'marker').toBe(6)
    await s.section('Keyframes')
    await page.getByRole('button', { name: 'Add opacity keyframe' }).click()
    await s.expectDraft((d) => d.segments.map((one: Draft) => one.visualKeyframes?.map((key: Draft) => key.time) ?? []), [[], [0]])
    await undo(s)
    await page.keyboard.press('Shift+F')
    await s.idle()
    await s.expectDraft((d) => d.segments.map((one: Draft) => [one.start, one.end]), [[0, 6], [6, 9], [9, 12]])
    const d = await s.draft()
    expect([d.segments[1].clipId, d.clips.at(-1).name]).toEqual([d.clips.at(-1).id, 'clip frame 0-06-00.png'])
    await shows(s, red)
    if (way !== '180 steps') return
    await s.saved()
    const { path } = await s.exportVideo()
    const color = framePixel(path, 6.001, 0.25, 0.25)
    expect(color[0] > 200 && color[1] < 60, 'the picture in the export is of the new shot: ' + color).toBe(true)
  })

test('a marker at 6 s is reached as it is', async ({ studio: s, page }, info) => {
  await open(s, info, two(6, 9))
  await press(page, 'ArrowRight', 180)
  await page.keyboard.press('Shift+M')
  await s.expectDraft((d) => d.markers, [6])
  await page.keyboard.press('Home')
  await page.keyboard.press('Alt+ArrowDown')
  await shows(s, red)
  await s.section('Keyframes')
  await page.getByRole('button', { name: 'Add opacity keyframe' }).click()
  await s.expectDraft((d) => d.segments[1].visualKeyframes?.[0].time, 0)
})

test('on a cut between frames the new shot is meant, and on the frame before it the old one', async ({ studio: s, page }, info) => {
  await open(s, info, two(cut, 6))
  const freezes = async (color: RGB, picture: number) => {
    await page.keyboard.press('Shift+F')
    await s.idle()
    await s.expectDraft((d) => d.segments.length, 3)
    await shows(s, color)
    await s.expectDraft((d) => d.segments[1].start, picture)
    await undo(s)
  }
  const keyframe = async (times: number[][]) => {
    if (!(await page.getByRole('button', { name: 'Add opacity keyframe' }).isVisible())) await s.section('Keyframes')
    await page.getByRole('button', { name: 'Add opacity keyframe' }).click()
    await s.expectDraft((d) => d.segments.map((one: Draft) => one.visualKeyframes?.map((key: Draft) => key.time) ?? []), times)
    await undo(s)
  }
  await page.keyboard.press('Shift+ArrowRight')
  expect(await at(s), 'next cut').toBe(cut)
  await shows(s, red)
  await keyframe([[], [0]])
  await freezes(red, cut)
  await page.keyboard.press('ArrowLeft')
  expect(await at(s), 'a step back').toBe(60 / 30)
  await shows(s, green)
  await keyframe([[2], []])
  await freezes(green, cut)
  await page.keyboard.press('ArrowRight')
  expect(await at(s), 'a step on').toBe(61 / 30)
  await page.keyboard.press('Shift+ArrowLeft')
  expect(await at(s), 'previous cut').toBe(cut)
  // A free click goes to the nearest frame, as the blade does.
  const to = await onRuler(s, cut + 0.015)
  await page.mouse.click(to.x, to.y)
  expect(await at(s), 'a free click').toBe(61 / 30)
  const after = await onRuler(s, 3 + 1 / 90)
  await page.mouse.click(after.x, after.y)
  expect(await at(s), 'a third of a frame after a mark').toBe(3)
})

// A short project, zoomed in, so that a point beside the handle of the cut is still nearer to frame 60 than to 61.
test('a click on a shot whose first frame begins before it rests on its start', async ({ studio: s }, info) => {
  await open(s, info, two(cut, 2.6))
  for (let i = 0; i < 3; i++) await s.page.getByTitle('Zoom in').click()
  await s.item('new').click({ position: { x: 8, y: 8 } })
  expect(await at(s)).toBe(cut)
  await shows(s, red)
})

/** Lets a test set the clocks of playback and of reverse. Before the page is opened. */
const ownClocks = (page: Page) => page.addInitScript(() => {
  const own = window as unknown as { __audio?: number; __now?: number; __reads?: number }
  const audio = Object.getOwnPropertyDescriptor(BaseAudioContext.prototype, 'currentTime')!
  Object.defineProperty(BaseAudioContext.prototype, 'currentTime', { configurable: true, get() {
    own.__reads = (own.__reads ?? 0) + 1
    return own.__audio ?? audio.get!.call(this)
  } })
  const now = performance.now.bind(performance)
  performance.now = () => own.__now ?? now()
})
const setClock = (page: Page, name: '__audio' | '__now', value?: number) => page.evaluate(async ([key, v]) => {
  ;(window as unknown as Record<string, unknown>)[key as string] = v
  for (let i = 0; i < 2; i++) await new Promise(requestAnimationFrame)
}, [name, value] as const)
/** Plays from the start and pauses at this time. */
async function pause(s: Studio, seconds: number) {
  await s.page.keyboard.press('Home')
  await setClock(s.page, '__audio', 1000)
  await s.page.evaluate(() => { (window as unknown as { __reads: number }).__reads = 0 })
  await s.page.keyboard.press('Space')
  // Playback reads its start when the sound is ready, and then the time of every frame.
  await expect.poll(() => s.page.evaluate(() => (window as unknown as { __reads: number }).__reads)).toBeGreaterThan(2)
  await setClock(s.page, '__audio', 1000.52)
  await s.expectTime(0.5, 0.04)
  // Playback began 0.02 s after the key, on this clock.
  await setClock(s.page, '__audio', 1000.02 + seconds)
  await s.expectTime(Math.floor(seconds * 30) / 30, 0.001)
  await s.page.keyboard.press('k')
  await setClock(s.page, '__audio')
}
/** Plays backwards from the end and pauses at this time. */
async function pauseBackwards(s: Studio, seconds: number) {
  await s.page.keyboard.press('End')
  const end = await s.duration()
  await setClock(s.page, '__now', 1e6)
  await s.page.keyboard.press('j')
  await setClock(s.page, '__now', 1e6 + (end - seconds) * 1000)
  await s.expectTime(Math.floor(seconds * 30) / 30, 0.001)
  await s.page.keyboard.press('k')
  await setClock(s.page, '__now')
}
/** Each pause or end of reverse keeps the picture and rests on the given time. */
async function stops(s: Studio, cases: (readonly [number, number, RGB])[], both = true) {
  for (const [way, stopAt] of [['pause', pause], ['reverse', pauseBackwards]].slice(0, both ? 2 : 1) as [string, typeof pause][])
    for (const [seconds, rest, color] of cases)
      await test.step(`${way} at ${seconds}`, async () => {
        await stopAt(s, seconds)
        await shows(s, color)
        expect(await at(s)).toBeCloseTo(rest, 12)
      })
}

test('pause and the end of reverse keep the shown shot, and the time rests', async ({ studio: s, page }, info) => {
  await ownClocks(page)
  await open(s, info, two(cut, 6))
  await stops(s, [[1.99, 59 / 30, green], [2.02, cut, red], [2.04, 61 / 30, red]])
})

test('pause keeps the gap that begins between frames', async ({ studio: s, page }, info) => {
  await ownClocks(page)
  await open(s, info, project({ magnet: false, segments: [shot('old', 'other', 0, cut), shot('new', 'clip', 3, 5)] }, 'clip.mp4', 'silent.mp4'))
  await stops(s, [[1.99, 59 / 30, green], [2.02, cut, [0, 0, 0]]])
})

test('pause rests on the whole frame when what begins after it is on a hidden track', async ({ studio: s, page }, info) => {
  await ownClocks(page)
  await open(s, info, project({
    tracks: [{ id: 'o1', kind: 'overlay', hidden: true }],
    segments: [shot('old', 'other', 0, 6)],
    overlays: [shot('over', 'clip', cut, 4, { track: 'o1' })],
  }, 'clip.mp4', 'silent.mp4'))
  await stops(s, [[2.02, 60 / 30, green]], false)
})

// A title keeps its start in whole milliseconds, as before.
test('a title added on a beat cut starts there, to the millisecond', async ({ studio: s, page }, info) => {
  await open(s, info, two(cut, 6))
  await page.keyboard.press('Shift+ArrowRight')
  await s.tool('Text')
  await s.click('Title')
  await s.expectDraft((d) => d.texts?.[0].start, 2.005)
})

test('a piece pasted on a beat cut without the magnet starts there', async ({ studio: s, page }, info) => {
  await open(s, info, two(cut, 6))
  await page.getByRole('button', { name: 'Main track magnet' }).click()
  await s.expectDraft((d) => d.magnet, false)
  await s.item('old').click()
  await page.keyboard.press('Control+c')
  await page.keyboard.press('Home')
  await page.keyboard.press('Shift+ArrowRight')
  await page.keyboard.press('Control+v')
  // The place on the main track is taken, so the piece goes on a track above.
  await s.expectDraft((d) => d.overlays?.map((one: Draft) => one.start), [cut])
  expect((await s.draft()).segments.map((one: Draft) => [one.start, one.end]), 'no rest and no gap').toEqual([[0, cut], [cut, 6]])
})

test('inside a compound clip with its own cut, and after leaving it', async ({ studio: s, page }, info) => {
  await open(s, info, project({
    compounds: [{ id: 'Inside', duration: 6, scene: { segments: [shot('in old', 'other', 0, cut), shot('in new', 'clip', cut, 6)] } }],
    segments: [shot('main', 'Inside', 0, 6), shot('after', 'brown', 6, 8)],
  }, 'clip.mp4', 'silent.mp4'))
  await s.shots.first().dblclick()
  await expect(page.locator('.sequence-open')).toHaveText('Inside')
  await page.keyboard.press('Home')
  await page.keyboard.press('Shift+ArrowRight')
  expect(await at(s), 'next cut inside').toBe(cut)
  await shows(s, red)
  await page.keyboard.press('ArrowLeft')
  expect(await at(s)).toBe(60 / 30)
  await shows(s, green)
  await press(page, 'ArrowRight', 30)
  expect(await at(s)).toBe(90 / 30)
  await page.locator('.sequence-back').click()
  await expect(s.shots).toHaveCount(2)
  expect(await at(s), 'the same picture outside').toBe(90 / 30)
  await shows(s, red)
  await page.keyboard.press('Shift+ArrowRight')
  expect(await at(s), 'next cut after the compound').toBe(6)
})

// Wanted: the outer timeline has no point at an inner cut, so it shows whole frame 60, as its export does.
test('outside a compound an inner cut between frames is not a point: leaving on it and pausing after it rest on frame 60', async ({ studio: s, page }, info) => {
  await ownClocks(page)
  await open(s, info, project({
    compounds: [{ id: 'Inside', duration: 6, scene: { segments: [shot('in old', 'other', 0, cut), shot('in new', 'clip', cut, 6)] } }],
    segments: [shot('main', 'Inside', 0, 6)],
  }, 'clip.mp4', 'silent.mp4'))
  await s.shots.first().dblclick()
  await page.keyboard.press('Home')
  await page.keyboard.press('Shift+ArrowRight')
  await shows(s, red)
  await page.locator('.sequence-back').click()
  await expect(page.locator('.sequence-open')).toHaveCount(0)
  expect(await at(s), 'after leaving').toBe(60 / 30)
  await shows(s, green)
  await stops(s, [[2.02, 60 / 30, green]], false)
})

test('the previous and next keyframe buttons visit each keyframe between frames once, and show that the playhead is on it', async ({ studio: s, page }, info) => {
  const keys = [0, 1, 2].map((time) => ({ time, opacity: 1 - time / 4 }))
  await open(s, info, project({ segments: [shot('old', 'other', 0, cut), shot('new', 'clip', cut, 6, { visualKeyframes: keys })] }, 'clip.mp4', 'silent.mp4'))
  await page.keyboard.press('Shift+ArrowRight')
  const button = (name: string) => page.getByRole('button', { name })
  const on = async (seconds: number) => {
    expect(await at(s)).toBe(seconds)
    // The panel of another shot is folded.
    if (!(await button('Next opacity keyframe').isVisible())) await s.section('Keyframes')
    await expect(button('Remove opacity keyframe')).toBeVisible()
  }
  await on(cut)
  for (const key of [1, 2]) {
    await button('Next opacity keyframe').click()
    await on(cut + key)
  }
  await expect(button('Next opacity keyframe')).toBeDisabled()
  for (const key of [1, 0]) {
    await button('Previous opacity keyframe').click()
    await on(cut + key)
  }
  await expect(button('Previous opacity keyframe')).toBeDisabled()
})

/** The playhead is exactly on the start of the first title, and the picture there has it. */
async function onTitle(s: Studio, start?: number) {
  await s.saved()
  const cue = (await s.draft()).texts[0]
  if (start !== undefined) expect(cue.start).toBe(start)
  expect(await at(s)).toBe(cue.start)
  const shown = await s.picture()
  await s.track(cue.kind === 'title' ? 'Title' : 'Caption').getByRole('button', { name: 'Hide track' }).click()
  await expect.poll(() => s.picture(), { message: 'the text is in the picture' }).not.toBe(shown)
}

test('a typed title start between frames takes the playhead there', async ({ studio: s, page }, info) => {
  await open(s, info, project({ segments: [shot('new', 'clip', 0, 6)] }))
  await s.tool('Text')
  await s.click('Title')
  await page.getByLabel('Start (s)').fill('2.005')
  await page.getByLabel('Start (s)').press('Enter')
  await onTitle(s, 2.005)
})

test('an imported SRT takes the playhead to its first caption between frames', async ({ studio: s, page }, info) => {
  await open(s, info, project({ segments: [shot('new', 'clip', 0, 6)] }))
  await s.tool('Text')
  const path = info.outputPath('between.srt')
  writeFileSync(path, '1\n00:00:02,005 --> 00:00:04,000\nBetween frames\n')
  await page.locator('.title-panel input[type=file]').setInputFiles(path)
  await onTitle(s, 2.005)
})

test('generated captions take the playhead to the first one between frames (stand-in for the model)', async ({ studio: s, page }, info) => {
  await page.addInitScript(() => {
    const Real = window.Worker
    window.Worker = new Proxy(Real, { construct(target, args: ConstructorParameters<typeof Worker>) {
      if (!String(args[0]).endsWith('/speech/recognize.js')) return new target(...args)
      const stub = {
        onmessage: undefined as ((event: { data: unknown }) => void) | undefined, terminate() {},
        postMessage({ windows }: { windows: { from: number; start: number; end: number }[] }) {
          const { from, start, end } = windows[0]
          // 5 ms after the sound begins.
          const results = [{ window: windows[0], chunks: [{ text: 'Between frames', timestamp: [(start - from) / 16000 + 0.005, (end - from) / 16000] }] }]
          setTimeout(() => stub.onmessage?.({ data: { type: 'done', results } }))
        },
      }
      return stub
    } })
  })
  await open(s, info, project({ segments: [shot('new', 'clip', 0, 8)] }, 'spoken beeps.mp4'))
  await s.tool('Text')
  await s.click('Auto captions')
  const dialog = s.dialog('Auto captions')
  await s.button('Generate captions', dialog).click()
  await expect(dialog).toBeHidden()
  await onTitle(s)
  const { start } = (await s.draft()).texts[0]
  expect(Math.abs(start * 30 - Math.round(start * 30)), 'it is between frames').toBeGreaterThan(0.01)
})

for (const fps of [24, 25, 30, 60])
  test(`the Beat Cut of the sample at ${fps} fps: every cut is visited once each way, and paste, a freeze frame and a step there leave no rest and no gap`, async ({ studio: s, page }) => {
    test.slow()
    await s.open()
    await s.click('Projects')
    await page.getByLabel('Timeline frame rate').selectOption(String(fps))
    await page.keyboard.press('Escape')
    await s.saved()
    const segments: Draft[] = (await s.draft()).segments
    const cuts: number[] = segments.slice(1).map((one) => one.start), end = (await s.draft()).duration
    expect(cuts.length).toBeGreaterThan(3)
    await page.keyboard.press('Home')
    for (const target of [...cuts, end]) {
      await page.keyboard.press('Shift+ArrowRight')
      expect(await at(s), 'next cut ' + target).toBe(target)
    }
    for (const target of [...cuts.toReversed(), 0]) {
      await page.keyboard.press('Shift+ArrowLeft')
      expect(await at(s), 'previous cut ' + target).toBe(target)
    }
    // Every shot keeps its full length or is a new one of at least 3 s, and each starts where the one before ends.
    const whole = async (what: string) => {
      const list: Draft[] = (await s.draft()).segments
      const lengths = segments.map((one) => one.end - one.start)
      for (const [i, one] of list.entries()) {
        expect(one.start, what + ', no gap').toBeCloseTo(i ? list[i - 1].end : 0, 9)
        expect(lengths.some((length) => Math.abs(length - (one.end - one.start)) < 1e-6) || Math.abs(one.end - one.start - 3) < 1e-6,
          `${what}, no rest of a shot: ${one.end - one.start}`).toBe(true)
      }
    }
    await s.shots.first().click()
    await page.keyboard.press('Control+c')
    await page.keyboard.press('Home')
    for (const target of cuts) {
      await page.keyboard.press('Shift+ArrowRight')
      for (const [what, key] of [['freeze', 'Shift+F'], ['paste', 'Control+v']] as const) {
        await page.keyboard.press(key)
        await s.idle()
        await s.expectDraft((d) => d.segments.length, segments.length + 1)
        await whole(`${what} at ${target}`)
        await undo(s)
        await s.expectDraft((d) => d.segments.length, segments.length)
        // Undo returns the playhead too.
        expect(await at(s), 'after undo').toBe(target)
      }
      const before = Math.ceil(target * fps - 1e-6) - 1, after = Math.floor(target * fps + 1e-6) + 1
      await page.keyboard.press('ArrowRight')
      expect(await at(s), 'a step on from ' + target).toBe(after / fps)
      await page.keyboard.press('ArrowLeft')
      expect(await at(s), 'and back').toBe((after - 1) / fps)
      await page.keyboard.press('Shift+ArrowLeft')
      await page.keyboard.press('Shift+ArrowRight')
      await page.keyboard.press('ArrowLeft')
      expect(await at(s), 'a step back from ' + target).toBe(before / fps)
      await page.keyboard.press('ArrowRight')
      expect(await at(s), 'and on').toBe((before + 1) / fps)
      // Back to the cut, for the next one.
      await page.keyboard.press('Home')
      for (const passed of cuts) {
        await page.keyboard.press('Shift+ArrowRight')
        if (passed === target) break
      }
    }
  })

test('the arrow keys step past the end of a file whose sound is one picture longer than its pictures, on and back', async ({ studio: s, page }, info) => {
  const end = 2.033333
  await open(s, info, project({ segments: [shot('old', 'clip', 0, end), shot('new', 'other', end, 4)] }, 'sound one picture longer.mov', 'silent.mp4'))
  expect((await s.draft()).clips.find(({ id }: Draft) => id === 'clip').duration, 'as the file is stored').toBe(end)
  const code = (picture: number) => new RegExp(`^\\s*00:0${Math.floor(picture / 30)}:${String(picture % 30).padStart(2, '0')} `)
  const times = [58 / 30, 59 / 30, 60 / 30, end, 62 / 30, 63 / 30]
  await press(page, 'ArrowRight', 58)
  for (let i = 1; i < times.length; i++) {
    await page.keyboard.press('ArrowRight')
    await expect(page.locator('.times')).toHaveText(code(58 + i))
    expect(await at(s), `on to picture ${58 + i}`).toBe(times[i])
  }
  for (let i = times.length - 2; i >= 0; i--) {
    await page.keyboard.press('ArrowLeft')
    await expect(page.locator('.times')).toHaveText(code(58 + i))
    expect(await at(s), `back to picture ${58 + i}`).toBe(times[i])
  }
})
