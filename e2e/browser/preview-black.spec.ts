import { execFileSync } from 'node:child_process'
import { copyFileSync } from 'node:fs'
import type { TestInfo } from '@playwright/test'
import { openProject, project, shot, cue } from '../project'
import { gateVideos } from '../cache'
import { fixture, shortPictures } from '../paths'
import { test, expect, type Studio } from '../studio'

// The preview may be black only where the timeline is black or empty. PAUSES, TRIES and FILES make the longer runs.
// In the headless shell the steps onto a held picture came out black with the files at 25 pictures a second, not those at 24 or 30.
const PAUSES = Number(process.env.PAUSES ?? 30)
const tries = (usual: number) => Number(process.env.TRIES ?? usual)
const FILES = process.env.FILES?.split(',') ?? ['half25']

/** The green channel of the numbered pictures of e2e/setup.ts: eight bits of the number, then eight flat colours. */
const flat = [60, 160, 70, 128, 200, 20, 235, 90]
const picture = (number: number, other = false) =>
  [...flat.map((_, i) => ((number >> i) & 1 ? 255 : 0)), ...(other ? flat.toReversed() : flat)]
const near = (seen: number[], wanted: number[]) => seen.every((value, i) => Math.abs(value - wanted[i]) <= 14)
/** 'a12' is picture 12 of the first file, 'b0' picture 0 of the other one. The colours of the small files come out up to 20 off. */
function name(seen: number[]) {
  if (seen.every((value) => value < 30)) return 'black'
  const number = seen.slice(0, 8).reduce((sum, value, i) => sum + (value > 128 ? 2 ** i : 0), 0)
  const colors = (wanted: number[]) => seen.slice(8).every((value, i) => Math.abs(value - wanted[i]) <= 30)
  return colors(flat) ? 'a' + number : colors(flat.toReversed()) ? 'b' + number : 'other ' + seen
}
const samples = (s: Studio) =>
  s.canvas.evaluate((canvas: HTMLCanvasElement) => {
    const small = new OffscreenCanvas(16, 9).getContext('2d', { willReadFrequently: true })!
    small.imageSmoothingEnabled = false
    small.drawImage(canvas, 0, 0, 16, 9)
    const { data } = small.getImageData(0, 0, 16, 9)
    return [1, 6].flatMap((y) => Array.from({ length: 8 }, (_, i) => data[(y * 16 + i * 2) * 4 + 1]))
  })
const look = async (s: Studio) => name(await samples(s))
/** The playhead as a number of the frame. */
const frame = async (s: Studio, fps = 30) => Math.round((await s.time()) * fps)

async function open(s: Studio, info: TestInfo, data: Buffer) {
  await s.open()
  await openProject(s, info, data)
}

/**
 * Plays up to this frame and pauses. Gives the picture shown last while it played, and that of every animation frame
 * of the half second after it, with the milliseconds since the pause.
 */
const playAndPause = (s: Studio, until: number) =>
  s.canvas.evaluate(async (canvas: HTMLCanvasElement, until) => {
    const small = new OffscreenCanvas(16, 9).getContext('2d', { willReadFrequently: true })!
    small.imageSmoothingEnabled = false
    const read = () => {
      small.drawImage(canvas, 0, 0, 16, 9)
      const { data } = small.getImageData(0, 0, 16, 9)
      return [1, 6].flatMap((y) => Array.from({ length: 8 }, (_, i) => data[(y * 16 + i * 2) * 4 + 1]))
    }
    const next = () => new Promise(requestAnimationFrame)
    const at = () => {
      const [, seconds, frames] = document.querySelector<HTMLElement>('.times')!.innerText.split('/')[0].trim().split(':').map(Number)
      return seconds * 30 + frames
    }
    const button = document.querySelector<HTMLButtonElement>('button.play')!
    button.click()
    while (at() < until) await next()
    const last = read()
    button.click()
    const seen: { picture: number[]; ms: number }[] = [], paused = performance.now()
    while (performance.now() - paused < 500) {
      await next()
      seen.push({ picture: read(), ms: performance.now() - paused })
    }
    return { last, seen }
  }, until)

/** Three clips: a dissolve of 1 s from 3 s on and a cut at 6 s. A small title lies over all of them. */
const clips = () =>
  project({
    segments: [shot('a', 'clip', 0, 3), shot('b', 'other', 3, 6, { transition: 'dissolve', transitionDuration: 1 }), shot('c', 'clip', 6, 8, { offset: 4 })],
    tracks: [{ id: 't1', kind: 'title' }], texts: [cue('.', 'title', 0, 8, { track: 't1' })],
  }, 'numbers long.mp4', 'numbers other.mp4')
