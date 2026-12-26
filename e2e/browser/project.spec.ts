import { readFileSync } from 'node:fs'
import type { Page } from '@playwright/test'
import { failSaves, holdSaves, release } from '../saves'
import { test, expect, fixture, type Draft, type Studio } from '../studio'
import { releaseServer } from '../release-server'

const names = (d: Draft) => d.clips.map((c: Draft) => c.name)

test('[TOP-01] project name opens the Projects dialog', async ({ studio: s, page }) => {
  await s.open()
  await expect(page.locator('.projectname')).toHaveText('Teton Sunrise')
  await page.locator('.projectname').click()
  await expect(s.dialog('Projects')).toBeVisible()
})

test('[TOP-02][HELP-02] a staged release shows Update ready, and Reload editor opens the new build', async ({ browser }) => {
  const server = await releaseServer()
  const context = await browser.newContext({ serviceWorkers: 'allow', viewport: { width: 1440, height: 900 } })
  try {
    const page = await context.newPage()
    await page.goto(server.url)
    await page.waitForFunction(() => !!navigator.serviceWorker.controller, null, { timeout: 30_000 })
    await expect(page.getByRole('button', { name: 'Update ready' })).toHaveCount(0)
    await page.locator('.filmstrip').nth(1).click()
    server.publish()
    await page.evaluate(async () => (await navigator.serviceWorker.getRegistration())!.update())
    await page.getByRole('button', { name: 'Update ready' }).click({ timeout: 30_000 })
    await expect(page.getByRole('dialog', { name: 'Editor help' })).toContainText('A new version is ready.')
    await expect(page.locator('.saved')).toHaveText('Saved locally')
    const reloaded = page.waitForEvent('load')
    await page.getByRole('button', { name: 'Reload editor' }).click()
    await reloaded
    await expect(page.locator('.filmstrip').first()).toBeVisible({ timeout: 30_000 })
    await expect(page.getByRole('button', { name: 'Update ready' })).toHaveCount(0)
  } finally {
    await context.close()
    await server.close()
  }
})

for (const [id, open] of [['TOP-03', false], ['HELP-03', true]] as const)
  test(`[${id}] desktop download link opens the GitHub release page in a new tab`, async ({ studio: s, page, context }) => {
    const releases = 'https://github.com/mattcui951/Mattcut/releases/latest'
    await context.route(releases, (route) => route.fulfill({ body: 'release page', contentType: 'text/html' }))
    await s.open()
    if (open) await page.getByTitle('Keyboard shortcuts and help').click()
    const link = open
      ? s.dialog('Editor help').getByRole('link', { name: 'Get MattCut for Mac or Windows' })
      : page.getByRole('link', { name: 'Download MattCut for Mac or Windows' })
    const [popup] = await Promise.all([page.waitForEvent('popup'), link.click()])
    await expect(popup).toHaveURL(releases)
  })

test('[TOP-04] Projects button opens the Projects dialog', async ({ studio: s }) => {
  await s.open()
  await s.click('Projects')
  await expect(s.dialog('Projects')).toBeVisible()
})

test('[TOP-05][TOP-06] Undo and Redo step through edits and disable at each end', async ({ studio: s, page }) => {
  await s.start('clip.mp4')
  const undo = page.getByTitle('Undo (Ctrl+Z)'), redo = page.getByTitle('Redo (Ctrl+Y or Ctrl+Shift+Z)')
  await expect(redo).toBeDisabled()
  await page.getByLabel('Flip horizontally').click()
  await page.getByLabel('Flip vertically').click()
  const flips = (d: Draft) => [!!d.segments[0]?.visual?.mirrorX, !!d.segments[0]?.visual?.mirrorY]
  await s.expectDraft(flips, [true, true])
  await undo.click()
  await s.expectDraft(flips, [true, false])
  await undo.click()
  await s.expectDraft(flips, [false, false])
  await undo.click()
  await expect(s.shots).toHaveCount(0)
  await expect(undo).toBeDisabled()
  await redo.click(); await redo.click(); await redo.click()
  await s.expectDraft(flips, [true, true])
  await expect(redo).toBeDisabled()
})

