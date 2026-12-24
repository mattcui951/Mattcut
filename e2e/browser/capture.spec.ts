import { readFileSync } from 'node:fs'
import type { Page } from '@playwright/test'
import { test, expect, fixture, probe, type Studio } from '../studio'

/** Simulated screen, cameras and microphones. The real pickers belong to the browser and the operating system. */
function devices() {
  const state = { screen: [] as unknown[], local: [] as unknown[], tracks: [] as MediaStreamTrack[], authorized: false, deny: false, wait: false }
  Object.assign(window, { devices: state })
  const source = (color: string, tone: number, video = true) => {
    const canvas = Object.assign(document.createElement('canvas'), { width: 480, height: 270 })
    const stream = video ? canvas.captureStream(30) : new MediaStream()
    if (video) {
      const paint = canvas.getContext('2d')!
      let frame = 0
      setInterval(() => {
        paint.fillStyle = color
        paint.fillRect(0, 0, 480, 270)
        paint.fillStyle = '#fff'
        paint.fillRect((frame++ % 20) * 12, 78, 15, 25)
      }, 34)
    }
    if (tone) {
      const audio = new AudioContext()
      const out = audio.createMediaStreamDestination()
      const oscillator = new OscillatorNode(audio, { frequency: tone })
      oscillator.connect(out)
      oscillator.start()
      stream.addTrack(out.stream.getAudioTracks()[0])
    }
    state.tracks.push(...stream.getTracks())
    return stream
  }
  Object.defineProperties(navigator.mediaDevices, {
    getDisplayMedia: { value: async (c: DisplayMediaStreamOptions) => {
      state.screen.push(c)
      if (state.wait) await new Promise(() => {})
      return source('#00a000', c.audio ? 440 : 0)
    } },
    getUserMedia: { value: async (c: { video?: { deviceId?: { exact: string } }; audio?: unknown }) => {
      state.local.push(JSON.parse(JSON.stringify(c)))
      if (state.deny) throw new DOMException('denied', 'NotAllowedError')
      state.authorized = true
      return source(c.video?.deviceId?.exact === 'cam-b' ? '#a00000' : '#0000c0', c.audio ? 660 : 0, !!c.video)
    } },
    enumerateDevices: { value: async () => state.authorized ? [
      { kind: 'videoinput', label: 'Camera A', deviceId: 'cam-a' }, { kind: 'videoinput', label: 'Camera B', deviceId: 'cam-b' },
      { kind: 'audioinput', label: 'Mic A', deviceId: 'mic-a' }, { kind: 'audioinput', label: 'Mic B', deviceId: 'mic-b' },
    ] : [] },
  })
  Object.assign(window, { showSaveFilePicker: async ({ suggestedName }: { suggestedName: string }) => {
    Object.assign(state, { savedAs: suggestedName })
    return (await navigator.storage.getDirectory()).getFileHandle(suggestedName, { create: true })
  } })
}
type Devices = { screen: Record<string, unknown>[]; local: { video?: { deviceId?: { exact: string } }; audio?: { deviceId?: { exact: string } } }[]; savedAs?: string }
const state = (page: Page) => page.evaluate(() => {
  const { screen, local, savedAs } = (window as unknown as { devices: Devices }).devices
  return JSON.parse(JSON.stringify({ screen, local, savedAs })) as Devices
})
const set = (page: Page, patch: object) => page.evaluate((data) => { Object.assign((window as unknown as { devices: object }).devices, data) }, patch)
const live = (page: Page) => page.evaluate(() =>
  (window as unknown as { devices: { tracks: MediaStreamTrack[] } }).devices.tracks.filter((t) => t.readyState === 'live').length)

