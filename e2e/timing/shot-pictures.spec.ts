import type { TestInfo } from '@playwright/test'
import { expectVideos, makeCopy, renderAll, renderedLines, until, watchVideos } from '../cache'
import { openProject, project, shot } from '../project'
import { test, expect, type Draft, type Studio } from '../studio'

// During playback no shot may show a picture from outside of it, whatever the clock of its video does. Here the clock of the
// timeline is behind by more than a picture, so that every video runs ahead over the end of its shot.
// Each test has a page of its own, because the clock of a muted test browser slows down after about 25 seconds of playback.

type File = 'one' | 'other'
type Seen = { at: number; file?: File; frame: number }
type Drawn = Seen & { video: number }
type Records = {
  /** What was on the canvas, and what was drawn of the videos for it and for the angles. */
  canvas: (Seen & { black: boolean })[]
  drawn: Drawn[]
  /** The stamps in seconds of the pictures that the browser handed out, with the number of their video. */
  given: { video: number; stamp: number }[]
  angles: Seen[]
  /** When a video was sent to another time, and where to. */
  jumps: { at: number; to: number }[]
  /** The pictures of videos that were made and closed, and the most that one video had open after a frame. */
  made: number
  closed: number
  most: number
  /** Set by a test: a video that shows its shot from here on stands still at a picture from before it. */
  stuck?: { file: File; from: number; since?: number }
}
type Recorder = Window & { __pictures: Records; __stop: () => void }