test('[TOP-07][HELP-01] Help opens and its Close button closes it', async ({ studio: s, page }) => {
  await s.open()
  await page.getByTitle('Keyboard shortcuts and help').click()
  await expect(s.dialog('Editor help')).toContainText('Play or pause')
  await s.dialog('Editor help').getByTitle('Close').click()
  await expect(s.dialog('Editor help')).toHaveCount(0)
})

test('[TOP-08][EXP-01] Export is disabled when empty, opens with footage, and closes', async ({ studio: s }) => {
  await s.start()
  await expect(s.button('Export')).toBeDisabled()
  await s.import('quad.png')
  await s.click('Export')
  await expect(s.dialog('Export video')).toBeVisible()
  await s.dialog('Export video').getByTitle('Close').click()
  await expect(s.dialog('Export video')).toHaveCount(0)
})

test('[FOOT-01] footer Shortcuts opens help', async ({ studio: s }) => {
  await s.open()
  await s.click('Shortcuts')
  await expect(s.dialog('Editor help')).toBeVisible()
})

test('[NOTE-01] a notice can be dismissed', async ({ studio: s, page }) => {
  await s.start('quad.png')
  await expect(s.notice).toBeVisible()
  await page.getByTitle('Dismiss').click()
  await expect(s.notice).toHaveCount(0)
})

test('[MOB-01][MOB-02][MOB-03] narrow screen tabs switch between Media, Preview and Tools', async ({ studio: s, page }) => {
  await page.setViewportSize({ width: 760, height: 900 })
  await s.open()
  const tabs = page.locator('.mobiletabs')
  for (const [tab, panel] of [['Media', '.left'], ['Tools', '.right'], ['Preview', '.viewer']]) {
    await tabs.getByRole('button', { name: tab, exact: true }).click()
    for (const other of ['.left', '.viewer', '.right'])
      await expect(page.locator(other)).toBeVisible({ visible: other === panel })
  }
})

for (const [id, name, file, text] of [
  ['HELP-06', 'Sample credits', 'demo/credits.txt', /Teton|footage|music/i],
  ['HELP-07', 'Speech model credits', 'speech/notices.txt', /whisper/i],
  ['HELP-08', 'Speaker model credits', 'speakers/NOTICE.txt', /silero|speaker/i],
  ['HELP-09', 'Translation credits', 'translation/credits.txt', /opus/i],
  ['HELP-10', 'Licences', 'THIRD-PARTY-NOTICES.txt', /mediabunny/],
] as const)
  test(`[${id}] ${name} opens`, async ({ studio: s, page }) => {
    await s.open()
    await page.getByTitle('Keyboard shortcuts and help').click()
    const [popup] = await Promise.all([page.waitForEvent('popup'), page.getByRole('link', { name }).click()])
    await expect(popup).toHaveURL(new RegExp(file.replace('.', '\\.') + '$'))
    await expect(popup.locator('body')).toHaveText(text)
  })

test('[HELP-05] Browser check link opens the check page', async ({ studio: s, page }) => {
  await s.open()
  await page.getByTitle('Keyboard shortcuts and help').click()
  const [popup] = await Promise.all([page.waitForEvent('popup'), page.getByRole('link', { name: 'Browser check' }).click()])
  await expect(popup.getByRole('heading', { name: 'Browser check' })).toBeVisible()
})

