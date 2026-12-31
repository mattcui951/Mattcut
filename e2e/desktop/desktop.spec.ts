import { spawn } from 'node:child_process'
import { copyFileSync, existsSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { expect, fixture, framePixel, privateExports, probe, type Draft, type Studio } from '../studio'
import { journeys } from '../journeys'
import { layers, openProject, project, shot } from '../project'
import { copyButton, expectVideos, makeCopy, playing, stored, until, watchVideos } from '../cache'
import { root } from '../paths'
import { electronPath, test, type DesktopStudio } from './app'
import { clipboardFormats, onlyText } from './clipboard'

for (const [name, journey] of Object.entries(journeys))
  test(`[journey] desktop: ${name}`, async ({ app, launch }) => {
    await journey(app, async () => {
      await app.app.close()
      return launch(app.profile)
    })
  })

const release = (version: string) => ({ tag_name: 'v' + version, draft: false, prerelease: false })
const boxes = async (s: DesktopStudio) => (await s.native()).messageBoxes.map((b) => b.message)
test.describe('Updates (GitHub mocked)', () => {
  test('[DSK-01] Check for Updates reports the latest version and an unreachable server', async ({ app: s }) => {
    await s.menu('Help', 'Check for Updates…')
    await expect.poll(() => boxes(s)).toEqual(['You have the latest version of MattCut.'])
    await s.reply({ status: 0 })
    await s.menu('Help', 'Check for Updates…')
    await expect.poll(() => boxes(s)).toEqual(['You have the latest version of MattCut.', 'Could not check for updates. Try again later.'])
    const { fetches, opened } = await s.native()
    expect(new Set(fetches.map((f) => f.url))).toEqual(new Set(['https://api.github.com/repos/mattcui951/Mattcut/releases/latest']))
    expect(fetches.every((f) => f.method === 'GET')).toBe(true)
    expect(opened).toEqual([])
  })
  test('[DSK-02][DSK-03] a newer release can be opened or postponed', async ({ app: s }) => {
    await s.reply({ status: 200, release: release('99.0.0'), box: 1 })
    await s.menu('Help', 'Check for Updates…')
    await expect.poll(() => boxes(s)).toEqual(['MattCut 99.0.0 is available.'])
    const [box] = (await s.native()).messageBoxes
    expect([box.buttons, box.defaultId, box.cancelId]).toEqual([['Open release', 'Later'], 1, 1])
    expect((await s.native()).opened).toEqual([])
    await s.reply({ box: 0 })
    await s.menu('Help', 'Check for Updates…')
    await expect.poll(async () => (await s.native()).opened).toEqual(['https://github.com/mattcui951/Mattcut/releases/tag/v99.0.0'])
  })
})

const typed = async (s: Studio) => {
  await s.start('quad.png')
  await s.tool('Text')
  await s.click('Title')
  const field = s.page.getByLabel('Title text', { exact: true })
  await field.click()
  await field.press('End')
  await s.page.keyboard.type(' plus')
  await expect(field).toHaveValue('Your title plus')
  return field
}
// Uses the real clipboard of the whole PC: only while the owner is away, and only when what is in it can be put back.
test('[DSK-04][DSK-05][DSK-06][DSK-07][DSK-08][DSK-09][DSK-10] the Edit menu works in a text field', { lock: '-exclusive-' }, async ({ app: s }) => {
  test.skip(process.env.E2E_OWNER_AWAY !== '1', 'Uses the real clipboard: runs only on the real screen while the owner is away (E2E_OWNER_AWAY=1)')
  const field = await typed(s)
  await s.menu('Edit', 'Select All')
  await expect.poll(() => field.evaluate((t: HTMLTextAreaElement) => t.selectionEnd - t.selectionStart)).toBe(15)
  await s.menu('Edit', 'Delete')
  await expect(field).toHaveValue('')
  await s.page.keyboard.type('abc')
  await s.menu('Edit', 'Select All')
  // The system clipboard belongs to the user: keep its text and put it back.
  const formats = clipboardFormats()
  test.skip(!onlyText(formats), 'The clipboard holds more than text, which cannot be put back in full')
  // The text stays in the main process, so that no trace holds it. Nothing means the clipboard was empty.
  await s.app.evaluate(async ({ clipboard }, empty) => {
    Object.assign(globalThis, { __kept: empty ? undefined : await clipboard.readText() })
  }, !formats!.length)
  try {
    await s.menu('Edit', 'Copy')
    await expect.poll(() => s.app.evaluate(async ({ clipboard }) => (await clipboard.readText()) === 'abc')).toBe(true)
    await s.menu('Edit', 'Cut')
    await expect(field).toHaveValue('')
    await s.menu('Edit', 'Paste')
    await expect(field).toHaveValue('abc')
    await s.menu('Edit', 'Paste')
    await expect(field).toHaveValue('abcabc')
  } finally {
    await s.app.evaluate(async ({ clipboard }) => {
      const held = globalThis as { __kept?: string }
      if (held.__kept === undefined) clipboard.clear()
      else await clipboard.writeText(held.__kept)
      delete held.__kept
    })
  }
})
test('[DSK-04][DSK-05] Edit Undo and Redo change text that was typed', async ({ app: s }) => {
  const field = await typed(s)
  // Two separate edits, so that a double action would take back both.
  await field.press('Home')
  await s.page.keyboard.type('A')
  await s.menu('Edit', 'Undo')
  await expect(field).toHaveValue('Your title plus')
  await s.page.waitForTimeout(300)
  await expect(field).toHaveValue('Your title plus')
  await s.menu('Edit', 'Redo')
  await expect(field).toHaveValue('AYour title plus')
})
const shots = (d: Draft) => d.segments.length
test('[DSK-04][DSK-05][DSK-06][DSK-07][DSK-08][DSK-09][DSK-10] the Edit menu acts exactly once on the timeline', async ({ app: s }) => {
  await s.start('quad.png')
  await s.shots.first().click()
  await s.menu('Edit', 'Copy')
  await expect(s.notice).toContainText('Shot copied')
  const step = async (entry: string, count: number) => {
    await s.menu('Edit', entry)
    await s.expectDraft(shots, count, entry)
    // A second, late action would show up here.
    await s.page.waitForTimeout(400)
    await s.saved()
    expect(shots(await s.draft()), entry + ' ran once').toBe(count)
  }
  await step('Paste', 2)
  await step('Paste', 3)
  await step('Undo', 2)
  await step('Undo', 1)
  await step('Redo', 2)
  await step('Redo', 3)
  await step('Delete', 2)
  await s.shots.first().click()
  await step('Cut', 1)
  await step('Paste', 2)
  await step('Select All', 2)
})
test('[DSK-32] an old draft is upgraded in a copy, Select All takes every item, and items move between tracks', async ({ app: s }, info) => {
  const { page } = s
  await openProject(s, info, layers())
  // The same project the way the version before tracks stored it.
  await page.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((ok) => {
      const request = indexedDB.open('mattcut-studio', 1)
      request.onsuccess = () => ok(request.result)
    })
    const store = db.transaction('projects', 'readwrite').objectStore('projects')
    await new Promise<void>((ok, bad) => {
      const all = store.getAll()
      all.onsuccess = () => {
        const newest = all.result.sort((a, b) => (b.updated ?? b.changed) - (a.updated ?? a.changed))[0]
        const plain = (items: { track?: string }[]) => items.map(({ track, ...item }) => item)
        const { formatVersion, tracks, magnet, follow, changed, ...old } = newest
        const put = store.put({ ...old, id: 'old', name: 'Old draft', updated: (newest.updated ?? changed) + 1, overlays: plain(old.overlays), texts: plain(old.texts), audio: plain(old.audio) })
        put.onsuccess = () => ok()
        put.onerror = () => bad(put.error)
      }
    })
    db.close()
  })
  const old = await s.draft('Old draft')
  await page.reload()
  await s.idle()
  await expect(page.locator('.projectname')).toHaveText('Old draft')
  await s.item('o-low').click()
  await s.menu('Edit', 'Select All')
  await expect(page.locator('[data-item].selected')).toHaveCount(14)
  const track = (d: Draft) => d.overlays.find((x: Draft) => x.id === 'o-late').track
  // A single item again, then up to the other overlay track.
  await s.item('o-late').click()
  await s.saved()
  const target = (await s.item('o-top').boundingBox())!, from = (await s.item('o-late').boundingBox())!
  await s.edits((d) => track(d) === d.overlays.find((x: Draft) => x.id === 'o-top').track, () => s.drag(s.item('o-late'), 0, target.y - from.y), true)
  const now = await s.draft('Old draft')
  expect([now.upgradedFrom, now.formatVersion, now.id === 'old']).toEqual(['old', 3, false])
  await s.click('Projects')
  await page.getByText('Originals from before the update').click()
  await page.locator('details', { hasText: 'Originals from before the update' }).getByRole('button', { name: /^Old draft/ }).click()
  await s.idle()
  await s.saved()
  const again = await s.draft('Old draft')
  expect([again.upgradedFrom, again.id === now.id]).toEqual(['old', false])
  expect(old.formatVersion).toBeUndefined()
  expect(await page.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((ok) => {
      const request = indexedDB.open('mattcut-studio', 1)
      request.onsuccess = () => ok(request.result)
    })
    const record = await new Promise<Record<string, unknown>>((ok) => {
      const request = db.transaction('projects').objectStore('projects').get('old')
      request.onsuccess = () => ok(request.result)
    })
    db.close()
    return [record.updated, 'tracks' in record, 'formatVersion' in record]
  })).toEqual([old.updated, false, false])
})
// The tests here that send keys with s.key need the focus of the whole PC.
test('[DSK-04][DSK-05][DSK-26] one press of an Edit shortcut is one action, with the menu listening', { lock: '-exclusive-' }, async ({ app: s }) => {
  await s.start('quad.png')
  await s.shots.first().click()
  await s.key('c', 'control')
  await expect(s.notice).toContainText('Shot copied')
  const press = async (keys: Parameters<typeof s.key>, count: number) => {
    await s.key(...keys)
    await s.expectDraft(shots, count, keys.join())
    await s.page.waitForTimeout(400)
    await s.saved()
    expect(shots(await s.draft()), keys.join() + ' ran once').toBe(count)
  }
  await press(['v', 'control'], 2)
  await press(['v', 'control'], 3)
  await press(['v', 'control'], 4)
  await press(['z', 'control'], 3)
  await press(['z', 'control'], 2)
  await press(['z', 'control'], 1)
  await press(['y', 'control'], 2)
  await press(['z', 'control', 'shift'], 3)
  await press(['x', 'control'], 2)
  await s.shots.first().click()
  await press(['Delete'], 1)
  // Proof that an unused key does reach the menu here.
  await s.key('m', 'control')
  await expect.poll(() => s.window('isMinimized')).toBe(true)
})
test('[DSK-04][DSK-05] Undo and Redo keys in a text field leave the timeline alone', { lock: '-exclusive-' }, async ({ app: s }) => {
  const field = await typed(s)
  await field.press('Home')
  await s.page.keyboard.type('A')
  await s.saved()
  const before = await s.draft()
  for (const redo of [['y', 'control'], ['z', 'control', 'shift']] as Parameters<typeof s.key>[]) {
    await s.key('z', 'control')
    await expect(field).toHaveValue('Your title plus')
    await s.page.waitForTimeout(300)
    await expect(field).toHaveValue('Your title plus')
    await s.key(...redo)
    await expect(field).toHaveValue('AYour title plus')
  }
  await s.saved()
  expect((await s.draft()).segments).toEqual(before.segments)
})
test('[DSK-04][DSK-09] an open dialog keeps the Edit menu away from the timeline', async ({ app: s }) => {
  await s.start('quad.png')
  await s.shots.first().click()
  for (const [open, name] of [['Projects', 'Projects'], ['Record media', /Record media/]] as const) {
    await s.click(open)
    const dialog = s.page.getByRole('dialog', { name })
    await expect(dialog).toBeVisible()
    for (const entry of ['Undo', 'Delete', 'Cut', 'Paste']) await s.menu('Edit', entry)
    await s.page.waitForTimeout(300)
    await s.page.keyboard.press('Escape')
    await expect(dialog).toBeHidden()
    await s.saved()
    expect(shots(await s.draft())).toBe(1)
  }
})
test('[DSK-11][DSK-14][DSK-15] the window can be minimized, resized, maximized and has a smallest size', async ({ app: s }) => {
  await s.menu('Window', 'Minimize')
  await expect.poll(() => s.window('isMinimized')).toBe(true)
  await s.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].restore())
  await expect.poll(() => s.window('isMinimized')).toBe(false)
  const labels = await s.app.evaluate(({ Menu }) => Menu.getApplicationMenu()!.items.map((i) => [i.label, i.submenu?.items.filter((x) => x.type !== 'separator').map((x) => x.label)]))
  expect(labels.map(([top]) => top)).toEqual(['Edit', 'Performance', 'Window', 'Help'])
  const size = await s.app.evaluate(({ BrowserWindow }) => {
    const window = BrowserWindow.getAllWindows()[0]
    window.setSize(300, 300)
    return [window.getMinimumSize(), window.getSize()]
  })
  expect(size[0]).toEqual([700, 520])
  await expect(s.button('Export')).toBeInViewport()
  await s.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].maximize())
  await expect.poll(() => s.window('isMaximized')).toBe(true)
  await expect(s.button('Export')).toBeInViewport()
})
test('[DSK-12] the Window menu holds only Minimize and Close on Windows', { lock: '-exclusive-' }, async ({ app: s }) => {
  expect(await s.app.evaluate(({ Menu }) => Menu.getApplicationMenu()!.items.find((i) => i.label === 'Window')!.submenu!.items.map((i) => i.label)))
    .toEqual(['Minimize', 'Close'])
  // The window of another test can take the focus before the menu gets the key.
  await expect(async () => {
    await s.key('m', 'control')
    await expect.poll(() => s.window('isMinimized'), { timeout: 1500 }).toBe(true)
  }).toPass({ timeout: 15_000 })
  await s.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].restore())
  const closed = s.app.waitForEvent('close')
  await s.menu('Window', 'Close').catch(() => {})
  await closed
})
test('[DSK-13] Close ends the app and keeps the draft', async ({ app: s, launch }) => {
  await s.start('quad.png')
  const closed = s.app.waitForEvent('close')
  await s.menu('Window', 'Close').catch(() => {})
  await closed
  const again = await launch(s.profile)
  await expect(again.shots).toHaveCount(1)
  await again.expectPixel(0.1, 0.1, [255, 0, 0])
})
test('[DSK-41] closing the window during a save keeps the edit being saved and the one that waits', async ({ app: s, launch }) => {
  await s.start('clip.mp4')
  await s.editsBeingSaved()
  const closed = s.app.waitForEvent('close', { timeout: 30_000 })
  await s.menu('Window', 'Close').catch(() => {})
  await closed
  await (await launch(s.profile)).expectBothEdits()
})
test('[DSK-16] a second start focuses the open window instead', async ({ app: s }) => {
  await s.menu('Window', 'Minimize')
  await expect.poll(() => s.window('isMinimized')).toBe(true)
  const second = spawn(electronPath, [join(root, 'desktop'), '--user-data-dir=' + s.profile],
    { stdio: 'ignore', env: { ...process.env, ELECTRON_RUN_AS_NODE: undefined } })
  expect(await new Promise((exited) => second.once('exit', exited))).toBe(0)
  await expect.poll(() => s.window('isMinimized')).toBe(false)
})
test('[DSK-17] screen recording offers a native source menu that can be cancelled or used', async ({ app: s }) => {
  test.slow()
  await s.start()
  const dialog = s.page.getByRole('dialog', { name: /Record media|Review recording/ })
  await s.reply({ popup: 'Cancel' })
  await s.click('Record media')
  await s.button('Start recording', dialog).click()
  await expect(dialog.getByRole('alert')).toBeVisible()
  expect((await s.app.evaluate(() => globalThis.__e2e.log.popups[0].labels)).filter((l) => l && l !== 'Displays' && l !== 'Windows'))
    .toEqual(['Choose a display or window to record', 'Cancel'])
  // Records only MattCut's own window.
  await s.reply({ popup: 'MattCut' })
  await s.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setTitle('MattCut'))
  await s.button('Start recording', dialog).click()
  await expect(s.button('Stop recording', dialog)).toBeVisible({ timeout: 15_000 })
  await s.page.waitForTimeout(1500)
  await s.button('Stop recording', dialog).click()
  await expect(dialog.getByLabel('Recorded take')).toBeVisible()
  await s.button('Add to media library', dialog).click()
  await s.expectDraft((d) => d.clips.length, 1)
})
test('[DSK-18] credits open in their own window and cannot lead elsewhere', async ({ app: s }) => {
  await s.page.getByTitle('Keyboard shortcuts and help').click()
  const links = s.dialog('Editor help').getByRole('link')
  await expect(links).toHaveCount(5)
  for (const link of await links.all()) {
    const [credits] = await Promise.all([s.app.waitForEvent('window'), link.click()])
    await credits.waitForLoadState()
    expect(credits.url()).toMatch(/^mattcut:\/\/app\/mattcut\/.+\.txt$/)
    expect((await credits.locator('body').innerText()).length).toBeGreaterThan(20)
    await credits.close()
  }
  const [licences] = await Promise.all([s.app.waitForEvent('window'), s.dialog('Editor help').getByRole('link', { name: 'Licences', exact: true }).click()])
  await licences.waitForLoadState()
  expect(licences.url()).toBe('mattcut://app/mattcut/THIRD-PARTY-NOTICES.txt')
  await expect(licences.locator('body')).toHaveText(/mediabunny/)
  await licences.close()
})
test('[DSK-19] Import opens files from disk through the file window', async ({ app: s }) => {
  await s.start()
  const copy = join(s.profile, '从磁盘 import.mp4')
  copyFileSync(fixture('clip.mp4'), copy)
  const [chooser] = await Promise.all([s.page.waitForEvent('filechooser'), s.button('Import').click()])
  expect(chooser.isMultiple()).toBe(true)
  await chooser.setFiles(copy)
  await s.idle()
  await s.expectDraft((d) => d.clips[0]?.name, '从磁盘 import.mp4')
})
test('[DSK-20][DSK-21] a video and a project are written to disk', async ({ app: s }) => {
  test.slow()
  await s.start('clip.mp4')
  const video = await s.exportVideo()
  expect(existsSync(video.path)).toBe(true)
  expect(probe(video.path)).toMatchObject({ width: 1280, height: 720 })
  await s.dialog('Export video').getByTitle('Close').click()
  const saved = await s.download(() => s.page.keyboard.press('Control+s'))
  expect(saved.name).toBe('Untitled edit.mattcut')
})
test('an export is kept in private storage until its panel closes or the app restarts', async ({ app: s, launch }) => {
  test.slow()
  await s.start('clip.mp4')
  const video = await s.exportVideo()
  const [stored] = await privateExports(s.page)
  expect(statSync(video.path).size).toBe(stored.size)
  await s.dialog('Export video').getByTitle('Close').click()
  await expect.poll(() => privateExports(s.page), { timeout: 15_000 }).toEqual([])
  await s.click('Export')
  await s.click('Export video')
  await expect(s.dialog('Export video').getByRole('link', { name: /^Download / })).toBeVisible({ timeout: 60_000 })
  expect(await privateExports(s.page)).toHaveLength(1)
  await s.app.close()
  const again = await launch(s.profile)
  await expect.poll(() => privateExports(again.page)).toEqual([])
})

