import { test as base, expect, type Locator, type Page } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { appendFileSync } from 'node:fs'
import { join } from 'node:path'
import { fixture, results } from './paths'

export { expect, fixture }
export type RGB = [number, number, number]
// Saved drafts are plain objects, and tests read many different parts of them.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type Draft = any

/** Runs in the page: reports each interactive element that ever becomes visible. */
function recordControls() {
  const seen = new Set<string>()
  const controls = 'button,a[href],input,select,textarea,summary,video[controls],[role=switch],[draggable=true],' +
    '.handle,.filmstrip,.ruler,.soundrow,.cursor>div,.frame>canvas'
  const scan = () => {
    for (const el of document.querySelectorAll<HTMLElement>(controls)) {
      const file = el instanceof HTMLInputElement && el.type === 'file'
      if (!file && !el.checkVisibility()) continue
      const label = (el as HTMLInputElement).labels?.[0]
      const own = label?.cloneNode(true) as HTMLElement | undefined
      own?.querySelectorAll('select,input,textarea,button,option').forEach((node) => node.remove())
      const name = (el.getAttribute('aria-label') || own?.textContent || el.title || el.textContent || '')
        .trim().replace(/\s+/g, ' ').slice(0, 70)
      const place = el.closest('dialog,[role=dialog],[popover],.top,.mobiletabs,.left,.viewer,.right,.timeline,footer,.notice,.browser-check')
      const region = el.closest('section[aria-label],fieldset,[role=group][aria-label],details')
      const where = place?.getAttribute('aria-label') || place?.className.toString().split(' ')[0] || place?.tagName || 'page'
      const section = region?.getAttribute('aria-label') || region?.className.toString().split(' ')[0] || ''
      const type = el.tagName.toLowerCase() + (el instanceof HTMLInputElement ? ':' + el.type : '')
      const kind = name ? '' : '.' + el.className.toString().split(' ')[0]
      const line = `${where} | ${section} | ${type}${kind} | ${name}`
      if (seen.has(line)) continue
      seen.add(line)
      ;(window as unknown as { __control: (line: string) => void }).__control(line)
    }
  }
  let timer = 0
  const later = () => { timer ||= window.setTimeout(() => { timer = 0; scan() }, 150) }
  document.addEventListener('DOMContentLoaded', () => {
    new MutationObserver(later).observe(document, { subtree: true, childList: true, attributes: true, attributeFilter: ['open', 'hidden', 'class'] })
    document.addEventListener('toggle', later, true)
    // A test can click a control before the delayed scan sees it.
    for (const event of ['pointerdown', 'focusin']) document.addEventListener(event, scan, true)
    later()
  })
}

export class Studio {
  /** Page errors, console errors and requests that leave the app. Checked after every test. */
  problems: string[] = []
  readonly expected: RegExp[] = []
  readonly url: string = ''
  constructor(readonly page: Page) {}

  async watch() {
    const { page } = this
    page.on('pageerror', (error) => this.problems.push('page error: ' + error.message))
    page.on('console', (message) => {
      if (message.type() === 'error') this.problems.push('console error: ' + message.text())
    })
    const log = join(results, 'controls', process.pid + '.txt')
    await page.exposeFunction('__control', (line: string) => appendFileSync(log, line + '\n'))
    await page.addInitScript(recordControls)
  }
  /** Allow an error that the tested failure is supposed to log. */
  allow(...patterns: RegExp[]) { this.expected.push(...patterns) }

  button(name: string | RegExp, scope: Page | Locator = this.page) {
    return scope.getByRole('button', { name, exact: typeof name === 'string' })
  }
  click(name: string | RegExp) { return this.button(name).click() }
  get shots() { return this.page.locator('.filmstrip') }
  get canvas() { return this.page.locator('.preview canvas') }
  get notice() { return this.page.locator('.notice') }
  lane(kind: 'overlays' | 'texts' | 'audio') { return this.page.locator(`.lane.${kind} button`) }
  /** A row of the timeline: its label with the track buttons, by the name shown there. */
  track(name: string) { return this.page.locator('.tracklabels').getByRole('group', { name, exact: true }) }
  /** An item on the timeline by its id. */
  item(id: string) { return this.page.locator(`[data-item="${id}"] > button`) }
  dialog(name: string) { return this.page.getByRole('dialog', { name }) }