/** The page of the site that needs a login, and the requests to log out, which it answers. */
async function privatePage(page: Page, answer = { status: 204 }) {
  await page.context().route(/\/mattcut\/$/, async (route) => {
    const response = await route.fetch()
    const body = (await response.text()).replace('<head>', '<head><meta name="mattcut-access" content="private">')
    await route.fulfill({ response, body })
  })
  const requests: string[] = []
  await page.context().route('**/mattcut/api/logout', (route) => {
    requests.push(route.request().method())
    return route.fulfill({ status: answer.status, body: '' })
  })
  return requests
}
const flipped = (s: Studio) => expect(s.page.getByLabel('Flip horizontally')).toHaveAttribute('aria-pressed', 'true')
const openHelp = (s: Studio) => s.page.getByTitle('Keyboard shortcuts and help').click()

test('[HELP-04] Log out posts to the site and reloads, and a refusal is reported', async ({ studio: s, page }) => {
  const answer = { status: 500 }, requests = await privatePage(page, answer)
  s.allow(/status of 500/)
  await s.open()
  await page.getByTitle('Keyboard shortcuts and help').click()
  await s.click('Log out')
  await expect(s.notice).toContainText('Could not sign out')
  answer.status = 204
  const reloaded = page.waitForEvent('load')
  await s.click('Log out')
  await reloaded
  expect(requests).toEqual(['POST', 'POST'])
  await s.idle()
})

test('[HELP-14] Log out waits for a save that goes on', async ({ studio: s, page }) => {
  const requests = await privatePage(page), asked: string[] = []
  page.on('dialog', (dialog) => {
    asked.push(dialog.type())
    void dialog.accept()
  })
  await s.start('quad.png')
  await holdSaves(page)
  await page.getByLabel('Flip horizontally').click()
  await openHelp(s)
  await s.click('Log out')
  await expect(s.button('Log out')).toBeDisabled()
  expect(requests).toEqual([])
  const reloaded = page.waitForEvent('load')
  await release(page)
  await reloaded
  expect([requests, asked]).toEqual([['POST'], []])
  await s.idle()
  await flipped(s)
})

test('[HELP-11] after a failed save Log out asks, and goes without the last change when told to', async ({ studio: s, page }) => {
  const requests = await privatePage(page), asked: string[] = []
  page.on('dialog', (dialog) => {
    asked.push(dialog.type())
    void dialog.accept()
  })
  await s.start('quad.png')
  await failSaves(page)
  await page.getByLabel('Flip horizontally').click()
  await expect(page.locator('.saved')).toHaveText('Not saved')
  await openHelp(s)
  await s.click('Log out')
  const question = page.locator('dialog[open]')
  await expect(question.locator('p')).toHaveText([/^Your last changes in “.+” are not saved\. If you log out now, they are lost\.$/, 'MattCut keeps trying. To be safe, save the project as a file.'])
  await expect(question.getByRole('button')).toHaveText(['Try again', 'Save as file', 'Keep editing', 'Log out without saving'])
  await s.button('Keep editing', question).click()
  await expect(question).toHaveCount(0)
  expect(requests).toEqual([])
  await s.click('Log out')
  const reloaded = page.waitForEvent('load')
  await s.button('Log out without saving', question).click()
  await reloaded
  expect([requests, asked], 'the browser does not ask once more').toEqual([['POST'], []])
  await s.idle()
  await expect(page.getByLabel('Flip horizontally')).toHaveAttribute('aria-pressed', 'false')
})

for (const [id, state, stop] of [['HELP-12', 'goes on', holdSaves], ['HELP-13', 'failed', failSaves]] as const)
  test(`[${id}] another tab reloads after a log out only once its save that ${state} has worked`, async ({ studio: s, page, context }) => {
    await privatePage(page)
    await s.start('quad.png')
    await stop(page)
    await page.getByLabel('Flip horizontally').click()
    const loads: string[] = [], asked: string[] = []
    page.on('load', () => loads.push('load'))
    page.on('dialog', (dialog) => {
      asked.push(dialog.type())
      void dialog.accept()
    })
    // As the tab does that logs out.
    const other = await context.newPage()
    await other.goto(new URL('demo/credits.txt', page.url()).href)
    // The first tab has heard of it too when this is through.
    await page.evaluate(() => {
      const heard = new Promise<void>((done) => addEventListener('storage', () => setTimeout(done), { once: true }))
      Object.assign(window, { heard })
    })
    await other.evaluate(() => localStorage.setItem('mattcut-logout', '1'))
    await page.evaluate(() => (window as unknown as { heard: Promise<void> }).heard)
    await flipped(s)
    if (id === 'HELP-13') await expect(page.locator('.saved')).toHaveText('Not saved')
    expect(loads).toEqual([])
    const reloaded = page.waitForEvent('load', { timeout: 30_000 })
    await release(page)
    await reloaded
    await s.idle()
    await flipped(s)
    expect(asked).toEqual([])
  })