function record() {
  const all: Records = { canvas: [], drawn: [], given: [], angles: [], jumps: [], made: 0, closed: 0, most: 0 }
  ;(window as unknown as Recorder).__pictures = all
  const small = new OffscreenCanvas(16, 9).getContext('2d', { willReadFrequently: true })!
  small.imageSmoothingEnabled = false
  const read = (picture: CanvasImageSource) => {
    small.drawImage(picture, 0, 0, 16, 9)
    const { data } = small.getImageData(0, 0, 16, 9), pixel = (x: number, y: number) => data.slice((y * 16 + x) * 4, (y * 16 + x) * 4 + 3)
    const is = (list: number[][]) => list.every(([x, ...color]) => color.every((value, c) => Math.abs(pixel(x, 6)[c] - value) < 25))
    let frame = 0
    for (let i = 0; i < 8; i++) if (pixel(i * 2, 1)[1] > 128) frame += 2 ** i
    const file: File | undefined = is([[0, 200, 60, 40], [14, 160, 90, 170]]) ? 'one' : is([[0, 160, 90, 170], [14, 200, 60, 40]]) ? 'other' : undefined
    // The darkest color of the files is 20.
    return { at: performance.now(), file, frame, black: Array.from({ length: 16 }, (_, x) => pixel(x, 6)).some((color) => color.every((value) => value < 10)) }
  }

  // The first look at the clock after the key is for the start. All later ones are for the pictures.
  let pressed = false, begun = false, held: number | undefined
  window.addEventListener('keydown', ({ key }) => { pressed ||= key === 'p' }, true)
  const clock = Object.getOwnPropertyDescriptor(BaseAudioContext.prototype, 'currentTime')!
  Object.defineProperty(BaseAudioContext.prototype, 'currentTime', {
    ...clock,
    get(this: BaseAudioContext) {
      const real: number = clock.get!.call(this)
      if (!pressed || !(this instanceof AudioContext)) return real
      if (!begun) {
        begun = true
        return real
      }
      held ??= real
      return Math.max(held, real - 0.055)
    },
  })

  const Real = window.VideoFrame, owners = new Map<VideoFrame, HTMLVideoElement>(), videos: HTMLVideoElement[] = []
  const numberOf = (video: HTMLVideoElement) => (videos.includes(video) ? videos.indexOf(video) : videos.push(video) - 1)
  let still: { video: HTMLVideoElement; frame: VideoFrame } | undefined
  window.VideoFrame = new Proxy(Real, {
    construct(_, args: [HTMLVideoElement, VideoFrameInit?]) {
      let frame = new Real(...args)
      const [video] = args, { stuck } = all
      if (!(video instanceof HTMLVideoElement)) return frame
      if (stuck && !stuck.since && video.currentTime >= stuck.from && read(frame).file === stuck.file) {
        still = { video, frame: new Real(frame, { timestamp: Math.round((stuck.from - 1) * 1e6) }) }
        stuck.since = performance.now()
      }
      if (still?.video === video) {
        frame.close()
        frame = still.frame.clone()
      }
      all.made++
      all.given.push({ video: numberOf(video), stamp: frame.timestamp / 1e6 })
      owners.set(frame, video)
      const close = frame.close.bind(frame)
      frame.close = () => {
        if (owners.delete(frame)) all.closed++
        close()
      }
      return frame
    },
  })
  const time = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, 'currentTime')!
  Object.defineProperty(HTMLMediaElement.prototype, 'currentTime', {
    ...time,
    set(this: HTMLMediaElement, to: number) {
      if (pressed) all.jumps.push({ at: performance.now(), to })
      // A jump gets a video that stands still going again.
      if (still?.video === this) {
        still.frame.close()
        still = undefined
      }
      time.set!.call(this, to)
    },
  })

  const upload = WebGL2RenderingContext.prototype.texImage2D as unknown as (...args: unknown[]) => void
  WebGL2RenderingContext.prototype.texImage2D = function (this: WebGL2RenderingContext, ...args: unknown[]) {
    const picture = args.at(-1), { canvas } = this
    if (pressed && (picture instanceof HTMLVideoElement || picture instanceof Real) && canvas instanceof HTMLCanvasElement) {
      const { black, ...seen } = read(picture)
      if (canvas.ariaLabel === 'Video preview') all.drawn.push({ ...seen, video: numberOf(picture instanceof Real ? owners.get(picture)! : picture) })
      else if (canvas.closest('[aria-label="Angles"]')) all.angles.push(seen)
    }
    return upload.apply(this, args)
  } as unknown as typeof WebGL2RenderingContext.prototype.texImage2D

  let running = true
  const look = () => {
    const canvas = document.querySelector<HTMLCanvasElement>('canvas[aria-label="Video preview"]')
    if (pressed && running && canvas) all.canvas.push(read(canvas))
    const open = new Map<HTMLVideoElement, number>()
    for (const video of owners.values()) open.set(video, (open.get(video) ?? 0) + 1)
    all.most = Math.max(all.most, ...open.values())
    requestAnimationFrame(look)
  }
  requestAnimationFrame(look)
  ;(window as unknown as Recorder).__stop = () => { running = false }
}

const records = (s: Studio) => s.page.evaluate(() => (window as unknown as Recorder).__pictures)
type Part = [file: File, first: number, last: number]
const fits = ({ file, frame }: Seen, [wanted, first, last]: Part) => file === wanted && frame >= first && frame <= last
const name = ({ file, frame }: Seen) => `${file} ${frame}`
/** The pictures that do not come from the shot whose turn it is. */
function strange(pictures: Seen[], parts: Part[]) {
  let part = 0
  return pictures.flatMap((picture, i) => {
    const next = parts.findIndex((one, k) => k >= part && fits(picture, one))
    if (next < 0) return [`${i ? name(pictures[i - 1]) : 'nothing'} to ${name(picture)}`]
    part = next
    return []
  })
}

