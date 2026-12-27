import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Page, TestInfo } from '@playwright/test'
import { lastApp, oldApp, releasedApp } from '../paths'
import { cue, layers, openProject, pack, shot } from '../project'
import { test, expect, Studio } from '../studio'

type Json = Record<string, unknown>
const text = (id: string, kind: 'title' | 'caption', start: number, end: number, more: Json = {}) =>
  cue(id, kind, start, end, { text: id + ' 文字', ...more })

/** A project as the version before tracks could make it: things overlap within the overlays, the texts and the sound. */
function oldProject(video = 'clip.mp4') {
  const common = {
    ratio: '16:9', transition: 'dissolve', zoom: false, emphasis: 'all', beats: [], duration: 8,
    options: { every: 4, strongOnly: false, minDuration: 0.2, maxDuration: 8, seed: 0 },
  }
  const pip = { fit: 'fit', scale: 0.5 }
  const first = {
    ...common, trackLocked: true, background: '#205880',
    segments: [shot('s1', 'clip', 0, 3, { visual: { fit: 'fit', scale: 0.9 }, mix: { mute: true } }), shot('s2', 'quad', 3, 8)],
    overlays: [
      shot('o1', 'quad', 0.5, 4, { visual: { ...pip, x: -0.1, blendMode: 'multiply' } }),
      shot('o2', 'brown', 1, 5, { visual: { ...pip, x: 0.1, y: 0.1, blendMode: 'screen', rotation: 20 } }),
      shot('o3', 'clip', 2, 3, { visual: { ...pip, y: -0.1, blendMode: 'difference', opacity: 0.8 } }),
      shot('o4', 'clip', 4.5, 7, { visual: { ...pip, x: 0.2 }, visualKeyframes: [{ time: 0, x: -0.2 }, { time: 2, x: 0.2 }] }),
      shot('o5', 'quad', 0, 0.7, { visual: { ...pip, blendMode: 'soft-light' } }),
      shot('o6', 'brown', 3.5, 6, { visual: { ...pip, scale: 0.3, blendMode: 'overlay' } }),
    ],
    texts: [
      text('t1', 'title', 0, 4), text('t2', 'caption', 0.5, 3.5, { speaker: 'Mia' }), text('t3', 'title', 1, 5, { effect: 'glow', color: '#ffd34d' }),
      text('t4', 'caption', 2, 6), text('t5', 'title', 5, 8, { position: 'bottom' }), text('t6', 'caption', 5.5, 7),
    ],
  }
  const second = {
    ...common, transition: 'cut', duration: 5,
    segments: [shot('u1', 'brown', 0, 5)],
    overlays: [shot('v1', 'clip', 0, 3, { visual: { ...pip, blendMode: 'lighten' } }), shot('v2', 'quad', 0, 5, { visual: { ...pip, x: 0.15, blendMode: 'darken' } })],
    texts: [text('w1', 'caption', 0, 5), text('w2', 'title', 0, 5, { position: 'bottom' })],
  }
  const sound = [
    { id: 'a1', name: 'clip.mp4 audio', index: 0, start: 0.2, end: 3, offset: 0.1, loopDuration: 3, sourceDuration: 3, speed: 1.25, mix: { volume: 0.8, fadeIn: 0.5 } },
    { id: 'a2', name: 'tone.wav', index: 3, start: 1, end: 2.5, offset: 0, mix: { volume: 0.5, fadeOut: 0.3 } },
    { id: 'a3', name: 'clip.mp4 audio', index: 0, start: 2, end: 7, offset: 1, loopDuration: 3, sourceDuration: 3 },
  ]
  const names = [video, 'quad.png', 'brown.png', 'tone.wav']
  return pack({
    formatVersion: 2, scene: { ...first, name: 'Old edit' }, song: null, audio: sound,
    clips: ['clip', 'quad', 'brown'].map((id, index) => ({ id, index, name: names[index] })),
    activeSequence: { id: 'one', name: 'First cut', playhead: 0, index: 0 },
    sequences: [{ id: 'two', name: 'Second cut', playhead: 0, scene: second, song: null, audio: [{ ...sound[1], id: 'b1' }, { ...sound[2], id: 'b2', end: 5 }] }],
  }, names)
}
/** The same file without its version number, as version 1 was. */
function asVersion1(file: Buffer) {
  const length = file.readUInt32BE(8)
  const { formatVersion, ...manifest } = JSON.parse(file.subarray(12, 12 + length).toString())
  expect(formatVersion).toBe(2)
  const data = Buffer.from(JSON.stringify(manifest)), size = Buffer.alloc(4)
  size.writeUInt32BE(data.length)
  return Buffer.concat([file.subarray(0, 8), size, data, file.subarray(12 + length)])
}