test.describe('Projects dialog', () => {
  const closeDialog = 'Projects'
  for (const [id, how] of [['PROJ-01', 'Close button'], ['PROJ-02', 'click outside'], ['PROJ-03', 'Escape']])
    test(`[${id}] closes with ${how}`, async ({ studio: s, page }) => {
      await s.open()
      await s.click('Projects')
      if (id === 'PROJ-01') await s.dialog(closeDialog).getByTitle('Close').click()
      if (id === 'PROJ-02') await page.locator('.shade').click({ position: { x: 5, y: 5 } })
      if (id === 'PROJ-03') await page.keyboard.press('Escape')
      await expect(s.dialog(closeDialog)).toHaveCount(0)
    })

  test('[PROJ-04] project name is saved, limited to 80 characters and survives a reload', async ({ studio: s, page }) => {
    await s.start('quad.png')
    await s.click('Projects')
    const name = page.getByLabel('Project name')
    await name.fill('')
    await expect(page.locator('.projectname')).toHaveText('Untitled edit')
    await name.fill('')
    await name.pressSequentially('x'.repeat(85))
    await expect(name).toHaveValue('x'.repeat(80))
    await name.fill('旅行 Trip 1')
    await s.saved()
    await page.reload()
    await expect(page.locator('.projectname')).toHaveText('旅行 Trip 1')
  })

  test('[PROJ-04] undoing an earlier edit keeps the new project name', async ({ studio: s, page }) => {
    await s.start('quad.png')
    await page.getByLabel('Flip horizontally').click()
    await s.click('Projects')
    await page.getByLabel('Project name').fill('Renamed after editing')
    await page.keyboard.press('Escape')
    await page.getByTitle('Undo (Ctrl+Z)').click()
    await s.expectDraft((d) => [d.name, !!d.segments[0].visual?.mirrorX], ['Renamed after editing', false])
    await expect(page.locator('.projectname')).toHaveText('Renamed after editing')
    await page.getByTitle('Redo (Ctrl+Y or Ctrl+Shift+Z)').click()
    await s.expectDraft((d) => [d.name, !!d.segments[0].visual?.mirrorX], ['Renamed after editing', true])
    await expect(page.locator('.projectname')).toHaveText('Renamed after editing')
    await page.reload()
    await expect(page.locator('.projectname')).toHaveText('Renamed after editing')
  })

  test('[PROJ-05] canvas resolution changes the preview canvas', async ({ studio: s, page }) => {
    await s.start('quad.png')
    await s.edits((d) => d.resolution, async () => {
      await s.click('Projects')
      await page.getByLabel('Canvas resolution').selectOption('1080')
      await page.keyboard.press('Escape')
    }, 1080)
    expect(await s.canvas.evaluate((c: HTMLCanvasElement) => [c.width, c.height])).toEqual([1920, 1080])
  })

  test('[PROJ-06] timeline frame rate changes the timecode', async ({ studio: s, page }) => {
    await s.start('quad.png')
    for (const fps of [24, 25, 60, 30]) {
      await s.click('Projects')
      await page.getByLabel('Timeline frame rate').selectOption(String(fps))
      await page.keyboard.press('Escape')
      await s.expectDraft((d) => d.fps, fps)
      await expect(page.locator('.stub')).toHaveText(fps + ' FPS')
      await page.keyboard.press('End')
      await page.keyboard.press('ArrowLeft')
      await expect(page.locator('.times')).toContainText('00:04:' + (fps - 1))
    }
  })

  for (const [id, label, key, min, max, invalid] of [
    ['PROJ-07', 'Still duration (s)', 'stillSeconds', 0.1, 600, ['0', '601', '']],
    ['PROJ-08', 'Frame jump', 'frameStep', 1, 120, ['0', '121', '1.5', '']],
  ] as const)
    test(`[${id}] ${label} accepts its limits and rejects invalid values`, async ({ studio: s, page }) => {
      await s.start()
      await s.click('Projects')
      const field = page.getByLabel(label)
      for (const value of [min, max]) {
        await field.fill(String(value))
        await field.press('Enter')
        await s.expectDraft((d) => d[key], value)
      }
      for (const value of invalid) {
        await field.fill(value)
        await field.press('Enter')
        await expect(field).toHaveValue(String(max))
      }
      await s.saved()
      expect((await s.draft())[key]).toBe(max)
      await field.fill(id === 'PROJ-07' ? '2' : '10')
      await field.press('Enter')
      await page.keyboard.press('Escape')
      await s.import('quad.png')
      if (id === 'PROJ-07') await s.expectDraft((d) => d.segments[0].end, 2)
      else {
        await page.keyboard.press('Alt+ArrowRight')
        await s.expectTime(10 / 30, 0.01)
      }
    })

  test('[PROJ-09][PROJ-14] New project starts empty and the old draft can be reopened from the list', async ({ studio: s, page }) => {
    await s.start('quad.png')
    await s.click('Projects')
    await page.getByLabel('Project name').fill('First draft')
    await s.saved()
    await s.click('New project')
    await expect(s.shots).toHaveCount(0)
    await expect(page.locator('.projectname')).toHaveText('Untitled edit')
    await s.click('Projects')
    await page.locator('.recent').getByRole('button', { name: /^First draft/ }).click()
    await expect(s.shots).toHaveCount(1)
    await expect(page.locator('.projectname')).toHaveText('First draft')
  })

  test('[PROJ-10] Open sample loads the bundled edit', async ({ studio: s, page }) => {
    await s.start('quad.png')
    await s.click('Projects')
    await s.click('Open sample')
    await expect(page.locator('.projectname')).toHaveText('Teton Sunrise')
    await s.expectDraft(names, ['Alpenglow.mp4', 'Snake River.mp4', 'Moulton Barn.mp4', 'Oxbow Bend.mp4'])
  })

  test('[PROJ-11] Duplicate opens a separate copy and leaves the original alone', async ({ studio: s, page }) => {
    await s.start('quad.png')
    await s.click('Projects')
    await page.getByLabel('Project name').fill('Original')
    await s.saved()
    await s.click('Duplicate')
    await expect(page.locator('.projectname')).toHaveText('Original copy')
    await page.getByLabel('Flip horizontally').click()
    await s.saved()
    const copy = await s.draft('Original copy'), original = await s.draft('Original')
    expect(copy.id).not.toBe(original.id)
    expect(copy.segments[0].visual.mirrorX).toBe(true)
    expect(original.segments[0].visual?.mirrorX).toBeFalsy()
  })

  test('[PROJ-12][PROJ-13] Save file writes a .mattcut that Open file restores as a new draft', async ({ studio: s, page }) => {
    await s.start('clip.mp4', 'quad.png')
    await page.getByLabel('Flip horizontally').click()
    await s.click('Projects')
    await page.getByLabel('Project name').fill('Portable')
    await s.saved()
    const original = await s.draft()
    const file = await s.download(() => s.click('Save file'))
    expect(file.name).toBe('Portable.mattcut')
    expect(readFileSync(file.path).subarray(0, 8).toString()).toBe('MattCut1')
    await s.click('New project')
    await expect(s.shots).toHaveCount(0)
    await s.click('Projects')
    const [chooser] = await Promise.all([page.waitForEvent('filechooser'), s.click('Open file')])
    await chooser.setFiles(file.path)
    await expect(s.shots).toHaveCount(2)
    await s.saved()
    const restored = await s.draft()
    expect(restored.id).not.toBe(original.id)
    expect(restored.segments.map((x: Draft) => [x.start, x.end, x.visual])).toEqual(original.segments.map((x: Draft) => [x.start, x.end, x.visual]))
    expect(restored.clips.map((c: Draft) => c.file)).toEqual(original.clips.map((c: Draft) => c.file))
  })
})

