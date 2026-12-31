import type { Page } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { expect, fixture, type RGB, type Studio } from './studio'

/**
 * A browser that loads the first picture of a video late or never. Call it before the page opens. It acts while
 * sessionStorage has 'gate': 'seek' gives the picture only after currentTime was set or play was called, as an iPhone may,
 * a number gives it that many ms after the metadata, and 'never' does not. Until then readyState stays at
 * HAVE_METADATA, and loadeddata and canplay are held back.
 */
export const gateVideos = (page: Page) =>
  page.addInitScript(() => {
    const ready = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, 'readyState')!.get!
    const time = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, 'currentTime')!
    const given = new WeakSet<HTMLMediaElement>()
    const held = (video: HTMLMediaElement) => !!sessionStorage.getItem('gate') && video instanceof HTMLVideoElement && !given.has(video)
    const give = (video: HTMLMediaElement) => {
      if (given.has(video)) return
      given.add(video)
      // What was held back.
      window.setTimeout(() => ['loadeddata', 'canplay'].forEach((type) => video.dispatchEvent(new Event(type))), 50)
    }
    const asked = (video: HTMLMediaElement) => {
      if (sessionStorage.getItem('gate') === 'seek') give(video)
    }
    Object.defineProperty(HTMLMediaElement.prototype, 'readyState', {
      configurable: true,
      get(this: HTMLMediaElement) {
        const state = ready.call(this) as number
        return held(this) ? Math.min(state, 1) : state
      },
    })
    Object.defineProperty(HTMLMediaElement.prototype, 'currentTime', {
      configurable: true,
      get: time.get,
      set(this: HTMLMediaElement, value: number) {
        asked(this)
        time.set!.call(this, value)
      },
    })
    const play = HTMLMediaElement.prototype.play
    HTMLMediaElement.prototype.play = function () {
      asked(this)
      return play.call(this)
    }
    const make = document.createElement.bind(document)
    document.createElement = ((name: string, options?: ElementCreationOptions) => {
      const element = make(name, options)
      if (element instanceof HTMLVideoElement) {
        // The first listener at the element, so that it can stop the others.
        for (const type of ['loadeddata', 'canplay'])
          element.addEventListener(type, (event) => held(element) && event.stopImmediatePropagation(), true)
        element.addEventListener('loadedmetadata', () => {
          const after = Number(sessionStorage.getItem('gate'))
          if (after) window.setTimeout(() => give(element), after)
        })
      }
      return element
    }) as typeof document.createElement
  })

/** Keeps every video element that the page makes, to see which files the preview reads. Call it before the page opens. */
export const watchVideos = (page: Page) =>
  page.addInitScript(() => {
    const list: HTMLVideoElement[] = [], make = document.createElement.bind(document)
    ;(window as unknown as { __videos: HTMLVideoElement[] }).__videos = list
    document.createElement = ((name: string, options?: ElementCreationOptions) => {
      const element = make(name, options)
      if (element instanceof HTMLVideoElement) list.push(element)
      return element
    }) as typeof document.createElement
  })
/** The short edges of the videos that the preview has open. 0 while one jumps. */
export const openVideos = (page: Page) =>
  page.evaluate(() => (window as unknown as { __videos: HTMLVideoElement[] }).__videos
    .filter((video) => video.crossOrigin && video.getAttribute('src')).map((video) => (video.seeking ? 0 : Math.min(video.videoWidth, video.videoHeight))))
export async function expectVideos(page: Page, ...edges: number[]) {
  await expect.poll(() => openVideos(page)).toEqual(edges)
  // The picture is drawn with the frame after the jump.
  await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))))
}

/** The files in the store and their records. */
export const stored = (page: Page) =>
  page.evaluate(async () => {
    const files: Record<string, number> = {}
    const folder = await (await navigator.storage.getDirectory()).getDirectoryHandle('cache', { create: true })
    for await (const [name, handle] of (folder as unknown as { entries(): AsyncIterable<[string, FileSystemFileHandle]> }).entries())
      files[name] = await handle.getFile().then((file) => file.size, () => -1)
    const db = await new Promise<IDBDatabase>((ok, bad) => {
      const request = indexedDB.open('mattcut-cache', 1)
      request.onupgradeneeded = () => request.result.createObjectStore('files', { keyPath: 'name' })
      request.onsuccess = () => ok(request.result)
      request.onerror = () => bad(request.error)
    })
    const records = await new Promise<{ name: string; kind: string; size: number; used: number }[]>((ok) => {
      const request = db.transaction('files').objectStore('files').getAll()
      request.onsuccess = () => ok(request.result)
    })
    db.close()
    return { files, records }
  })
/** Puts files with records into the store, as if they had been made before. */
export const store = (page: Page, list: { name: string; kind?: string; size?: number; used?: number; bytes?: number[]; record?: boolean }[]) =>
  page.evaluate(async (list) => {
    const folder = await (await navigator.storage.getDirectory()).getDirectoryHandle('cache', { create: true })
    const db = await new Promise<IDBDatabase>((ok) => {
      const request = indexedDB.open('mattcut-cache', 1)
      request.onupgradeneeded = () => request.result.createObjectStore('files', { keyPath: 'name' })
      request.onsuccess = () => ok(request.result)
    })
    for (const { name, kind = 'copy', size, used = 1, bytes = [0], record = true } of list) {
      const writable = await (await folder.getFileHandle(name, { create: true })).createWritable()
      await writable.write(new Uint8Array(bytes))
      await writable.close()
      if (!record) continue
      await new Promise((ok) => {
        const transaction = db.transaction('files', 'readwrite')
        transaction.objectStore('files').put({ name, kind, size: size ?? bytes.length, used })
        transaction.oncomplete = ok
      })
    }
    db.close()
  }, list)