/** The dissolve of `clips` at the frame `at`, from these two pictures. */
function dissolve(at: number, from: number, to: number) {
  const progress = (at - 90) / 30, mix = progress * progress * (3 - 2 * progress)
  const incoming = picture(to, true)
  return picture(from).map((value, i) => value * (1 - mix) + incoming[i] * mix)
}
/** The picture of the timeline of `clips` at a frame. */
function expected(at: number) {
  if (at >= 180) return picture(at - 60)
  if (at >= 120) return picture(at - 90, true)
  return at < 90 ? picture(at) : dissolve(at, at, at - 90)
}
/** Up to 4 frames back and 1 on. In the dissolve each layer on its own, and none missing. */
const back = [-4, -3, -2, -1, 0, 1]
const shortly = (seen: number[], at: number) =>
  back.some((j) => {
    const then = at + j
    if (then < 90 || then >= 120) return near(seen, expected(then))
    return back.some((a) => back.some((b) => near(seen, dissolve(then, at + a, at - 90 + b))))
  })
/** The same picture as before, not only one like it. */
const same = (seen: number[], before: number[]) => seen.every((value, i) => Math.abs(value - before[i]) <= 3)

test(`after ${PAUSES} pauses the preview is never black and keeps the picture shown last until the right one is there, ending on it`, async ({ studio: s, page }, info) => {
  test.setTimeout(60_000 + PAUSES * 4000)
  await open(s, info, clips())
  const black: string[] = [], stray: string[] = [], wrong: string[] = []
  // What stood there before the right picture: the one from before the play, or the last one of the play.
  const late = { old: { pauses: 0, ms: 0 }, last: { pauses: 0, ms: 0 } }
  for (let i = 0; i < PAUSES; i++) {
    // Frames 12 to 226, always the same list. 83 spreads them over the clips, the cut and the dissolve.
    const place = 12 + ((i * 83) % 215)
    // Every third pause plays at once, before the picture of the seek is there.
    const waited = i % 3 !== 2
    await s.seek((place - 9) / 30)
    if (waited) await expect.poll(async () => near(await samples(s), expected(await frame(s))), { message: `the picture before pause ${i}` }).toBe(true)
    const start = await samples(s)
    const { last, seen } = await playAndPause(s, place)
    const dark = seen.filter((one) => one.picture.every((value) => value < 30)).length
    const at = await frame(s)
    if (dark) black.push(`pause ${i} at frame ${at}: ${dark} of ${seen.length} frames`)
    const right = seen.findIndex((one) => near(one.picture, expected(at)))
    if (right !== 0) {
      const kind = late[!waited && same(seen[0].picture, start) ? 'old' : 'last']
      kind.pauses++
      kind.ms = Math.max(kind.ms, Math.round(seen.at(right)!.ms))
    }
    if (!near(await samples(s), expected(at))) wrong.push(`pause ${i} at frame ${at}: ${await look(s)}`)
    if (!waited) continue
    const other = seen.filter((one, k) => !shortly(one.picture, at) || !(right >= 0 && k >= right ? near(one.picture, expected(at)) : same(one.picture, last)))
    if (other.length) stray.push(`pause ${i} at frame ${at}: ${other.length} frames, ${[...new Set(other.map((one) => name(one.picture)))]}, last shown ${name(last)}`)
  }
  console.log(`pauses ${PAUSES}, with black frames ${black.length}, with another picture in between ${stray.length}, with a wrong picture at the end ${wrong.length}, not right at once ${JSON.stringify(late)}`)
  expect.soft(black, 'pauses with black frames').toEqual([])
  expect.soft(stray, 'pauses with another picture in between').toEqual([])
  expect.soft(wrong, 'pauses that end on another picture').toEqual([])
})