test.describe('Drafts folder', () => {
  // The native folder picker is replaced by the browser's private file system.
  const files = (page: import('@playwright/test').Page) => page.evaluate(async () => {
    const root = await navigator.storage.getDirectory()
    const found: string[] = []
    for (const folder of ['Drafts A', 'Drafts B']) {
      const directory = await root.getDirectoryHandle(folder, { create: true })
      for await (const name of (directory as unknown as { keys(): AsyncIterable<string> }).keys()) found.push(folder + '/' + name.replace(/ \(.*/, ''))
    }
    return found.sort()
  })
  test.beforeEach(async ({ page }) => {
    await page.addInitScript(() => {
      const w = window as unknown as Record<string, unknown>
      let granted = false
      w.pick = 'Drafts A'
      w.showDirectoryPicker = async () => {
        if (!w.pick) throw new DOMException('cancelled', 'AbortError')
        granted = true
        return (await navigator.storage.getDirectory()).getDirectoryHandle(w.pick as string, { create: true })
      }
      const proto = FileSystemDirectoryHandle.prototype as unknown as Record<string, unknown>
      proto.queryPermission = async () => (granted ? 'granted' : 'prompt')
      proto.requestPermission = async () => { granted = !w.refuse; return granted ? 'granted' : 'denied' }
    })
  })

  test('[DRAFT-01][DRAFT-02][DRAFT-04] choose, change and stop folder saves', async ({ studio: s, page }) => {
    await s.start('quad.png')
    await s.click('Projects')
    await page.evaluate(() => { (window as unknown as { pick: string }).pick = '' })
    await s.click('Choose drafts folder')
    await expect(s.button('Choose drafts folder')).toBeEnabled()
    await page.evaluate(() => { (window as unknown as { pick: string }).pick = 'Drafts A' })
    await s.click('Choose drafts folder')
    await expect(page.locator('.draft-folder')).toContainText('Draft saved to folder.')
    await expect.poll(() => files(page)).toEqual(['Drafts A/Untitled edit'])
    await page.evaluate(() => { (window as unknown as { pick: string }).pick = 'Drafts B' })
    await s.click('Change folder')
    await expect.poll(() => files(page)).toEqual(['Drafts A/Untitled edit', 'Drafts B/Untitled edit'])
    await s.click('Stop folder saves')
    await expect(page.locator('.draft-folder')).toContainText('Existing files are still in the folder')
    await expect(s.button('Choose drafts folder')).toBeVisible()
  })

  test('[DRAFT-03] Reconnect asks for access again after a reload', async ({ studio: s, page }) => {
    await s.start('quad.png')
    await s.click('Projects')
    await s.click('Choose drafts folder')
    await expect(page.locator('.draft-folder')).toContainText('Draft saved to folder.')
    await page.reload()
    await s.idle()
    await expect(s.notice).toHaveText('No copies reach your drafts folder. Click the project name to see why.')
    await s.click('Projects')
    await expect(page.locator('.draft-folder')).toContainText('Access needed')
    await expect(page.locator('.draft-folder-path span')).toHaveCSS('color', 'rgb(255, 145, 109)')
    await page.evaluate(() => { (window as unknown as { refuse: boolean }).refuse = true })
    await s.click('Reconnect')
    await expect(page.locator('.draft-folder')).toContainText('Folder access was not granted.')
    await page.evaluate(() => { (window as unknown as { refuse: boolean }).refuse = false })
    await s.click('Reconnect')
    await expect(page.locator('.draft-folder')).toContainText('Connected')
    await expect(page.locator('.draft-folder')).toContainText('Draft saved to folder.')
  })

  test('[DRAFT-05] Retry save recovers from a failed write', async ({ studio: s, page }) => {
    await s.start('quad.png')
    await page.evaluate(() => {
      const proto = FileSystemFileHandle.prototype
      const original = proto.createWritable
      proto.createWritable = async function () { proto.createWritable = original; throw Error('Disk is full.') }
    })
    await s.click('Projects')
    await s.click('Choose drafts folder')
    await expect(page.locator('.draft-folder')).toContainText('Folder save failed for “Untitled edit”. Disk is full.')
    await s.click('Retry save')
    await expect(page.locator('.draft-folder')).toContainText('Draft saved to folder.')
  })
})

test.describe('Templates', () => {
  for (const [id, name, ratio, lengths, size] of [
    ['TPL-01', 'Field Notes', '16:9', [4, 3, 5], [1280, 720]],
    ['TPL-02', 'Quick Take', '9:16', [2, 1.5, 1.5, 3], [720, 1280]],
    ['TPL-03', 'Two Views', '1:1', [4, 6], [720, 720]],
  ] as const)
    test(`[${id}][TPL-05] ${name} template opens with its layout`, async ({ studio: s, page }) => {
      await s.open()
      await s.click('Projects')
      const choice = page.getByRole('group', { name: 'Built-in templates' }).getByRole('button', { name })
      await choice.click()
      await expect(choice).toHaveAttribute('aria-pressed', 'true')
      await s.click('Use template')
      await expect(page.locator('.projectname')).toHaveText(name)
      await s.expectDraft((d) => [d.ratio, d.segments.map((x: Draft) => x.end - x.start), d.texts[0].text], [ratio, lengths, name])
      expect(await s.canvas.evaluate((c: HTMLCanvasElement) => [c.width, c.height])).toEqual(size)
    })

  test('[TPL-04] template footage can come from the current project', async ({ studio: s, page }) => {
    await s.start('quad.png')
    await s.click('Projects')
    await page.getByLabel('Template footage').selectOption('project')
    await s.click('Use template')
    await expect(page.locator('.projectname')).toHaveText('Field Notes')
    await s.expectDraft(names, ['quad.png'])
  })

  test('[TPL-06][TPL-07] slots can be cropped and replaced', async ({ studio: s, page }) => {
    await s.open()
    await s.click('Projects')
    await s.click('Use template')
    await expect(page.locator('.template-slots li')).toHaveCount(3)
    await s.tool('Text')
    await s.click('Crop Shot 2')
    await s.expectTime(4)
    await expect(page.locator('.shotTitle')).toContainText('Snake River.mp4')
    const [chooser] = await Promise.all([page.waitForEvent('filechooser'), s.click('Replace Shot 2')])
    await chooser.setFiles(fixture('quad.png'))
    await expect(page.locator('.template-slots li').nth(1)).toContainText('quad.png')
    await s.expectDraft((d) => d.clips.find((c: Draft) => c.id === d.segments[1].clipId).name, 'quad.png')
    const [again] = await Promise.all([page.waitForEvent('filechooser'), s.click('Replace Shot 1')])
    await again.setFiles(fixture('corrupt.mp4'))
    await expect(s.dialog('Some files could not be added')).toContainText('corrupt.mp4 is not a video, picture or sound file')
    await s.expectDraft((d) => d.clips.find((c: Draft) => c.id === d.segments[0].clipId).name, 'Alpenglow.mp4')
  })
})