test.describe('Record media (simulated devices)', () => {
  const recorder = (page: Page) => page.getByRole('dialog', { name: /Record media|Review recording/ })
  const open = async (s: Studio) => {
    await s.page.addInitScript(devices)
    await s.start()
    await s.click('Record media')
    await expect(recorder(s.page)).toBeVisible()
    return recorder(s.page)
  }
  const record = async (s: Studio) => {
    const dialog = recorder(s.page)
    await s.button('Start recording', dialog).click()
    await expect(dialog.getByLabel('Recording starts in')).toHaveText('3')
    await s.page.waitForTimeout(4300)
    await s.button('Stop recording', dialog).click()
    await expect(dialog.getByLabel('Recorded take')).toBeVisible()
    await expect.poll(() => live(s.page), { message: 'all devices are released' }).toBe(0)
  }

  test('[CAP-01][CAP-02][CAP-11][CAP-12][CAP-16][CAP-17][CAP-18] a screen recording can be reviewed, downloaded and added', async ({ studio: s, page }) => {
    const dialog = await open(s)
    await expect(dialog.getByRole('radio', { name: 'Screen', exact: true })).toBeChecked()
    await record(s)
    const take = dialog.getByLabel('Recorded take')
    await expect(take).toHaveAttribute('controls', '')
    await take.evaluate((v: HTMLVideoElement) => v.play())
    await expect.poll(() => take.evaluate((v: HTMLVideoElement) => v.currentTime)).toBeGreaterThan(0.2)
    const file = await s.download(() => dialog.getByRole('link', { name: 'Download' }).click())
    const result = probe(file.path)
    expect([result.width, result.height, result.audio]).toEqual([480, 270, undefined])
    await s.button('Add to media library', dialog).click()
    await expect(dialog).toBeHidden()
    await s.expectDraft((d) => d.clips.length, 1)
    expect((await s.draft()).clips[0]).toMatchObject({ kind: 'video', width: 480, height: 270, name: file.name })
  })
  test('[CAP-03][CAP-05][CAP-07][CAP-08][CAP-09] camera mode uses the chosen camera and microphone', async ({ studio: s, page }) => {
    const dialog = await open(s)
    await dialog.getByText('Camera', { exact: true }).click()
    await dialog.getByLabel('Microphone', { exact: true }).check()
    const camera = dialog.getByRole('combobox', { name: 'Camera input' }), mic = dialog.getByRole('combobox', { name: 'Microphone input' })
    await expect(camera.getByRole('option')).toHaveCount(1)
    await s.button('Find devices', dialog).click()
    await expect(camera.getByRole('option')).toHaveText(['Default camera', 'Camera A', 'Camera B'])
    await camera.selectOption('cam-b')
    await mic.selectOption('mic-b')
    await record(s)
    const { local, screen } = await state(page)
    expect(screen).toHaveLength(0)
    expect([local.at(-1)!.video?.deviceId?.exact, local.at(-1)!.audio?.deviceId?.exact]).toEqual(['cam-b', 'mic-b'])
    const file = await s.download(() => dialog.getByRole('link', { name: 'Download' }).click())
    expect(probe(file.path).audio).toBeTruthy()
    await s.button('Try again', dialog).click()
    await dialog.getByLabel('Microphone', { exact: true }).uncheck()
    await expect(mic).toHaveCount(0)
  })
  test('[CAP-04][CAP-06] screen with camera and shared audio asks for both', async ({ studio: s, page }) => {
    const dialog = await open(s)
    await dialog.getByText('Screen + camera', { exact: true }).click()
    await dialog.getByLabel('Shared audio').check()
    await record(s)
    const { screen, local } = await state(page)
    expect([screen.length, !!screen[0].audio, local.length, !!local[0].video]).toEqual([1, true, 1, true])
    const file = await s.download(() => dialog.getByRole('link', { name: 'Download' }).click())
    expect(probe(file.path).audio).toBeTruthy()
    await s.button('Try again', dialog).click()
    await dialog.getByLabel('Shared audio').uncheck()
    await dialog.getByText('Screen', { exact: true }).click()
    await record(s)
    expect(!!(await state(page)).screen[1].audio).toBe(false)
  })
  test('[CAP-10] Cancel leaves setup, the permission wait and the countdown without a recording', async ({ studio: s, page }) => {
    const dialog = await open(s)
    await s.button('Cancel', dialog).click()
    await expect(dialog).toBeHidden()
    await s.click('Record media')
    await s.button('Start recording', dialog).click()
    await expect(dialog.getByLabel('Recording starts in')).toBeVisible()
    await s.button('Cancel', dialog).click()
    await expect(dialog).toBeHidden()
    await expect.poll(() => live(page)).toBe(0)
    await set(page, { wait: true })
    await s.click('Record media')
    await s.button('Start recording', dialog).click()
    await expect(dialog.getByRole('status')).toHaveText('Waiting for browser permission…')
    await s.button('Cancel', dialog).click()
    await expect(dialog).toBeHidden()
    expect((await s.draft()).clips).toHaveLength(0)
  })
  test('[CAP-13][CAP-14][CAP-15] a take can be saved, retried or closed', async ({ studio: s, page }) => {
    const dialog = await open(s)
    await record(s)
    await s.button('Save as…', dialog).click()
    await expect(dialog.getByRole('status')).toHaveText(/^Saved /)
    const size = await page.evaluate(async () => {
      const root = await navigator.storage.getDirectory()
      const name = (window as unknown as { devices: Devices }).devices.savedAs!
      return (await (await root.getFileHandle(name)).getFile()).size
    })
    expect(size).toBeGreaterThan(1000)
    await s.button('Try again', dialog).click()
    await expect(s.button('Start recording', dialog)).toBeVisible()
    await record(s)
    await s.button('Close', dialog).click()
    await expect(dialog).toBeHidden()
    expect((await s.draft()).clips).toHaveLength(0)
  })
  test('[CAP-19] Escape closes setup but only stops a running recording', async ({ studio: s, page }) => {
    const dialog = await open(s)
    await page.keyboard.press('Escape')
    await expect(dialog).toBeHidden()
    await s.click('Record media')
    await s.button('Start recording', dialog).click()
    await expect(s.button('Stop recording', dialog)).toBeVisible()
    await page.waitForTimeout(800)
    await page.keyboard.press('Escape')
    await expect(dialog.getByLabel('Recorded take')).toBeVisible()
  })
  test('[CAP-09][CAP-11] refused access is explained and recording can be tried again', async ({ studio: s, page }) => {
    const dialog = await open(s)
    await set(page, { deny: true })
    await dialog.getByText('Camera', { exact: true }).click()
    await s.button('Find devices', dialog).click()
    await expect(dialog.getByRole('alert')).toContainText(/camera/i)
    await s.button('Start recording', dialog).click()
    await expect(dialog.getByRole('alert')).toContainText(/camera/i)
    await expect(s.button('Start recording', dialog)).toBeEnabled()
  })
})