// A paused video can report the time of the playhead and still show the picture before it, and keep it.
// Play is pressed at once after the seek, which is when that happens. One video shows it most often.
test('after 40 pauses on a plain video the picture of the playhead comes and there is no black frame', async ({ studio: s }, info) => {
  test.setTimeout(60_000 + 40 * 5000)
  await open(s, info, project({ segments: [shot('a', 'clip', 0, 8)] }, 'numbers long.mp4'))
  const black: string[] = [], wrong: string[] = []
  for (let i = 0; i < 40; i++) {
    const place = 12 + ((i * 83) % 215)
    await s.seek((place - 9) / 30)
    const { seen } = await playAndPause(s, place)
    const at = await frame(s)
    const right = async () => near(await samples(s), picture(at))
    // 3 s from the pause in all, without any input.
    const later = await during(s, () => expect.poll(right, { timeout: 2500, intervals: [20] }).toBe(true).catch(() => {}))
    if ([...seen.map((one) => one.picture), ...later].some((one) => one.every((value) => value < 30))) black.push(`pause ${i} at frame ${at}`)
    if (!(await right())) wrong.push(`pause ${i} at frame ${at}: ${await look(s)}`)
  }
  console.log(`pauses on a plain video 40, with black frames ${black.length}, with a wrong picture after 3 s ${wrong.length}`)
  expect.soft(black, 'pauses with black frames').toEqual([])
  expect.soft(wrong, 'pauses that stay on another picture').toEqual([])
})

/** Reads the preview at every animation frame while something happens. */
async function during(s: Studio, act: () => Promise<unknown>) {
  await s.canvas.evaluate((canvas: HTMLCanvasElement) => {
    const small = new OffscreenCanvas(16, 9).getContext('2d', { willReadFrequently: true })!, seen: number[][] = []
    small.imageSmoothingEnabled = false
    const own = window as unknown as { __look: number; __seen: number[][] }
    const read = () => {
      small.drawImage(canvas, 0, 0, 16, 9)
      const { data } = small.getImageData(0, 0, 16, 9)
      seen.push([1, 6].flatMap((y) => Array.from({ length: 8 }, (_, i) => data[(y * 16 + i * 2) * 4 + 1])))
      own.__look = requestAnimationFrame(read)
    }
    own.__seen = seen
    read()
  })
  await act()
  return s.page.evaluate(() => {
    const own = window as unknown as { __look: number; __seen: number[][] }
    cancelAnimationFrame(own.__look)
    return own.__seen
  })
}

test(`${tries(20)} jumps and steps into another clip under a title have no black frame`, async ({ studio: s, page }, info) => {
  test.setTimeout(60_000 + tries(20) * 5000)
  await open(s, info, project({
    segments: [shot('a', 'clip', 0, 2), shot('b', 'other', 2, 4), shot('c', 'clip', 4, 6, { offset: 4 })],
    tracks: [{ id: 't1', kind: 'title' }], texts: [cue('.', 'title', 0, 6, { track: 't1' })],
  }, 'numbers long.mp4', 'numbers other.mp4'))
  const black: string[] = []
  for (let i = 0; i < tries(20); i++) {
    await page.keyboard.press('Home')
    await expect.poll(() => look(s)).toBe('a0')
    const jump = i % 2 === 0
    // A click from the first clip into the third, or a step back from the third into the second: both need another video.
    if (!jump) {
      await page.keyboard.press('Shift+ArrowRight')
      await page.keyboard.press('Shift+ArrowRight')
      await expect.poll(() => look(s)).toBe('a120')
    }
    const seen = await during(s, async () => {
      if (jump) await s.seek(4.5)
      else await page.keyboard.press('ArrowLeft')
      await expect.poll(async () => (await look(s)) === (jump ? 'a' + (await frame(s)) : 'b59')).toBe(true)
    })
    const dark = seen.filter((one) => one.every((value) => value < 30)).length
    if (dark) black.push(`${jump ? 'jump' : 'step'} ${i}: ${dark} frames`)
  }
  console.log(`jumps and steps ${tries(20)}, with black frames ${black.length}`)
  expect(black).toEqual([])
})