  async idle() {
    // The page counts as loaded before the app is there.
    await expect(this.page.locator('#root > *').first()).toBeAttached({ timeout: 30_000 })
    await expect(this.page.locator('.wait')).toHaveCount(0, { timeout: 30_000 })
  }
  async saved() {
    await expect(this.page.locator('.saved')).toHaveText('Saved locally', { timeout: 15_000 })
  }
  /**
   * Makes two edits. The save of the first one takes 5 seconds, as with a source of some GB, and the second one waits for it.
   * Returns while that goes on. The transaction stays open meanwhile, so the browser itself drops the save when the page ends.
   */
  async editsBeingSaved() {
    await this.saved()
    await this.page.evaluate(() => {
      const put = IDBObjectStore.prototype.put
      IDBObjectStore.prototype.put = function (...values) {
        if (this.name === 'projects') {
          IDBObjectStore.prototype.put = put
          const until = performance.now() + 5000, hold = () => { if (performance.now() < until) this.get('none').onsuccess = hold }
          hold()
          document.documentElement.dataset.saveHeld = ''
        }
        return put.apply(this, values)
      }
    })
    await this.page.getByLabel('Flip horizontally').click()
    await expect(this.page.locator('html[data-save-held]')).toBeAttached()
    await this.page.getByLabel('Flip vertically').click()
    await expect(this.page.getByLabel('Flip vertically')).toHaveAttribute('aria-pressed', 'true')
    await expect(this.page.locator('.saved')).toHaveText('Saving…')
  }
  /** The project with one shot is open again, with both edits. */
  async expectBothEdits() {
    await this.idle()
    await expect(this.shots).toHaveCount(1)
    for (const name of ['Flip horizontally', 'Flip vertically'])
      await expect.soft(this.page.getByLabel(name), name).toHaveAttribute('aria-pressed', 'true')
    await this.expectDraft((draft) => draft.segments[0].visual, expect.objectContaining({ mirrorX: true, mirrorY: true }), 'both edits are stored')
  }
  /** Opens the bundled sample, as a first-time visitor sees it. */
  async open() {
    await this.page.goto(this.url)
    await expect(this.shots.first()).toBeVisible({ timeout: 30_000 })
    await this.idle()
    await this.saved()
  }
  /** Opens an empty project and imports fixtures through the Import control. */
  async start(...files: string[]) {
    await this.open()
    await this.click('Projects')
    await this.click('New project')
    await expect(this.shots).toHaveCount(0)
    if (files.length) await this.import(...files)
    await this.saved()
  }
  async import(...files: string[]) {
    await this.page.getByLabel('Import footage and music').setInputFiles(files.map(fixture))
    await this.idle()
  }

  /** The project as stored in IndexedDB, with its time as `updated`, whichever field it was stored with. Files become {file, size}. */
  draft(name?: string): Promise<Draft> {
    return this.page.evaluate(async (wanted) => {
      const db = await new Promise<IDBDatabase>((ok, bad) => {
        const request = indexedDB.open('mattcut-studio', 1)
        request.onsuccess = () => ok(request.result)
        request.onerror = () => bad(request.error)
      })
      const all = await new Promise<{ name: string; updated: number; changed?: number }[]>((ok, bad) => {
        const request = db.transaction('projects').objectStore('projects').getAll()
        request.onsuccess = () => ok(request.result)
        request.onerror = () => bad(request.error)
      })
      db.close()
      const latest = all.map(({ changed, ...p }) => ({ ...p, updated: p.updated ?? changed! })).filter((p) => !wanted || p.name === wanted).sort((a, b) => b.updated - a.updated)[0]
      return JSON.parse(JSON.stringify(latest ?? null, (key, value) =>
        value instanceof File ? { file: value.name, size: value.size }
          : key === 'peaks' || key === 'thumb' ? undefined : value))
    }, name)
  }
  /** Waits until a value read from the saved draft equals the expected one. */
  async expectDraft(read: (draft: Draft) => unknown, value: unknown, message?: string) {
    await expect.poll(async () => read(await this.draft()) ?? null, { message }).toEqual(value)
  }
  /**
   * Runs an edit and checks the saved result, then that Undo restores the
   * previous value and Redo brings the edit back.
   */
  async edits(read: (draft: Draft) => unknown, act: () => Promise<unknown>, value: unknown) {
    await this.saved()
    const before = read(await this.draft()) ?? null
    await act()
    await this.expectDraft(read, value, 'edit is saved')
    await this.page.getByTitle('Undo (Ctrl+Z)').click()
    await this.expectDraft(read, before, 'undo restores the previous value')
    await this.page.getByTitle('Redo (Ctrl+Y or Ctrl+Shift+Z)').click()
    await this.expectDraft(read, value, 'redo repeats the edit')
  }