/** Plays from a time to another one, and checks that every picture comes from the shot whose turn it is. */
async function plays(s: Studio, from: number, to: number, parts: Part[], during?: () => Promise<unknown>) {
  const { page } = s
  if (from) await s.seek(from)
  else await page.keyboard.press('Home')
  // The pictures of the start are there.
  await expect.poll(() => page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))).then(() => true))).toBe(true)
  await page.waitForTimeout(300)
  await page.keyboard.press('p')
  await during?.()
  await until(s, to)
  await page.evaluate(() => (window as unknown as Recorder).__stop())
  await page.keyboard.press('k')
  const all = await records(s), { canvas, drawn } = all
  // The correction of a clock that is far off can step back inside a shot. That is not what these tests are about.
  const back = canvas.flatMap((one, i) => (i && one.file === canvas[i - 1].file && one.frame < canvas[i - 1].frame ? [`${name(canvas[i - 1])} to ${name(one)}`] : []))
  if (back.length) console.log('steps back inside a file:', back.join(', '))
  expect(canvas.length).toBeGreaterThan(20)
  expect(canvas.filter(({ black }) => black).length, 'black pictures').toBe(0)
  expect(strange(drawn, parts), 'drawn').toEqual([])
  expect(strange(canvas, parts), 'on the canvas').toEqual([])
  for (const part of parts) expect(canvas.some((one) => fits(one, part)), `${part.join(' ')} is seen`).toBe(true)
  return all
}
const open = async (s: Studio, info: TestInfo, scene: Draft, video = 'numbers long.mp4') => {
  await s.page.addInitScript(record)
  await s.open()
  await openProject(s, info, project(scene, video, 'numbers other.mp4'))
}
const two = (more: Draft = {}) => [shot('a', 'clip', 0, 2), shot('b', 'other', 2, 5, { offset: 1, ...more })]

test('[CUT-01] no shot shows a picture from after its end: a plain cut', async ({ studio: s }, info) => {
  await open(s, info, { segments: two() })
  await plays(s, 0, 3, [['one', 0, 59], ['other', 30, 119]])
})

test('[CUT-02] every picture that is kept of a video is closed again', async ({ studio: s, page }, info) => {
  await open(s, info, { segments: two() })
  await plays(s, 0, 3, [['one', 0, 59], ['other', 30, 119]])
  await expect.poll(async () => { const { made, closed } = await records(s); return made - closed }).toBe(0)
  const { made, closed, most } = await records(s)
  console.log('pictures made', made, 'closed', closed, 'most open of one video', most)
  expect(made).toBeGreaterThan(100)
  expect(most).toBe(1)
  // Also when the project is closed while it plays.
  await page.keyboard.press('Home')
  await page.keyboard.press('p')
  await until(s, 1)
  await s.click('Projects')
  await s.click('New project')
  await expect(s.shots).toHaveCount(0)
  await expect.poll(async () => { const { made, closed } = await records(s); return made - closed }).toBe(0)
})

test('[CUT-03] a cut between shots with another speed', async ({ studio: s }, info) => {
  await open(s, info, { segments: [shot('a', 'clip', 0, 2, { speed: 2 }), shot('b', 'other', 2, 5, { offset: 1, speed: 0.5 })] })
  await plays(s, 0, 3, [['one', 0, 119], ['other', 30, 74]])
})

test('[CUT-04] a transition that shows both shots ends the first one with its last picture', async ({ studio: s, page }, info) => {
  await open(s, info, { segments: two({ transition: 'wipe-left', transitionDuration: 0.4 }) })
  await page.keyboard.press('Home')
  await page.waitForTimeout(300)
  await page.keyboard.press('p')
  await until(s, 3)
  await page.keyboard.press('k')
  const { canvas, drawn } = await records(s)
  expect(canvas.filter(({ black }) => black)).toEqual([])
  const of = (file: File) => drawn.filter((one) => one.file === file)
  expect(strange(of('one'), [['one', 0, 71]])).toEqual([])
  expect(strange(of('other'), [['other', 30, 119]])).toEqual([])
  expect(of('one').at(-1)!.frame).toBeGreaterThan(65)
  expect(drawn.filter(({ file }) => !file)).toEqual([])
})