/** Half the arrivals on a held picture or the last one come from the front, half from behind, past the cut. */
async function steps(s: Studio, info: TestInfo, file: string, next: string, fps: number, length: number, pictures: number, times: number) {
  const { page } = s
  await open(s, info, project({ fps, segments: [shot('a', 'clip', 0, length), shot('b', 'other', length, length + 2)] }, file, next))
  // The frames from the last picture to the last one before the cut.
  const top = Math.max(pictures - 1, Math.ceil((length - 2e-6) * fps) - 1), want = 'a' + (pictures - 1)
  const go = async (key: string) => {
    const before = await frame(s, fps)
    await page.keyboard.press(key)
    await expect.poll(() => frame(s, fps)).not.toBe(before)
  }
  const failed: string[] = []
  for (let i = 0; i < times; i++) {
    const target = top - (Math.floor(i / 2) % (top - pictures + 2)), front = i % 2 === 0
    await page.keyboard.press('Home')
    await expect.poll(() => look(s)).toBe('a0')
    if (front) {
      while (target - (await frame(s, fps)) > 5) await go('Alt+ArrowRight')
      while ((await frame(s, fps)) < target) await go('ArrowRight')
    } else {
      await page.keyboard.press('Shift+ArrowRight')
      await expect.poll(() => look(s)).toBe('b0')
      // Right after a cut between frames the readout still has the number of the frame before it.
      if (target === top && i % 4 !== 3) await page.keyboard.press('ArrowLeft')
      else {
        await go('Alt+ArrowRight')
        for (let at = await frame(s, fps); at > target; at = await frame(s, fps)) await go(at - target >= 5 ? 'Alt+ArrowLeft' : 'ArrowLeft')
      }
      await expect.poll(() => frame(s, fps)).toBe(target)
    }
    let first = ''
    await expect.poll(async () => (first = await look(s)), { timeout: 3000 }).toBe(want).catch(() => {})
    await page.waitForTimeout(1000)
    const later = await look(s)
    if (first !== want || later !== want) failed.push(`${front ? 'from the front' : 'from behind'} onto frame ${target}: ${first}, 1 s later ${later}`)
  }
  console.log(`${file}: ${failed.length} of ${times} steps wrong`, failed.filter((line) => line.includes('black')).length, 'black')
  expect.soft(failed, `${file}: arrivals without the last picture ${want}`).toEqual([])
}

for (const file of FILES) {
  const [fps, sound] = shortPictures[file as keyof typeof shortPictures] ?? []
  if (fps)
    test(`steps onto the last picture of short ${file}.mp4, whose pictures end before its sound`, async ({ studio: s }, info) => {
      test.setTimeout(60_000 + tries(64) * 6000)
      await steps(s, info, `short ${file}.mp4`, `short next${fps}.mp4`, fps, sound / 48000, fps * 2, tries(64))
    })
}

for (const [file, length, pictures] of [['numbers 1080.mp4', 5.024, 150], ['numbers full.mp4', 5, 150]] as const)
  test(`steps onto the last picture of ${file}`, async ({ studio: s }, info) => {
    test.setTimeout(60_000 + tries(16) * 6000)
    await steps(s, info, file, 'short next30.mp4', 30, length, pictures, tries(16))
  })

test('steps onto the last picture of a video that MattCut exported', async ({ studio: s }, info) => {
  test.setTimeout(150_000 + tries(16) * 6000)
  await s.start('numbers.mp4')
  const { path } = await s.exportVideo()
  const file = `exported ${info.workerIndex}.mp4`
  copyFileSync(path, fixture(file))
  await steps(s, info, file, 'short next30.mp4', 30, 4.2, 126, tries(16))
})

// The outgoing clip of a dissolve is held on its last picture while the incoming one runs.
test(`${tries(20)} arrivals by clicks in a dissolve show the last picture of a short outgoing file`, async ({ studio: s, page }, info) => {
  test.setTimeout(60_000 + tries(20) * 8000)
  const length = 97600 / 48000
  await open(s, info, project({ segments: [shot('a', 'clip', 0, length), shot('b', 'other', length, length + 2, { transition: 'dissolve', transitionDuration: 1 })] }, 'short one30.mp4', 'short next30.mp4'))
  // The number of the outgoing picture: at this place its bits weigh 0.82 of the mix.
  const outgoing = async () => (await samples(s)).slice(0, 8).reduce((sum, value, i) => sum + (value > 128 ? 2 ** i : 0), 0)
  const failed: string[] = []
  for (let i = 0; i < tries(20); i++) {
    await page.keyboard.press('Home')
    await expect.poll(() => look(s)).toBe('a0')
    // A click far behind and then into the dissolve, so that both videos are new there.
    await s.seek(3.9)
    await s.seek(2.3)
    let first = 0
    await expect.poll(async () => (first = await outgoing()), { timeout: 3000 }).toBe(59).catch(() => {})
    await page.waitForTimeout(1000)
    const later = await outgoing()
    if (first !== 59 || later !== 59) failed.push(`arrival ${i}: picture ${first}, 1 s later ${later}`)
  }
  console.log(`arrivals in the dissolve: ${failed.length} of ${tries(20)} wrong`)
  expect(failed, 'arrivals without the last picture 59').toEqual([])
})