  /** Playhead in seconds, from the timecode under the preview. */
  async time() {
    const text = await this.page.locator('.times').innerText()
    const [m, s, f] = text.split('/')[0].trim().split(':').map(Number)
    const fps = Number((await this.page.locator('.stub').innerText()).split(' ')[0])
    return m * 60 + s + f / fps
  }
  async expectTime(seconds: number, tolerance = 0.05) {
    await expect.poll(async () => Math.abs((await this.time()) - seconds) <= tolerance,
      { message: `playhead at ${seconds}s` }).toBe(true)
  }
  /** Moves the playhead by clicking the ruler. */
  async seek(seconds: number) {
    const total = await this.duration()
    const ruler = this.page.locator('.ruler')
    const box = (await ruler.boundingBox())!
    await ruler.click({ position: { x: Math.min(box.width - 1, (seconds / total) * box.width), y: box.height - 3 } })
    await this.expectTime(seconds, 0.06)
  }
  /** Moves the playhead to an exact frame at 30 frames per second, five frames per key press. */
  async toFrame(frame: number) {
    await this.page.keyboard.press('Home')
    for (let at = 5; at <= frame; at += 5) {
      await this.page.keyboard.press('Alt+ArrowRight')
      await this.expectTime(at / 30, 0.001)
    }
  }
  async duration() {
    const text = await this.page.locator('.times').innerText()
    const [m, s, f] = text.split('/')[1].trim().split(':').map(Number)
    const fps = Number((await this.page.locator('.stub').innerText()).split(' ')[0])
    return m * 60 + s + f / fps
  }
  /** Preview colour at a position given as fractions of the canvas. */
  pixel(x: number, y: number): Promise<RGB> {
    return this.canvas.evaluate((canvas: HTMLCanvasElement, [px, py]) => {
      const copy = new OffscreenCanvas(1, 1).getContext('2d', { willReadFrequently: true })!
      copy.drawImage(canvas, -Math.round(canvas.width * px), -Math.round(canvas.height * py))
      return Array.from(copy.getImageData(0, 0, 1, 1).data.slice(0, 3)) as RGB
    }, [x, y])
  }
  async expectPixel(x: number, y: number, color: RGB, tolerance = 12) {
    await expect.poll(async () => {
      const actual = await this.pixel(x, y)
      return actual.every((v, i) => Math.abs(v - color[i]) <= tolerance) ? 'match' : actual.join()
    }, { message: `preview pixel ${x},${y} is ${color}` }).toBe('match')
  }
  /** A fingerprint of the whole preview, for "the picture changed" checks. Waits for pending redraws. */
  picture() {
    return this.canvas.evaluate(async (canvas: HTMLCanvasElement) => {
      // Read a copy: reading the preview itself makes Chrome move it off the GPU, which changes its antialiasing.
      const copy = new OffscreenCanvas(canvas.width, canvas.height).getContext('2d', { willReadFrequently: true })!
      const read = () => {
        copy.drawImage(canvas, 0, 0)
        const { data } = copy.getImageData(0, 0, canvas.width, canvas.height)
        let hash = 0
        for (let i = 0; i < data.length; i += 4) hash = (hash * 31 + data[i] * 7 + data[i + 1] * 3 + data[i + 2]) | 0
        return hash
      }
      let last = read()
      for (let i = 0; i < 10; i++) {
        await new Promise((done) => setTimeout(done, 120))
        const now = read()
        if (now === last) break
        last = now
      }
      return last
    })
  }
  async download(act: () => Promise<unknown>) {
    const [file] = await Promise.all([this.page.waitForEvent('download', { timeout: 60_000 }), act()])
    return { name: file.suggestedFilename(), path: await file.path() }
  }
  async exportVideo() {
    await this.button('Export').click()
    await this.click('Export video')
    const link = this.dialog('Export video').getByRole('link', { name: /^Download / })
    await expect(link).toBeVisible({ timeout: 90_000 })
    return this.download(() => link.click())
  }
  async tool(name: 'Clip' | 'Audio' | 'Text' | 'Beat Cut') {
    await this.button(name, this.page.locator('.edit-tabs')).click()
  }
  async section(name: 'Keyframes' | 'Crop' | 'Color') {
    await this.page.locator('.visual-section > summary').filter({ hasText: name }).click()
  }
  async drag(from: Locator, dx: number, dy = 0, at?: { x: number; y: number }) {
    const box = (await from.boundingBox())!
    const x = box.x + (at?.x ?? box.width / 2), y = box.y + (at?.y ?? box.height / 2)
    await this.page.mouse.move(x, y)
    await this.page.mouse.down()
    await this.page.mouse.move(x + dx, y + dy, { steps: 8 })
    await this.page.mouse.up()
  }
}