test('[CUT-05] a compound clip limits the shots in it', async ({ studio: s }, info) => {
  await open(s, info, {
    compounds: [{ id: 'inside', duration: 6, scene: { segments: [shot('x', 'clip', 0, 2), shot('y', 'other', 2, 6)] } }],
    segments: [shot('a', 'inside', 0, 2, { offset: 1 }), shot('b', 'clip', 2, 5, { offset: 5 })],
  })
  await plays(s, 0, 3, [['one', 30, 59], ['other', 0, 29], ['one', 150, 239]])
})

// The parts are from 0 to 5 and from 5 to 8 seconds, with a cut where they meet and one inside each.
const around = [shot('a', 'clip', 0, 3.5), shot('b', 'other', 3.5, 5, { offset: 1 }), shot('c', 'clip', 5, 6.5, { offset: 5 }), shot('d', 'other', 6.5, 8, { offset: 5 })]
const allFour: Part[] = [['one', 0, 104], ['other', 30, 74], ['one', 150, 194], ['other', 150, 194]]
for (const [title, change] of [['a cut inside a rendered part, and from part to part', undefined], ['from a part to the live timeline', 7.5], ['from the live timeline to a part', 1]] as const)
  test('[CUT-06] ' + title, async ({ studio: s, page }, info) => {
    await open(s, info, { segments: around })
    await renderAll(s, 2)
    if (change) {
      // A split keeps every picture, but the part no longer counts.
      await s.seek(change)
      await page.keyboard.press('b')
      await expect(renderedLines(s)).toHaveCount(1)
    }
    await plays(s, 2.8, 7.2, allFour)
  })

// A turn of the file is 4.2 seconds, so the shot ends 0.6 seconds into its second or third one.
for (const [title, copy, offset] of [['a video that repeats within its shot', false, 3], ['a copy that repeats within its shot', true, 3], ['a copy in a shot from a later turn', true, 7.2]] as const)
  test('[CUT-07] ' + title, async ({ studio: s, page }, info) => {
    await watchVideos(page)
    await open(s, info, { segments: [shot('a', 'clip', 0, 1.8, { offset }), shot('b', 'other', 1.8, 4, { offset: 1 })] }, 'numbers.mp4')
    if (copy) {
      await makeCopy(s, 'numbers.mp4')
      await expectVideos(page, 720, 540)
    }
    const { canvas } = await plays(s, 0, 2.8, [['one', 90, 125], ['one', 0, 18], ['other', 30, 119]])
    expect(canvas.some((one) => fits(one, ['one', 12, 18]))).toBe(true)
  })

test('[CUT-08] an edit during playback shows no old picture', async ({ studio: s, page }, info) => {
  await open(s, info, { segments: [shot('a', 'clip', 0, 8), shot('b', 'other', 8, 10)] })
  await s.seek(5)
  await page.keyboard.press('q')
  await s.expectDraft((d) => Math.round(d.segments[0].offset * 10), 50)
  await page.keyboard.press('Control+z')
  await s.expectDraft((d) => d.segments[0].offset, 0)
  await page.keyboard.press('Home')
  await page.waitForTimeout(300)
  await page.keyboard.press('p')
  await until(s, 1)
  await page.keyboard.press('Control+y')
  await expect.poll(async () => (await records(s)).drawn.some(({ frame }) => frame >= 150)).toBe(true)
  await page.waitForTimeout(500)
  const { canvas, drawn, jumps } = await records(s)
  expect(canvas.filter(({ black }) => black)).toEqual([])
  // The new shot begins with the jump of the video into it.
  const jump = jumps.find(({ to }) => to > 4.9)!
  expect(drawn.filter(({ at, frame }) => at > jump.at && frame < 149).map(name)).toEqual([])
  expect(drawn.filter(({ at }) => at < jump.at).every(({ frame }) => frame < 100)).toBe(true)
})