test('[DSK-22] the preview fills the screen and Escape leaves it', async ({ app: s }) => {
  await s.start('quad.png')
  await s.page.getByTitle(/full ?screen/i).first().click()
  await expect.poll(() => s.page.evaluate(() => !!document.fullscreenElement)).toBe(true)
  await s.page.evaluate(() => document.exitFullscreen())
  await expect.poll(() => s.page.evaluate(() => !!document.fullscreenElement)).toBe(false)
})
test('[DSK-23] the microphone may be used, other permissions and pages may not', async ({ launch }) => {
  const s = await launch(undefined, '--use-fake-device-for-media-stream')
  expect(await s.page.evaluate(async () => {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true })
    const live = stream.getAudioTracks()[0].readyState
    stream.getTracks().forEach((t) => t.stop())
    return [live, await Notification.requestPermission()]
  })).toEqual(['live', 'denied'])
  expect(await s.page.evaluate(() => window.open('https://example.invalid/') === null)).toBe(true)
  await s.page.evaluate(() => location.assign('https://example.invalid/'))
  await s.page.waitForTimeout(500)
  // Playwright keeps waiting for the refused navigation, so ask Electron.
  expect(await s.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.executeJavaScript(
    '[location.href, !!document.querySelector(".preview canvas")]'))).toEqual(['mattcut://app/mattcut/', true])
})
test('[DSK-24] browser-only links are absent', async ({ app: s }) => {
  await expect(s.button('Export')).toBeVisible()
  await expect(s.page.locator('.download-desktop')).toHaveCount(0)
  await s.page.getByTitle('Keyboard shortcuts and help').click()
  await expect(s.dialog('Editor help')).not.toContainText(/Get MattCut|Log out|Browser check/)
})
test('[DSK-25] speech becomes captions with the bundled model', async ({ app: s }) => {
  test.skip(!existsSync(fixture('zira.wav')), 'needs the offline Windows voices')
  test.slow()
  await s.start('quad.png', 'zira.wav')
  await s.tool('Text')
  await s.click('Auto captions')
  await expect(s.dialog('Auto captions')).toContainText('Speech models are included.')
  await s.click('Generate captions')
  await expect(s.dialog('Auto captions')).toBeHidden({ timeout: 120_000 })
  await s.expectDraft((d) => /train/i.test(d.texts?.[0]?.text), true)
})
test('[DSK-26] timeline shortcuts work with the native menu present', async ({ app: s }) => {
  await s.start('quad.png')
  await s.shots.first().click()
  await s.page.keyboard.press('Control+c')
  await s.page.keyboard.press('Control+v')
  await expect(s.shots).toHaveCount(2)
  await s.page.keyboard.press('Control+z')
  await expect(s.shots).toHaveCount(1)
  await s.page.keyboard.press('Control+Shift+Z')
  await expect(s.shots).toHaveCount(2)
})
test('[DSK-33] sound goes to the chosen output device, and no further permission is given for it', async ({ launch }) => {
  const s = await launch(undefined, '--use-fake-device-for-media-stream')
  await s.start('clip.mp4')
  await s.page.evaluate(() => {
    const proto = AudioContext.prototype as unknown as { setSinkId: (id: string) => Promise<void> }
    const { setSinkId } = proto, seen: string[] = []
    Object.assign(window, { __sinks: seen })
    proto.setSinkId = function (id) { return setSinkId.call(this, id).then(() => { seen.push('playing on ' + (this as unknown as { sinkId: string }).sinkId) }, (e: Error) => { seen.push(e.name); throw e }) }
  })
  await s.click('Settings')
  const select = s.dialog('Settings').getByLabel('Output device')
  await select.selectOption('Fake Audio Output 1')
  const id = await select.inputValue()
  await s.page.keyboard.press('Escape')
  await s.page.getByTitle(/^Play( |$)/).click()
  await expect.poll(() => s.page.evaluate(() => (window as unknown as { __sinks: string[] }).__sinks)).toEqual(['playing on ' + id])
  expect(await s.page.evaluate(async () => [
    await new Promise((done) => navigator.geolocation.getCurrentPosition(() => done('allowed'), () => done('denied'))),
    await navigator.clipboard.readText().then(() => 'allowed', () => 'denied'),
    await Notification.requestPermission(),
  ])).toEqual(['denied', 'denied', 'denied'])
})
test('[DSK-34] a changed shortcut works beside the Edit menu, which keeps its own keys', { lock: '-exclusive-' }, async ({ app: s }) => {
  await s.start('clip.mp4')
  await s.shots.first().click()
  await s.seek(1)
  const change = async (command: string, key: string) => {
    await s.click('Settings')
    await s.click('Change ' + command)
    await s.page.keyboard.press(key)
  }
  await change('Split', 'Control+z')
  await expect(s.dialog('Settings').getByRole('alert')).toContainText('Ctrl+Z is used by "Undo".')
  await expect(s.button('Use it here')).toHaveCount(0)
  await s.page.keyboard.press('Escape')
  await change('Split', 'Control+Shift+x')
  await s.page.keyboard.press('Escape')
  await s.key('X', 'control', 'shift')
  await expect(s.shots).toHaveCount(2)
  await s.key('Z', 'control')
  await expect(s.shots).toHaveCount(1)
  await s.menu('Edit', 'Redo')
  await expect(s.shots).toHaveCount(2)
  await s.page.keyboard.press('b')
  await s.saved()
  await expect(s.shots).toHaveCount(2)
})
test('[DSK-35] a frame is frozen into the project', async ({ app: s }) => {
  await s.start('clip.mp4')
  await s.seek(1)
  await s.page.keyboard.press('Shift+F')
  await s.idle()
  await expect(s.shots).toHaveCount(3)
  await s.saved()
  const still = (await s.draft()).clips.at(-1)
  expect([still.kind, still.width, still.height, still.file.size > 1000]).toEqual(['image', 640, 360, true])
})