test.describe('Linked media (file pickers replaced by private browser folders)', () => {
  const bytes = readFileSync(fixture('quad.png')).toString('base64')
  /** Writes quad.png into folders of the browser's private file system. '' is its root. */
  const put = (page: Page, ...folders: string[]) => page.evaluate(async ([data, dirs]) => {
    const root = await navigator.storage.getDirectory()
    for (const path of dirs as string[]) {
      let folder = root
      for (const part of path.split('/').filter(Boolean)) folder = await folder.getDirectoryHandle(part, { create: true })
      const writer = await (await folder.getFileHandle('scene.png', { create: true })).createWritable()
      await writer.write(Uint8Array.from(atob(data as string), (c) => c.charCodeAt(0)))
      await writer.close()
    }
  }, [bytes, folders] as const)
  const link = async (s: Studio) => {
    await s.page.addInitScript(() => Object.assign(window, {
      showOpenFilePicker: async () => [await (await navigator.storage.getDirectory()).getFileHandle('scene.png')],
      showDirectoryPicker: async () => (await navigator.storage.getDirectory()).getDirectoryHandle('new', { create: true }),
    }))
    await s.start()
    await put(s.page, '')
    await s.page.locator('.linked-media summary').click()
    await s.click('Link files')
    await expect(s.shots).toHaveCount(1)
    await s.saved()
  }
  const lose = async (s: Studio) => {
    await s.page.evaluate(async () => (await navigator.storage.getDirectory()).removeEntry('scene.png'))
    await s.page.reload()
    await expect(s.page.locator('.linked-missing')).toHaveText('1 missing')
  }
  test('[LINK-01][LINK-02] Link files opens a file without copying it into the draft', async ({ studio: s, page }) => {
    await link(s)
    await expect(page.locator('.linked-status')).toHaveText('Linked 1 file.')
    const [clip] = (await s.draft()).clips
    expect([clip.name, clip.width, clip.file, clip.linkedIdentity.name]).toEqual(['scene.png', 640, undefined, 'scene.png'])
    await s.expectPixel(0.25, 0.25, [255, 0, 0])
    await page.locator('.linked-media summary').click()
    await expect(s.button('Link files')).toBeHidden()
    await page.reload()
    await s.expectPixel(0.25, 0.25, [255, 0, 0])
  })
  test('[LINK-03][LINK-06][LINK-07][LINK-08] a moved file is found again in a folder', async ({ studio: s, page }) => {
    await link(s)
    await lose(s)
    await s.click('Relink folder')
    await expect(page.locator('.linked-status')).toHaveText('No originals matched in that folder.')
    await put(page, 'new/a', 'new/b')
    await s.click('Relink folder')
    const match = page.getByLabel('Folder match for scene.png'), relink = s.button('Relink selected files')
    await expect(match).toHaveValue('')
    await expect(relink).toBeDisabled()
    await s.button('Cancel', page.locator('.linked-review')).click()
    await expect(match).toHaveCount(0)
    await s.click('Relink folder')
    await match.selectOption('new/b/scene.png')
    await relink.click()
    await expect(s.notice).toContainText('Restored 1 linked file.')
    await expect(page.locator('.linked-missing')).toHaveCount(0)
    await s.expectPixel(0.25, 0.25, [255, 0, 0])
  })
  test('[LINK-04] Stop search ends a long folder search', async ({ studio: s, page }) => {
    await link(s)
    await lose(s)
    await page.evaluate(() => Object.assign(window, { showDirectoryPicker: async () => ({ name: 'slow', values: async function* () {
      for (;;) { await new Promise((next) => setTimeout(next, 50)); yield { kind: 'file', name: 'other.txt' } }
    } }) }))
    await s.click('Relink folder')
    await s.click('Stop search')
    await expect(s.button('Relink folder')).toBeEnabled()
    await expect(s.button('Stop search')).toHaveCount(0)
  })
  test('[LINK-05] Restore access reopens a file that is back in its place', async ({ studio: s, page }) => {
    await link(s)
    await lose(s)
    await s.click('Restore access to scene.png')
    await expect(page.locator('.linked-status')).toContainText('scene.png is missing or has changed')
    await put(page, '')
    await s.click('Restore access to scene.png')
    await expect(page.locator('.linked-missing')).toHaveCount(0)
    await s.expectPixel(0.25, 0.25, [255, 0, 0])
  })
})