async function openFile(s: Studio, info: TestInfo, name: string, data: Buffer) {
  await openProject(s, info, data, name)
  await expect(s.page.locator('.projectname')).toHaveText('Old edit')
}
async function timeline(s: Studio, name: string) {
  await s.page.locator('.sequence-trigger').click()
  await s.page.locator('.sequence-options').getByRole('button', { name }).click()
  await expect(s.page.locator('.sequence-trigger')).toHaveText(name)
}
const cuts = { 'First cut': [0.6, 2.1, 3.06, 4.7, 5.8], 'Second cut': [0.3, 1.2, 2.5, 3.4, 4.6] }
/** `again` holds more renders of the same sound. */
type Look = { pixels: Buffer[]; sound: Buffer; again?: Buffer[] }

/** The preview at five times and the mixed sound of both timelines. */
async function look(s: Studio, pictures = true) {
  const all: Record<string, Look> = {}
  for (const [name, times] of Object.entries(cuts)) {
    await timeline(s, name)
    const pixels: Buffer[] = []
    if (pictures) for (const time of times) {
      await s.page.keyboard.press('Home')
      for (let i = 0; i < Math.floor(time * 6); i++) await s.page.keyboard.press('Alt+ArrowRight')
      for (let i = 0; i < Math.round((time * 30) % 5); i++) await s.page.keyboard.press('ArrowRight')
      await s.picture()
      pixels.push(Buffer.from(await s.canvas.evaluate((canvas: HTMLCanvasElement) => {
        const copy = new OffscreenCanvas(canvas.width, canvas.height).getContext('2d', { willReadFrequently: true })!
        copy.drawImage(canvas, 0, 0)
        const { data } = copy.getImageData(0, 0, canvas.width, canvas.height)
        let text = ''
        for (let i = 0; i < data.length; i += 8192) text += String.fromCharCode(...data.subarray(i, i + 8192))
        return btoa(text)
      }), 'base64'))
    }
    await s.click('Export')
    const { path } = await s.download(() => s.click('Save audio as WAV'))
    await s.page.keyboard.press('Escape')
    all[name] = { pixels, sound: readFileSync(path) }
  }
  await timeline(s, 'First cut')
  return all
}
const worst = { mean: 0, far: 0, samples: 0 }
function same(actual: Record<string, Look>, expected: Record<string, Look>, what: string) {
  for (const [name, { pixels, sound, again = [] }] of Object.entries(expected)) {
    pixels.forEach((a, index) => {
      const b = actual[name].pixels[index]
      expect(b.length).toBe(a.length)
      const sums = [0, 0, 0]
      let far = 0
      for (let i = 0; i < a.length; i += 4) {
        const steps = [0, 1, 2].map((channel) => Math.abs(a[i + channel] - b[i + channel]))
        steps.forEach((step, channel) => { sums[channel] += step })
        if (Math.max(...steps) > 16) far++
      }
      const mean = Math.max(...sums) / (a.length / 4), share = far / (a.length / 4)
      worst.mean = Math.max(worst.mean, mean)
      worst.far = Math.max(worst.far, share)
      expect(mean <= 2 && share <= 0.01, `${what}, ${name}, picture ${index + 1}: mean ${mean}, far ${share}`).toBe(true)
    })
    expect(sound.length).toBeGreaterThan(400_000)
    const other = actual[name].sound
    expect(other.length).toBe(sound.length)
    const [steps, differing] = [sound, ...again].map((one) => {
      let steps = 0, differing = 0
      for (let i = 44; i < one.length; i += 2) {
        const step = Math.abs(one.readInt16LE(i) - other.readInt16LE(i))
        if (step) differing++
        steps = Math.max(steps, step)
      }
      return [steps, differing]
    }).sort((a, b) => a[0] - b[0] || a[1] - b[1])[0]
    // Chromium adds overlapping sounds in no fixed order, so two renders of one project may round a few samples differently.
    expect(steps <= 1 && differing < 20, `${what}, ${name}: ${differing} samples differ, by up to ${steps}`).toBe(true)
    worst.samples = Math.max(worst.samples, differing)
  }
}
/** Everything a stored draft holds, with a checksum of each file. */
const record = (page: Page, id: string) =>
  page.evaluate(async (wanted) => {
    const db = await new Promise<IDBDatabase>((ok) => {
      const request = indexedDB.open('mattcut-studio', 1)
      request.onsuccess = () => ok(request.result)
    })
    const value = await new Promise<unknown>((ok) => {
      const request = db.transaction('projects').objectStore('projects').get(wanted)
      request.onsuccess = () => ok(request.result)
    })
    db.close()
    const describe = async (part: unknown): Promise<unknown> => {
      if (part instanceof Blob) {
        const hash = await crypto.subtle.digest('SHA-256', await part.arrayBuffer())
        return [(part as File).name, part.type, part.size, (part as File).lastModified, ...new Uint8Array(hash)]
      }
      if (Array.isArray(part)) return Promise.all(part.map(describe))
      if (part && typeof part === 'object')
        return Object.fromEntries(await Promise.all(Object.entries(part).map(async ([key, inner]) => [key, await describe(inner)])))
      return part === undefined ? 'undefined' : part
    }
    return JSON.stringify(await describe(value))
  }, id)