export const copyButton = (s: Studio, file: string, verb: 'Make' | 'Cancel' | 'Remove') => s.button(`${verb} preview copy · ${file}`)
export async function makeCopy(s: Studio, file: string) {
  await copyButton(s, file, 'Make').click()
  await expect(copyButton(s, file, 'Remove')).toBeVisible({ timeout: 45_000 })
}

/** Reads a numbered picture from the preview: the frame and the eight flat colors. */
export const numbered = (s: Studio, sideways = false) =>
  s.canvas.evaluate((canvas: HTMLCanvasElement, sideways): { frame: number; colors: RGB[] } => {
    const copy = new OffscreenCanvas(canvas.width, canvas.height).getContext('2d', { willReadFrequently: true })!
    copy.drawImage(canvas, 0, 0)
    // A phone video that stands upright was turned clockwise.
    const at = (x: number, y: number) => {
      const [px, py] = sideways ? [1 - y, x] : [x, y]
      return Array.from(copy.getImageData(Math.round(canvas.width * px), Math.round(canvas.height * py), 1, 1).data.slice(0, 3)) as RGB
    }
    const places = Array.from({ length: 8 }, (_, i) => (i + 0.5) / 8)
    return { frame: places.reduce((sum, x, i) => sum + (at(x, 1 / 6)[1] > 128 ? 2 ** i : 0), 0), colors: places.map((x) => at(x, 0.7)) }
  }, sideways)

/** The numbered pictures that the preview shows while something happens. -1 is a picture that is not a numbered one. */
export async function playing(s: Studio, act: () => Promise<unknown>) {
  await s.canvas.evaluate((canvas: HTMLCanvasElement) => {
    const seen: { at: number; frame: number }[] = [], small = new OffscreenCanvas(16, 9).getContext('2d', { willReadFrequently: true })!
    small.imageSmoothingEnabled = false
    const look = () => {
      small.drawImage(canvas, 0, 0, 16, 9)
      const { data } = small.getImageData(0, 0, 16, 9)
      const pixel = (x: number, y: number) => data.slice((y * 16 + x) * 4, (y * 16 + x) * 4 + 3)
      const flat = [[0, 200, 60, 40], [6, 128, 128, 128], [12, 235, 235, 235]].every(([x, ...color]) => color.every((value, c) => Math.abs(pixel(x, 6)[c] - value) < 20))
      let frame = 0
      for (let i = 0; i < 8; i++) if (pixel(i * 2, 1)[1] > 128) frame += 2 ** i
      seen.push({ at: performance.now(), frame: flat ? frame : -1 })
      ;(window as unknown as { __look: number }).__look = requestAnimationFrame(look)
    }
    look()
    ;(window as unknown as { __seen: unknown }).__seen = seen
  })
  await act()
  return s.page.evaluate(() => {
    const w = window as unknown as { __look: number; __seen: { at: number; frame: number }[] }
    cancelAnimationFrame(w.__look)
    return w.__seen
  })
}

export const until = (s: Studio, time: number) => expect.poll(() => s.time(), { intervals: [50], timeout: 20_000 }).toBeGreaterThan(time)

/** A page of the app's own origin without the app. */
export const elsewhere = (page: Page) => page.goto('/mattcut/demo/1.jpg')
/** Opens the page again with other content in the copies that it made. */
export async function falsify(s: Studio, file?: string) {
  const { records } = await stored(s.page)
  await elsewhere(s.page)
  const bytes = file ? [...readFileSync(fixture(file))] : [1, 2, 3]
  await store(s.page, records.map(({ name }) => ({ name, bytes })))
  await s.page.goto(s.url)
  await s.idle()
}
export const videoFrames = (path: string) => execFileSync('ffmpeg', ['-v', 'error', '-i', path, '-map', '0:v', '-f', 'framemd5', '-'], { maxBuffer: 1e8 }).toString()

export const smooth = (s: Studio) => s.page.getByRole('dialog', { name: 'Smooth playback' })
export const openSmooth = async (s: Studio) => {
  if (!(await smooth(s).isVisible())) await s.click('Smooth playback')
  await expect(smooth(s)).toBeVisible()
}
export const renderedLines = (s: Studio) => s.page.locator('.ruler .rendered')
/** Renders the timeline and waits for its parts. */
export async function renderAll(s: Studio, parts: number) {
  await openSmooth(s)
  await s.button('Render the timeline', smooth(s)).click()
  await expect(smooth(s)).toContainText(`${parts} of ${parts} parts rendered`, { timeout: 45_000 })
  await s.page.keyboard.press('Escape')
  await expect(smooth(s)).toBeHidden()
  await expect(renderedLines(s)).toHaveCount(parts)
}