test('[DSK-36] a deleted project stays in Recently deleted after a restart and can be restored', async ({ app: s, launch }) => {
  await s.start('quad.png')
  await s.click('Projects')
  await s.page.getByLabel('Project name').fill('Put away')
  await s.saved()
  await s.click('New project')
  await s.saved()
  await s.click('Projects')
  await s.button('Delete Put away').click()
  await expect(s.page.getByText('Moved to Recently deleted.')).toBeVisible()
  await s.app.close()
  const again = await launch(s.profile)
  await again.idle()
  await again.click('Projects')
  await expect(again.button('Delete Put away')).toHaveCount(0)
  await again.page.getByText('Recently deleted', { exact: true }).click()
  await again.button('Restore Put away').click()
  await again.page.getByRole('button', { name: /^Put away/ }).click()
  await expect(again.shots).toHaveCount(1)
  // Now it is the open project. Another one takes its place, and the list stays with its note.
  await again.idle()
  await again.click('Projects')
  await again.button('Delete Put away').click()
  await expect(again.shots).toHaveCount(0)
  await expect(again.page.locator('.projects > [role=status]')).toHaveText('Moved to Recently deleted.')
})
test('[DSK-37] a compound clip is made, opened and exported', async ({ app: s }, info) => {
  test.slow()
  await openProject(s, info, project({ segments: [shot('one', 'clip', 0, 2), shot('two', 'quad', 2, 3)] }))
  await s.item('one').click({ position: { x: 12, y: 8 } })
  await s.item('two').click({ modifiers: ['Control'], position: { x: 12, y: 8 } })
  await s.page.keyboard.press('Alt+g')
  await s.expectDraft((d) => d.segments.map((one: Draft) => [one.start, one.end]), [[0, 3]])
  await s.shots.first().click()
  await s.page.keyboard.press('Enter')
  await expect(s.page.locator('.sequence-open')).toHaveText('Compound 1')
  await expect(s.shots).toHaveCount(2)
  await s.page.locator('.sequence-back').click()
  await expect(s.shots).toHaveCount(1)
  const { path } = await s.exportVideo()
  const file = probe(path)
  expect(file).toMatchObject({ width: 1280, height: 720, audio: 'aac' })
  expect(Math.abs(file.duration - 3)).toBeLessThan(0.1)
  // clip.mp4 is red on the left, and quad.png blue at the bottom left.
  const at = (time: number) => framePixel(path, time, 0.25, 0.75).map((value) => Math.round(value / 64)).join()
  expect([at(1), at(2.5)]).toEqual(['4,0,0', '0,0,4'])
})
test('[DSK-38] the angles of a multicamera clip are switched with the native menu present', async ({ app: s }, info) => {
  await openProject(s, info, project({
    compounds: [{
      id: 'Cameras', duration: 6, multicam: { sound: 'a' },
      scene: { tracks: [{ id: 'a', kind: 'overlay' }, { id: 'b', kind: 'overlay' }], overlays: [shot('in a', 'clip', 0, 6, { track: 'a' }), shot('in b', 'quad', 0, 6, { track: 'b' })] },
    }],
    segments: [shot('cams', 'Cameras', 0, 6, { angle: 'a' })],
  }))
  const angles = (d: Draft) => d.segments.map((one: Draft) => one.angle)
  await s.button('Angles').click()
  const grid = s.page.getByRole('group', { name: 'Angles' })
  await expect(grid.getByRole('button')).toHaveText(['1 clip.mp4', '2 quad.png'])
  await s.page.keyboard.press('2')
  await s.expectDraft(angles, ['b'])
  await s.page.keyboard.press('Home')
  await s.page.keyboard.press('Space')
  await s.page.waitForTimeout(700)
  await s.page.keyboard.press('1')
  await expect(grid.getByRole('button').first()).toHaveAttribute('aria-pressed', 'true')
  await s.page.waitForTimeout(500)
  await s.page.keyboard.press('Space')
  await s.expectDraft(angles, ['b', 'a', 'b'])
  await s.menu('Edit', 'Undo')
  await s.expectDraft(angles, ['b'])
})