test('[CUT-09] a video that stands still outside its shot is sent back into it, and the playback goes on', async ({ studio: s, page }, info) => {
  await open(s, info, { segments: two() })
  await page.evaluate(() => { (window as unknown as Recorder).__pictures.stuck = { file: 'other', from: 1.5 } })
  const { canvas, jumps, stuck } = await plays(s, 0, 4, [['one', 0, 59], ['other', 30, 119]])
  const back = jumps.find(({ at }) => at > stuck!.since!)!
  console.log('sent back after ms', Math.round(back.at - stuck!.since!))
  expect(back.at - stuck!.since!).toBeGreaterThan(200)
  expect(back.at - stuck!.since!).toBeLessThan(400)
  expect(canvas.at(-1)!.frame).toBeGreaterThan(80)
})

// The first one holds a picture that it kept. The others have none yet, because their video stands still from the cut on.
// The time of a video can be a little behind its picture, so in the part it stands still from just before the cut.
for (const [title, part, from, file, least] of [
  ['a picture is held', false, 1.5, 'other', 40], ['a shot has no picture yet', false, 1, 'one', 55], ['a rendered part has no picture yet', true, 3.4, 'one', 100],
] as const)
  test('[CUT-13] the canvas is not black when its size changes while ' + title, async ({ studio: s, page }, info) => {
    await open(s, info, { segments: part ? around : two() })
    if (part) await renderAll(s, 2)
    await page.evaluate((from) => { (window as unknown as Recorder).__pictures.stuck = { file: 'other', from } }, from)
    let changed = { at: 0, width: 0, before: 0 }
    const { canvas, jumps, stuck } = await plays(s, part ? 2.5 : 0, part ? 4.7 : 4, part ? [['one', 75, 104], ['other', 30, 74]] : [['one', 0, 59], ['other', 30, 119]], async () => {
      changed = await page.evaluate(async () => {
        const { stuck } = (window as unknown as Recorder).__pictures, frame = () => new Promise(requestAnimationFrame)
        const canvas = document.querySelector<HTMLCanvasElement>('canvas[aria-label="Video preview"]')!, quality = document.querySelector<HTMLSelectElement>('[aria-label="Preview quality"]')!, before = canvas.width
        while (!stuck!.since) await frame()
        await frame()
        quality.value = 'half'
        quality.dispatchEvent(new Event('change', { bubbles: true }))
        const at = performance.now()
        await frame()
        return { at, width: canvas.width, before }
      })
    })
    expect(changed.width).toBe(changed.before / 2)
    // The change came while the video stood still.
    const back = jumps.find(({ at }) => at > stuck!.since!)!, during = canvas.filter(({ at }) => at > changed.at && at < back.at)
    console.log('looks between the change and the jump', during.length, 'black', during.filter(({ black }) => black).length, 'pictures', [...new Set(during.map(name))].join(', '))
    expect(during.length).toBeGreaterThan(1)
    // The last right picture stays.
    const last = canvas.findLast(({ at }) => at < changed.at)!
    expect([...new Set(during.map(name))]).toEqual([name(last)])
    expect(last.file).toBe(file)
    expect(last.frame).toBeGreaterThanOrEqual(least)
  })

// For a time after the end of the pictures Chromium shows the one before the last, also while stopped.
test('[CUT-10] a shot from after the last picture of its file shows that picture', async ({ studio: s }, info) => {
  await open(s, info, { segments: [shot('a', 'other', 0, 1.5), shot('b', 'clip', 1.5, 2.7, { offset: 3 }), shot('c', 'other', 2.7, 5, { offset: 3 })] }, 'numbers long sound.mp4')
  await plays(s, 0, 3.5, [['other', 0, 44], ['one', 58, 59], ['other', 90, 158]])
})