export type Probe = { duration: number; width: number; height: number; fps: number; video?: string; audio?: string }
export function probe(path: string): Probe {
  const { streams, format } = JSON.parse(execFileSync('ffprobe',
    ['-v', 'error', '-show_streams', '-show_format', '-of', 'json', path]).toString())
  const video = streams.find((s: { codec_type: string }) => s.codec_type === 'video')
  const audio = streams.find((s: { codec_type: string }) => s.codec_type === 'audio')
  const [n, d] = (video?.avg_frame_rate ?? '0/1').split('/').map(Number)
  return { duration: Number(format.duration), width: video?.width, height: video?.height, fps: n / d, video: video?.codec_name, audio: audio?.codec_name }
}
/** One decoded pixel of a video file, at a time and a position given as fractions. */
export function framePixel(path: string, time: number, x: number, y: number): RGB {
  const { width, height } = probe(path)
  const raw = execFileSync('ffmpeg', ['-v', 'error', '-ss', String(time), '-i', path, '-frames:v', '1',
    '-vf', `format=rgb24,crop=2:2:${Math.round(width * x)}:${Math.round(height * y)}`, '-f', 'rawvideo', 'pipe:1'])
  return [raw[0], raw[1], raw[2]]
}
/** Every pixel of a video frame as red, green and blue bytes. A picture file takes no time, because ffmpeg can find nothing in one after seeking. */
export function frameBytes(path: string, time?: number) {
  return execFileSync('ffmpeg', ['-v', 'error', ...(time === undefined ? [] : ['-ss', String(time)]), '-i', path, '-frames:v', '1',
    '-vf', 'format=rgb24', '-f', 'rawvideo', 'pipe:1'], { maxBuffer: 64 * 1024 * 1024 })
}
/** The export files in the browser's private storage. */
export const privateExports = (page: Page) =>
  page.evaluate(async () => {
    const files: { name: string; size: number }[] = []
    try {
      const folder = await (await navigator.storage.getDirectory()).getDirectoryHandle('exports')
      for await (const [name, handle] of (folder as unknown as { entries(): AsyncIterable<[string, FileSystemFileHandle]> }).entries())
        files.push({ name, size: (await handle.getFile()).size })
    } catch (error) {
      // A file can be deleted while it is being read, and the folder is made by the first export.
      if ((error as Error).name !== 'NotFoundError') throw error
    }
    return files
  })
/** Runs extra code at the start of the export worker, to remove or break something there. */
export const patchWorker = (page: Page, code: string) =>
  page.route('**/export-worker-*.js', async (route) => {
    const response = await route.fetch()
    await route.fulfill({ response, body: code + ';' + (await response.text()) })
  })
export const test = base.extend<{ studio: Studio }>({
  studio: async ({ page, baseURL }, use) => {
    const studio = new Studio(page)
    await studio.watch()
    const origin = new URL(baseURL!).origin
    await page.context().route((url) => /^https?:$/.test(url.protocol) && url.origin !== origin, (route) => {
      studio.problems.push('request left the app: ' + route.request().url())
      return route.abort()
    })
    await use(studio)
    // A worker can still be loading when the test ends.
    if (!page.isClosed()) await page.unrouteAll({ behavior: 'ignoreErrors' })
    const unexpected = studio.problems.filter((line) => !studio.expected.some((pattern) => pattern.test(line)))
    expect(unexpected, 'no page errors, console errors or external requests').toEqual([])
  },
})