test('[DSK-39] a preview copy is made in the store, and the preview plays it', async ({ launch }) => {
  test.setTimeout(90_000)
  const s = await launch(), { page } = s
  await watchVideos(page)
  await page.reload()
  await s.start('numbers.mp4')
  await makeCopy(s, 'numbers.mp4')
  await expectVideos(page, 540)
  const { files, records } = await stored(page)
  expect(Object.keys(files)).toEqual(records.map(({ name }) => name))
  await page.keyboard.press('Home')
  const seen = await playing(s, async () => {
    await page.keyboard.press('p')
    await until(s, 2)
    await page.keyboard.press('k')
  })
  expect(seen.map(({ frame }) => frame)).not.toContain(-1)
  expect(Math.max(...seen.map(({ frame }) => frame))).toBeGreaterThan(50)
  // The copy is still there after a restart.
  await s.app.close()
  const again = await launch(s.profile)
  await expect(copyButton(again, 'numbers.mp4', 'Remove')).toBeAttached()
})

test('[DSK-40] the Performance menu turns the graphics card off and on again, now or with the next start', async ({ launch }) => {
  test.setTimeout(120_000)
  const read = (s: DesktopStudio) => s.app.evaluate(({ app, Menu }) => ({
    items: Menu.getApplicationMenu()!.items.find(({ label }) => label === 'Performance')!.submenu!.items.map(({ label, type, checked, enabled }) => [label, type, checked, enabled]),
    decode: app.commandLine.hasSwitch('disable-accelerated-video-decode'),
  }))
  const menu = (card: boolean, decoding = true) => [['Use Graphics Card', 'checkbox', card, true], ['Decode Video on Graphics Card', 'checkbox', decoding, card]]
  const relaunched = (s: DesktopStudio) => existsSync(join(s.profile, 'relaunched'))
  const drawnBy = async (s: DesktopStudio) => {
    await s.click('Settings')
    const text = await s.dialog('Settings').getByText(/^Video is drawn by/).innerText()
    await s.page.keyboard.press('Escape')
    return text
  }
  let s = await launch()
  expect(await read(s)).toEqual({ items: menu(true), decode: false })
  await s.start('numbers.mp4')

  await s.reply({ box: 2 })
  await s.menu('Performance', 'Use Graphics Card')
  await expect.poll(async () => (await s.native()).messageBoxes.length).toBe(1)
  expect((await s.native()).messageBoxes[0]).toMatchObject({
    message: 'MattCut has to restart for this.', detail: 'A running export or recording stops. Your project is saved.', buttons: ['Restart now', 'Later', 'Cancel'],
  })
  expect((await read(s)).items).toEqual(menu(true))

  // Later: the choice waits for the next start.
  await s.reply({ box: 1 })
  await s.menu('Performance', 'Use Graphics Card')
  await expect.poll(async () => (await read(s)).items).toEqual(menu(false))
  expect(relaunched(s)).toBe(false)
  await s.app.close()
  s = await launch(s.profile)
  expect(await read(s)).toEqual({ items: menu(false), decode: true })
  // The editor needs WebGL 2 without the card too.
  await expect(s.shots).toHaveCount(1)
  await s.expectPixel(0.06, 0.7, [200, 60, 40])
  expect(await drawnBy(s)).toBe('Video is drawn by the processor. Turn on graphics acceleration for smooth playback.')

  // Restart now.
  await s.reply({ box: 0 })
  const closed = s.app.waitForEvent('close')
  await s.menu('Performance', 'Use Graphics Card')
  await closed
  expect(relaunched(s)).toBe(true)
  s = await launch(s.profile)
  expect(await read(s)).toEqual({ items: menu(true), decode: false })
  await expect(s.shots).toHaveCount(1)
})