// An iPhone may load the first picture of a video only after a seek or play.
test('a video that gives its first picture only after a seek or play shows it at rest and plays', async ({ studio: s, page }, info) => {
  await gateVideos(page)
  await open(s, info, project({ segments: [shot('a', 'clip', 0, 8)] }, 'numbers long.mp4'))
  await page.evaluate(() => sessionStorage.setItem('gate', 'seek'))
  await page.reload()
  await s.idle()
  await s.seek(1)
  await expect.poll(() => look(s), { message: 'at rest', timeout: 3000 }).toBe('a' + (await frame(s)))
  const { last } = await playAndPause(s, 60)
  expect(Number(name(last).slice(1)), 'the last picture of the playback, ' + name(last)).toBeGreaterThan(45)
})

// Black stays black: nothing of the picture before may remain.
test('a gap, the middle of a fade through black and black footage are black after a pause, a step and a jump', async ({ studio: s, page }, info) => {
  test.setTimeout(120_000)
  // A gap from 2 to 3 s, a dip of 2 s from 5 s on, black footage from 8 s on.
  await open(s, info, project({
    magnet: false,
    segments: [shot('a', 'clip', 0, 2), shot('b', 'clip', 3, 5, { offset: 2 }), shot('c', 'clip', 5, 8, { offset: 4, transition: 'dip', transitionDuration: 2 }), shot('d', 'other', 8, 10)],
  }, 'numbers long.mp4', 'spoken beeps.mp4'))
  const brightest = () => s.canvas.evaluate((canvas: HTMLCanvasElement) => {
    const small = new OffscreenCanvas(64, 36).getContext('2d', { willReadFrequently: true })!
    small.drawImage(canvas, 0, 0, 64, 36)
    return Math.max(...small.getImageData(0, 0, 64, 36).data.filter((_, i) => i % 4 !== 3))
  })
  const black = async (what: string) => {
    // Two frames from the middle of the fade on, a little of the picture is back.
    await expect.poll(brightest, { message: what }).toBeLessThanOrEqual(30)
    await page.waitForTimeout(1000)
    expect(await brightest(), what + ', 1 s later').toBeLessThanOrEqual(30)
  }
  for (const [what, at] of [['the gap', 75], ['the fade', 180], ['the black footage', 270]] as const) {
    await s.seek((at - 9) / 30)
    const { seen } = await playAndPause(s, at)
    // Only the fade may still show a picture while it plays, so only the frames after the pause count.
    expect(Math.max(...seen.at(-1)!.picture), `paused in ${what}`).toBeLessThanOrEqual(30)
    await black(`paused in ${what} at frame ${await frame(s)}`)
    for (const [from, key] of [[at - 5, 'Alt+ArrowRight'], [at + 5, 'Alt+ArrowLeft']] as const) {
      await s.seek(from / 30)
      await page.keyboard.press(key)
      await black(`stepped ${key} into ${what}`)
    }
  }
  // Jumps: to the next cut, which the black footage begins with, and by a click into the gap and into the fade.
  await page.keyboard.press('Home')
  await expect.poll(() => look(s)).toBe('a0')
  for (let i = 0; i < 3; i++) await page.keyboard.press('Shift+ArrowRight')
  await black('jumped to the black footage')
  for (const [what, at] of [['the gap', 2.5], ['the middle of the fade', 6]] as const) {
    await page.keyboard.press('Home')
    await expect.poll(() => look(s)).toBe('a0')
    await s.seek(at)
    await black('a click into ' + what)
  }
})