for (const [file, stamp] of [
  ['23.976', (n) => (n * 1001) / 24000], ['29.97', (n) => (n * 1001) / 30000], ['60', (n) => n / 60], ['uneven', (n) => (n + 0.35 * (n % 3)) / 30],
] as [string, (n: number) => number][])
  test('[CUT-11] the first and the last picture of a shot are seen: ' + file, async ({ studio: s }, info) => {
    const frames = Array.from({ length: 250 }, (_, n) => n)
    /** The pictures of a part of the file. */
    const part = (from: number, to: number): Part => {
      const of = frames.filter((n) => stamp(n + 1) > from + 1e-4 && stamp(n) < to - 1e-4)
      return ['one', of[0], of.at(-1)!]
    }
    // Not at 2 seconds, where the last picture of the uneven file is shorter than a frame of the screen.
    const cut = 2 + 1 / 30
    await open(s, info, { segments: [shot('a', 'clip', 0, cut - 0.5, { offset: 0.5 }), shot('b', 'other', cut - 0.5, cut + 0.5), shot('c', 'clip', cut + 0.5, 4.5, { offset: cut })] }, `numbers ${file}.mp4`)
    const parts = [part(0.5, cut), ['other', 0, 29], part(cut, 4)] as Part[]
    const { canvas, drawn, given } = await plays(s, 0, 3.5, parts)
    const seen = new Set(canvas.map(name))
    expect(seen).toContain('one ' + parts[0][1])
    expect(seen).toContain('one ' + parts[2][1])
    expect(seen).toContain('other 0')
    // At 60 pictures a second the browser itself leaves out some, on a screen that is no faster.
    if (file !== '60') expect(seen).toContain('one ' + parts[0][2])
    // A video that has just begun can be behind, so that the browser does not have its last picture yet at the cut.
    // None that it hands out is lost.
    const ones = drawn.filter((one) => one.file === 'one'), others = drawn.filter((one) => one.file === 'other')
    for (const [list, [, first, last], stampOf] of [[ones, parts[0], stamp], [others, parts[1], (n: number) => n / 30], [ones.toReversed(), parts[2], stamp]] as const) {
      const { video } = list[0], shown = new Set(list.filter((one) => one.video === video).map(({ frame }) => frame))
      const right = given.filter((one) => one.video === video).map((one) => frames.findIndex((n) => Math.abs(stampOf(n) - one.stamp) < 1e-3)).filter((n) => n >= first && n <= last)
      expect(new Set(right).size).toBeGreaterThan(15)
      expect(right.filter((n) => !shown.has(n))).toEqual([])
    }
  })

for (const shown of [false, true])
  test(`[CUT-12] a switch between two cameras${shown ? ' while the angles are shown' : ''}`, async ({ studio: s }, info) => {
    const cams = (id: string, start: number, end: number, angle: string) => shot(id, 'Cameras', start, end, { angle, offset: start })
    await open(s, info, {
      compounds: [{
        id: 'Cameras', duration: 8, multicam: { sound: 'a' },
        scene: { tracks: [{ id: 'a', kind: 'overlay' }, { id: 'b', kind: 'overlay' }], overlays: [shot('in a', 'clip', 0, 8, { track: 'a' }), shot('in b', 'other', 0, 8, { track: 'b' })] },
      }],
      segments: [cams('first', 0, 2, 'a'), cams('second', 2, 5, 'b')],
    })
    if (shown) {
      await s.button('Angles').click()
      await expect(s.page.getByRole('group', { name: 'Angles' }).getByRole('button')).toHaveCount(2)
    }
    const { angles } = await plays(s, 0, 3, [['one', 0, 59], ['other', 60, 149]])
    if (!shown) return
    // Both cameras run on in the angles.
    for (const file of ['one', 'other'] as const) {
      const of = angles.filter((one) => one.file === file)
      expect(of.at(-1)!.frame).toBeGreaterThan(80)
      const holds = of.slice(1).map(({ at }, i) => at - of[i].at)
      console.log(file, 'longest time without the angles in ms', Math.round(Math.max(...holds)))
      expect(Math.max(...holds)).toBeLessThan(300)
    }
  })
