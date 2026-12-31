import type { TestInfo } from '@playwright/test'
import { openProject, project, shot, cue } from '../project'
import { test, expect, type Studio } from '../studio'

// The preview may be black only where the timeline is black or empty. PAUSES and TRIES make the longer runs.
const PAUSES = Number(process.env.PAUSES ?? 30)
const tries = (usual: number) => Number(process.env.TRIES ?? usual)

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