// The repairs of the sample project, the held picture and the export, one after the other in one edit.
test('own footage over the sample, with a dissolve from a video whose pictures end before its sound: play, step, export and undo', async ({ studio: s, page }, info) => {
  test.setTimeout(300_000)
  await s.open()
  const sample = await s.shots.count()
  const own = () => s.import('short half25.mp4', 'short next25.mp4')
  await own()
  await expect(s.shots).toHaveCount(2)
  await expect(page.locator('.projectname')).toHaveText('My edit')
  await s.shots.nth(1).click()
  await page.getByLabel('Transition in').selectOption('dissolve')
  const duration = page.locator('.right').getByLabel('Duration (s)')
  await duration.fill('1')
  await duration.press('Enter')
  await s.expectDraft((d) => [d.segments[1].transition, d.segments[1].transitionDuration], ['dissolve', 1])
  const draft = await s.draft(), [first] = draft.segments, cut: number = first.end
  expect([first.offset, first.start, first.end], 'the first video is used to its very end').toEqual([0, 0, draft.clips.find(({ id }: { id: string }) => id === first.clipId).duration])
  expect(cut, 'the sound is longer than the 50 pictures').toBeGreaterThan(2)

  /** The picture of the timeline at a frame: the first video, its picture 49 held under the dissolve, then the second one. */
  const wanted = (at: number) => {
    const into = at / 30 - cut
    if (into < 0) return picture(Math.min(49, Math.floor((at / 30 + 0.0005) * 25)))
    const to = picture(Math.floor((into + 0.0005) * 25), true), progress = Math.min(1, into), mix = progress * progress * (3 - 2 * progress)
    return picture(49).map((value, i) => value * (1 - mix) + to[i] * mix)
  }
  /** As near as the colours of the small files come. */
  const right = (seen: number[], want: number[]) => seen.every((value, i) => Math.abs(value - want[i]) <= 30)
  const dark = (all: number[][]) => all.filter((one) => one.every((value) => value < 30)).length
  const failed: string[] = []
  const check = async (what: string, at: number) => {
    await expect.poll(async () => right(await samples(s), wanted(at)), { timeout: 3000 }).toBe(true).catch(() => {})
    // Until the picture stays.
    await s.picture()
    const seen = await samples(s)
    if (!right(seen, wanted(at))) failed.push(`${what}, frame ${at}: ${seen.map(Math.round)} instead of ${wanted(at).map(Math.round)}`)
  }
  const go = async (to: number) => {
    await s.seek(to / 30)
    for (let at = await frame(s); at !== to; at = await frame(s)) {
      await page.keyboard.press(at < to ? 'ArrowRight' : 'ArrowLeft')
      await expect.poll(() => frame(s)).not.toBe(at)
    }
  }

  for (const place of [63, 66, 69, 72, 74, 77, 80, 82, 85, 87]) {
    await go(50)
    const seen = await during(s, () => playAndPause(s, place))
    if (dark(seen)) failed.push(`pause at ${place}: ${dark(seen)} black frames`)
    const at = await frame(s)
    expect(at / 30 - cut, `paused in the dissolve, at frame ${at}`).toBeGreaterThan(0)
    expect(at / 30 - cut, `paused in the dissolve, at frame ${at}`).toBeLessThan(1)
    await check(`pause ${place}`, at)
  }

  for (let i = 0; i < 10; i++) {
    const from = 61 + i
    await go(from)
    const seen = await during(s, async () => {
      for (let at = from - 1; at >= 59; at--) {
        await page.keyboard.press('ArrowLeft')
        await expect.poll(() => frame(s)).toBe(at)
        await check(`step back from ${from}`, at)
      }
    })
    if (dark(seen)) failed.push(`steps back from ${from}: ${dark(seen)} black frames`)
  }

  const places = Array.from({ length: 41 }, (_, i) => 55 + i), shown: number[][] = []
  await go(places[0])
  for (const at of places) {
    if (at > places[0]) await page.keyboard.press('ArrowRight')
    await expect.poll(() => frame(s)).toBe(at)
    await check('preview for the export', at)
    shown.push(await samples(s))
  }
  const { path } = await s.exportVideo()
  const raw = execFileSync('ffmpeg', ['-v', 'error', '-i', path, '-vf', 'scale=16:9:flags=neighbor', '-pix_fmt', 'rgb24', '-f', 'rawvideo', '-'], { maxBuffer: 1e9 })
  const size = 16 * 9 * 3
  places.forEach((at, i) => {
    const out = [1, 6].flatMap((y) => Array.from({ length: 8 }, (_, x) => raw[at * size + (y * 16 + x * 2) * 3 + 1]))
    if (!right(out, wanted(at)) || !right(out, shown[i])) failed.push(`export, frame ${at}: ${out}, preview ${shown[i]}, wanted ${wanted(at).map(Math.round)}`)
  })
  expect(failed).toEqual([])
  await page.keyboard.press('Escape')

  for (let i = 0; i < 6 && (await s.shots.count()) !== sample; i++) {
    await page.getByTitle('Undo (Ctrl+Z)').click()
    await s.saved()
  }
  await expect(s.shots).toHaveCount(sample)
  await own()
  await expect(s.shots).toHaveCount(2)
  await expect(page.locator('.projectname')).toHaveText('My edit')
})