test.describe('Browser check page', () => {
  test.use({ permissions: ['clipboard-read', 'clipboard-write'] })
  const run = async (page: Page) => {
    await page.goto('?check=1')
    await page.getByRole('button', { name: 'Run check' }).click()
    await expect(page.getByRole('button', { name: 'Run again' })).toBeVisible({ timeout: 60_000 })
  }
  test('[CHK-01][CHK-02][CHK-04][CHK-05] the check passes, its results copy and the editor opens', async ({ studio: s, page }) => {
    await run(page)
    await expect(page.locator('li.passed')).toHaveCount(6)
    const video = page.locator('.browser-check video')
    await expect(video).toHaveAttribute('controls', '')
    expect(await video.evaluate(async (v: HTMLVideoElement) => { await v.play(); return v.videoWidth })).toBe(1280)
    await page.getByRole('button', { name: 'Copy results' }).click()
    await expect(page.getByRole('button', { name: 'Copied' })).toBeVisible()
    expect((await page.evaluate(() => navigator.clipboard.readText())).split('\n')).toHaveLength(7)
    await page.getByRole('button', { name: 'Run again' }).click()
    await expect(page.locator('li.passed')).toHaveCount(6, { timeout: 60_000 })
    await page.getByRole('link', { name: 'Open editor' }).click()
    await expect(s.shots.first()).toBeVisible()
  })
  test('[CHK-01][CHK-03] a failed check names the step and offers its results as text', async ({ studio: s, page }) => {
    s.allow(/404/)
    await page.route('**/demo/1.mp4', (route) => route.fulfill({ status: 404 }))
    await page.addInitScript(() => { Clipboard.prototype.writeText = () => Promise.reject(Error('blocked')) })
    await run(page)
    await expect(page.locator('li.failed')).toContainText('Sample unavailable. Connect to the internet and retry.')
    await page.getByRole('button', { name: 'Copy results' }).click()
    const report = page.getByLabel('Check results')
    await expect(report).toHaveValue(/Open sample video and photo - Sample unavailable/)
    await report.focus()
    expect(await report.evaluate((t: HTMLTextAreaElement) => t.selectionEnd - t.selectionStart)).toBeGreaterThan(100)
  })
})