/** Until the returned function is called, the page gets another build, on the same storage. */
async function serveOldApp(page: Page, app = oldApp) {
  const handler = (route: import('@playwright/test').Route) => {
    const name = new URL(route.request().url()).pathname.replace(/^\/mattcut\//, '')
    return route.fulfill({ path: join(app, name || 'index.html') })
  }
  await page.route(/\/mattcut\/(assets\/.*)?$/, handler)
  return () => page.unroute(/\/mattcut\/(assets\/.*)?$/, handler)
}

test('[UPG-01] an old draft with several timelines opens as a copy that looks and sounds the same, and stays as it was', async ({ studio: s, page, browser, baseURL }, info) => {
  test.setTimeout(240_000)
  const serveNewApp = await serveOldApp(page)
  await s.open()
  await openFile(s, info, 'made.mattcut', oldProject())
  const before = await look(s)
  same(await look(s), before, 'the old version with itself')
  // The old version played what the codec stores before the start as well. Now only the sound of videos is earlier by that much.
  const other = new Studio(await (await browser.newContext({ baseURL, viewport: { width: 1440, height: 900 }, serviceWorkers: 'block' })).newPage())
  await serveOldApp(other.page)
  await other.open()
  await openFile(other, info, 'exact.mattcut', oldProject('clip exact.mov'))
  const exact = [await look(other, false), await look(other, false), await look(other, false), await look(other, false)]
  await other.page.context().close()
  const now = Object.fromEntries(Object.entries(before).map(([name, { pixels }]) => [name, { pixels, sound: exact[0][name].sound, again: exact.slice(1).map((one) => one[name].sound) }]))
  const file = readFileSync((await s.download(() => page.keyboard.press('Control+s'))).path)
  await s.saved()
  await page.waitForTimeout(500)
  const old = await s.draft()
  expect([old.formatVersion, old.tracks, old.trackLocked]).toEqual([undefined, undefined, true])
  const stored = await record(page, old.id)

  await serveNewApp()
  await s.open()
  await expect(page.locator('.projectname')).toHaveText('Old edit')
  const copy = await s.draft()
  expect([copy.formatVersion, copy.upgradedFrom, copy.id === old.id, copy.magnet]).toEqual([3, old.id, false, true])
  expect(copy.follow).toEqual({ text: false, audio: false, overlay: false })
  expect(copy.tracks.find((t: Json) => t.id === 'main').locked).toBe(true)
  same(await look(s), now, 'draft')

  await page.getByLabel('Canvas aspect ratio').selectOption('1:1')
  await s.expectDraft((d) => d.ratio, '1:1')
  expect(await record(page, old.id), 'the old record after opening, editing and saving').toBe(stored)

  await page.reload()
  await s.idle()
  await expect(page.getByLabel('Canvas aspect ratio')).toHaveValue('1:1')
  await s.click('Projects')
  const list = page.locator('.recent:not(details)'), originals = page.locator('details.recent')
  await expect(list.getByRole('button', { name: /^Old edit/ })).toHaveCount(1)
  await expect(originals.locator('summary')).toHaveText('Originals from before the update')
  await expect(originals).not.toHaveAttribute('open')
  await originals.locator('summary').click()
  await originals.getByRole('button', { name: /^Old edit/ }).click()
  await s.idle()
  await expect(page.getByLabel('Canvas aspect ratio')).toHaveValue('16:9')
  await s.saved()
  const again = await s.draft()
  expect([again.upgradedFrom, [copy.id, old.id].includes(again.id)]).toEqual([old.id, false])
  same(await look(s), now, 'original opened again')
  expect(await record(page, old.id), 'the old record after opening it again').toBe(stored)

  for (const [name, data] of [['version 1', asVersion1(file)], ['version 2', file]] as const) {
    await openFile(s, info, name + '.mattcut', data)
    expect((await s.draft()).upgradedFrom).toBeUndefined()
    same(await look(s), now, name + ' file')
  }
  console.log(`upgrade parity: worst mean ${worst.mean}, worst share far off ${worst.far}, most samples one step off ${worst.samples}`)
})

/** A project in the list of the Projects dialog, in every version. */
const row = (s: Studio, name: string) => s.page.locator('.recent:not(details)').getByRole('button', { name: new RegExp('^' + name) })
/** What a project holds, without what differs in every record. */
const content = ({ id, updated, revision, clips, ...draft }: Json) =>
  ({ ...draft, clips: (clips as Json[]).map((clip) => ({ ...clip, url: 0 })) })

for (const packed of [false, true])
  test(`drafts come from the version without revisions, which does not list them afterwards but opens their files, ${packed ? 'packed' : 'as records'}`, async ({ studio: s, page }, info) => {
    test.slow()
    if (packed) await page.addInitScript(() => {
      const put = IDBObjectStore.prototype.put
      IDBObjectStore.prototype.put = function (value, ...key) {
        if (!('packed' in value) && value.clips?.some((c: { file?: File }) => c.file)) throw new DOMException('No files here', 'DataCloneError')
        return put.call(this, value, ...key)
      }
    })
    const read = async () => {
      const draft = await s.draft('Layers')
      return packed ? { id: draft.id, name: draft.name } : content(draft)
    }
    const save = async () => readFileSync((await s.download(() => page.keyboard.press('Control+s'))).path)
    // Closed and opened again, each version writes the record itself.
    const reopen = async () => {
      await s.open()
      await expect(page.locator('.projectname')).toHaveText('Layers')
      await s.saved()
    }
    let serveNewApp = await serveOldApp(page, lastApp)
    await s.open()
    await openProject(s, info, layers())
    await s.saved()
    const made = await read(), file = await save()
    expect((await s.draft('Layers')).revision).toBeUndefined()

    await serveNewApp()
    await reopen()
    expect([await read(), (await s.draft('Layers')).revision]).toEqual([made, 0])
    expect((await save()).equals(file), 'the same file').toBe(true)
    await page.getByLabel('Canvas aspect ratio').selectOption('1:1')
    await page.keyboard.press('Control+z')
    await page.keyboard.press('Control+y')
    await expect(page.getByLabel('Canvas aspect ratio')).toHaveValue('1:1')
    await expect.poll(async () => (await s.draft('Layers')).revision).toBe(3)
    await reopen()
    expect((await s.draft('Layers')).revision, 'opening is not a change').toBe(3)
    const changed = await read(), later = await save()
    expect(later.includes('"revision"')).toBe(false)

    const { id } = await s.draft('Layers'), stored = await record(page, id)
    serveNewApp = await serveOldApp(page, lastApp)
    await s.open()
    await s.click('Projects')
    await expect(row(s, 'Teton Sunrise')).toHaveCount(1)
    await expect(row(s, 'Layers')).toHaveCount(0)
    await page.keyboard.press('Escape')
    await serveNewApp()
    await s.open()
    expect(await record(page, id), 'the record after the older version was open').toBe(stored)
    await s.click('Projects')
    await row(s, 'Layers').click()
    await expect(page.locator('.projectname')).toHaveText('Layers')
    await expect(page.getByLabel('Canvas aspect ratio')).toHaveValue('1:1')
    await s.saved()
    expect(await read()).toEqual(changed)
    expect((await save()).equals(later), 'the same file').toBe(true)

    serveNewApp = await serveOldApp(page, lastApp)
    await s.open()
    await openProject(s, info, later)
    await expect(page.locator('.projectname')).toHaveText('Layers')
    await expect(page.getByLabel('Canvas aspect ratio')).toHaveValue('1:1')
    await s.saved()
    expect((await save()).equals(later), 'the same file').toBe(true)
    await serveNewApp()
  })

/** Changes stored drafts directly, as another version or browser would have written them. */
const rewrite = (page: Page, change: string) =>
  page.evaluate(async (code) => {
    const db = await new Promise<IDBDatabase>((ok) => {
      const request = indexedDB.open('mattcut-studio', 1)
      request.onsuccess = () => ok(request.result)
    })
    const store = db.transaction('projects', 'readwrite').objectStore('projects')
    const all = await new Promise<Json[]>((ok) => { store.getAll().onsuccess = (e) => ok((e.target as IDBRequest).result) })
    const next = new Function('all', code)(all.sort((a, b) => ((b.updated ?? b.changed) as number) - ((a.updated ?? a.changed) as number)))
    await new Promise((ok) => { store.put(next).onsuccess = ok })
    db.close()
  }, change)

test('[UPG-02] an old draft kept as one packed file is upgraded in the same way', async ({ studio: s, page }, info) => {
  test.slow()
  // This browser refuses files in its database, so drafts are packed.
  await page.addInitScript(() => {
    const put = IDBObjectStore.prototype.put
    IDBObjectStore.prototype.put = function (value, ...key) {
      if (!('packed' in value) && value.clips?.some((c: { file?: File }) => c.file)) throw new DOMException('No files here', 'DataCloneError')
      return put.call(this, value, ...key)
    }
  })
  const serveNewApp = await serveOldApp(page)
  await s.open()
  await openFile(s, info, 'made.mattcut', oldProject())
  const old = await s.draft()
  expect(Object.keys(old).sort()).toEqual(['id', 'name', 'packed', 'updated'])
  const stored = await record(page, old.id)
  await serveNewApp()
  await s.open()
  const copy = await s.draft()
  expect([copy.name, copy.formatVersion, copy.upgradedFrom, copy.id === old.id, 'packed' in copy]).toEqual(['Old edit', 3, old.id, false, true])
  await page.reload()
  await s.idle()
  await s.saved()
  expect((await s.draft()).id, 'the copy opens as itself').toBe(copy.id)
  expect(await record(page, old.id)).toBe(stored)
  await s.click('Projects')
  await expect(page.locator('details.recent').getByRole('button', { name: /^Old edit/, includeHidden: true })).toHaveCount(1)
})

test('[UPG-03] a draft of a newer version asks for an update', async ({ studio: s, page }) => {
  await s.start('quad.png')
  await rewrite(page, 'return { ...all[0], formatVersion: 4, changed: Date.now() + 1000 }')
  await page.reload()
  await expect(s.notice).toContainText('This project was saved by a newer version of MattCut. Update MattCut to open it.')
})

test('[UPG-04] without room for the copy the original stays and a notice says so', async ({ studio: s, page }) => {
  await s.start('quad.png')
  await rewrite(page, 'const { formatVersion, tracks, magnet, follow, changed, ...old } = all[0]; return { ...old, name: "Before", updated: Date.now() + 1000 }')
  await page.addInitScript(() => {
    const put = IDBObjectStore.prototype.put
    IDBObjectStore.prototype.put = function (value, ...key) {
      if (value.upgradedFrom) throw new DOMException('Full', 'QuotaExceededError')
      return put.call(this, value, ...key)
    }
  })
  await page.reload()
  await expect(s.notice).toContainText('There is not enough free space to keep the original of this project. Your changes are not saved. Free some space, or save the project as a file.')
  await expect(page.locator('.saved')).toHaveText('Not saved')
  expect((await s.draft('Before')).tracks).toBeUndefined()
})

test('[UPG-05] MattCut 1.2.0 lists only its own projects after the update, and everything is whole when the new version opens again', async ({ studio: s, page }, info) => {
  test.slow()
  const listed = async () => {
    await s.click('Projects')
    await expect(row(s, 'Old edit')).toHaveCount(1)
    const names = await page.locator('.recent:not(details) button span:first-of-type').allTextContents()
    await page.keyboard.press('Escape')
    return names.sort()
  }
  let serveNewApp = await serveOldApp(page, releasedApp)
  await s.open()
  await openFile(s, info, 'made.mattcut', oldProject())
  await s.saved()
  const own = await listed(), old = await s.draft('Old edit'), original = await record(page, old.id)

  await serveNewApp()
  await s.open()
  await expect(page.locator('.projectname')).toHaveText('Old edit')
  await page.getByLabel('Canvas aspect ratio').selectOption('1:1')
  await s.expectDraft((d) => d.ratio, '1:1')
  await s.saved()
  const upgraded = await s.draft('Old edit')
  expect(upgraded.upgradedFrom).toBe(old.id)
  await s.click('Projects')
  await s.click('New project')
  await expect(s.shots).toHaveCount(0)
  await s.import('quad.png')
  await s.click('Projects')
  await page.getByLabel('Project name').fill('New one')
  await s.expectDraft((d) => d.name, 'New one')
  await s.saved()
  const made = await s.draft('New one'), newer = [upgraded.id, made.id]
  const stored = await Promise.all(newer.map((id) => record(page, id)))
  expect(await record(page, old.id), 'the original after the update').toBe(original)

  serveNewApp = await serveOldApp(page, releasedApp)
  await s.open()
  expect(await listed()).toEqual(own)
  await expect(page.locator('.projectname')).toHaveText('Old edit')
  await expect(page.getByLabel('Canvas aspect ratio')).toHaveValue('16:9')
  expect(await Promise.all(newer.map((id) => record(page, id))), 'the newer records after 1.2.0 was open').toEqual(stored)

  await serveNewApp()
  await s.open()
  await expect(page.locator('.projectname')).toHaveText('New one')
  await expect(s.shots).toHaveCount(1)
  expect(content(await s.draft('New one'))).toEqual(content(made))
  await s.click('Projects')
  await row(s, 'Old edit').click()
  await expect(page.getByLabel('Canvas aspect ratio')).toHaveValue('1:1')
  await expect(s.shots).toHaveCount(2)
  await s.saved()
  const again = await s.draft()
  expect([again.id, content(again)]).toEqual([upgraded.id, content(upgraded)])
})

test('[UPG-06] a project that still has the old field is listed in its place, opens first when it is the newest, and has the new field then', async ({ studio: s, page }) => {
  await s.open()
  for (const name of ['First', 'Second', 'Third']) {
    await s.click('Projects')
    await s.click('New project')
    await expect(s.shots).toHaveCount(0)
    await s.click('Projects')
    await page.getByLabel('Project name').fill(name)
    await s.expectDraft((d) => d.name, name)
    await s.saved()
    await page.keyboard.press('Escape')
  }
  const { id } = await s.draft('Second')
  const fields = async () => Object.keys(JSON.parse(await record(page, id))).filter((key) => key === 'updated' || key === 'changed')
  expect(await fields()).toEqual(['changed'])
  const withOldField = async (time: string) => {
    await rewrite(page, `const { changed, ...one } = all.find(({ id }) => id === '${id}'); return { ...one, updated: ${time} }`)
    expect(await fields()).toEqual(['updated'])
    await page.reload()
    await s.idle()
    await s.saved()
  }
  await withOldField('changed')
  await expect(page.locator('.projectname')).toHaveText('Third')
  await s.click('Projects')
  await expect(page.locator('.recent:not(details) .draft')).toHaveText([/^Third/, /^Second/, /^First/, /^Teton Sunrise/])
  expect(await fields(), 'the list does not write').toEqual(['updated'])

  await withOldField('Date.now()')
  await expect(page.locator('.projectname')).toHaveText('Second')
  await expect.poll(fields).toEqual(['changed'])
})
