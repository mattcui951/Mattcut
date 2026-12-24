import { keysOf, shortcuts } from '../../web/src/shortcuts'
import { layers, openProject, project, shot } from '../project'
import { test, expect, type Studio } from '../studio'

async function makeCompound(s: Studio) {
  await s.page.getByTitle('More').click()
  await s.page.getByRole('menuitem', { name: /^Make compound clip/ }).click()
}
const nine = Array.from({ length: 9 }, (_, i) => 'c' + (i + 1))
/** Nine cameras. The one that a command switches to is not shown yet. */
const cameras = (id: string) => project({
  compounds: [{
    id: 'Cameras', duration: 8, multicam: { sound: 'c1' },
    scene: { tracks: nine.map((id) => ({ id, kind: 'overlay' })), overlays: nine.map((track) => shot('in ' + track, 'quad', 0, 8, { track })) },
  }],
  segments: [shot('cams', 'Cameras', 0, 8, { angle: id.endsWith('2') ? 'c1' : 'c2' })],
})
/** How to get ready for a command, when the common start is not enough for it. */
const prepare: Record<string, (s: Studio) => Promise<unknown>> = {
  zoomFit: (s) => s.page.getByLabel('Preview zoom').selectOption('2'),
  pause: (s) => s.page.getByTitle(/^Play( |$)/).click(),
  select: (s) => s.page.getByRole('button', { name: 'Blade', exact: true }).click(),
  group: (s) => s.item('o-top').click({ modifiers: ['Control'], position: { x: 40, y: 8 } }),
  sync: async (s) => {
    await s.item('m1').click({ position: { x: 25, y: 9 } })
    await s.item('s1').click({ modifiers: ['Control'], position: { x: 25, y: 8 } })
  },
  makeMulticam: async (s) => {
    await s.item('m1').click({ position: { x: 25, y: 9 } })
    await s.page.getByTitle('More').click()
    await s.page.getByRole('menuitem', { name: /^Duplicate/ }).click()
    await s.shots.nth(0).click({ modifiers: ['Control'], position: { x: 25, y: 9 } })
  },
  ungroup: async (s) => {
    await prepare.group(s)
    await s.page.getByTitle(/^Group/).click()
  },
  pasteAttributes: async (s) => {
    await s.page.getByTitle('More').click()
    await s.page.getByRole('menuitem', { name: /^Copy attributes/ }).click()
  },
  // The playhead stands at its start, where Enter on any other item leaves it.
  openCompound: async (s) => {
    await makeCompound(s)
    await s.seek(0.5)
    await s.page.locator('.item.selected button').focus()
  },
  breakApart: makeCompound,
  trackDown: (s) => s.item('o-top').click({ position: { x: 40, y: 8 } }),
}
const pressable = (key: string) => key.replace('ctrl', 'Control').replace('meta', 'Meta').replace('alt', 'Alt').replace('shift', 'Shift')
  .replace(/[^+]+$|\+$/, (name) => ({
    ',': 'Comma', '.': 'Period', '[': 'BracketLeft', ']': 'BracketRight', '=': 'Equal', '-': 'Minus', space: 'Space', arrowleft: 'ArrowLeft', arrowright: 'ArrowRight',
    arrowup: 'ArrowUp', arrowdown: 'ArrowDown', home: 'Home', end: 'End', contextmenu: 'ContextMenu',
  })[name] ?? (/^\d$/.test(name) ? 'Digit' + name : /^[a-z]$/.test(name) ? 'Key' + name.toUpperCase() : name[0].toUpperCase() + name.slice(1)))

/** Everything a command can change that a person can see. */
async function look(s: Studio) {
  const seen = await s.page.evaluate(() => ({
    time: document.querySelector('.times')!.textContent, playing: !!document.querySelector('.play .lucide-pause'),
    pressed: [...document.querySelectorAll('.tools [aria-pressed="true"]')].map((el) => el.getAttribute('aria-label')),
    selected: [...document.querySelectorAll('[data-item].selected')].map((el) => (el as HTMLElement).dataset.item),
    dialogs: [...document.querySelectorAll('dialog[open], .modal, :popover-open')].map((el) => el.getAttribute('aria-label')),
    angles: !!document.querySelector('.angles'),
    rendering: document.querySelector('.smooth .jobs span')?.textContent,
    zoom: document.querySelector<HTMLSelectElement>('[aria-label="Preview zoom"]')?.value,
    notice: document.querySelector('.notice span')?.textContent,
  }))
  const { updated, activeSequence, name, ...draft } = await s.draft()
  return JSON.stringify([seen, draft])
}
let opened = 0
const changeable = shortcuts.filter(({ fixed }) => !fixed)
const defaults = keysOf({}, false)
const spare = ['alt+shift+', 'ctrl+alt+shift+', 'ctrl+alt+'].flatMap((held) => [...'abcdefghijklmnopqrstuvwxyz0123456789'].map((key) => held + key))
  .filter((key) => !Object.values(defaults).flat().includes(key)).slice(0, changeable.length)

/** Presses a key for every command and says which ones did something. */
async function acting(s: Studio, info: Parameters<typeof openProject>[1], ids: number[], keys: (index: number) => string[]) {
  const { page } = s
  const acted: string[] = []
  let saves = 0
  page.on('download', () => saves++)
  for (const index of ids) {
    const { id } = changeable[index]
    for (const key of keys(index)) {
      const switching = /angle/i.test(id)
      await openProject(s, info, switching ? cameras(id) : layers({ markers: [0.5, 3] }), `${id}-${acted.length}-${opened++}.mattcut`)
      if (await page.getByRole('button', { name: 'Blade', exact: true }).getAttribute('aria-pressed') === 'true') await page.getByRole('button', { name: 'Select', exact: true }).click()
      if (switching && await s.button('Angles').getAttribute('aria-pressed') === 'false') await s.button('Angles').click()
      await s.item(switching ? 'cams' : 'o-low').click({ position: { x: 25, y: 9 } })
      await s.seek(1.5)
      await prepare[id]?.(s)
      if (await s.notice.isVisible()) await s.notice.getByTitle('Dismiss').click()
      await s.saved()
      const before = await look(s), files = saves
      // While it plays, the time changes by itself.
      const still = id === 'pause' ? (text: string) => /"playing":true/.test(text) : (text: string) => text === before
      await page.keyboard.press(pressable(key))
      let did = false
      for (let i = 0; i < 6 && !did; i++) {
        await page.waitForTimeout(50)
        did = saves > files || !still(await look(s))
      }
      if (did) acted.push(id + ' ' + key)
      if (did && id.startsWith('render')) {
        await s.click('Smooth playback')
        await s.button('Cancel', s.dialog('Smooth playback')).click()
      }
      await page.keyboard.press('Escape')
      if (await page.locator('.play .lucide-pause').isVisible()) await page.locator('.play').click()
    }
  }
  return acted
}
const store = (s: Studio, custom: Record<string, string>) => s.page.addInitScript((value) => localStorage.setItem('mattcut-shortcuts', value), JSON.stringify(custom))
const parts = 4
for (let part = 0; part < parts; part++) {
  const ids = changeable.map((_, i) => i).filter((i) => i % parts === part)
  const own = (i: number) => defaults[changeable[i].id]
  test(`[SET-01] every command answers to its default key (${part + 1})`, async ({ studio: s }, info) => {
    test.slow()
    await s.open()
    expect(await acting(s, info, ids, own)).toEqual(ids.flatMap((i) => own(i).map((key) => changeable[i].id + ' ' + key)))
  })
  test(`[SET-01] every command answers to a changed key and no longer to the old one (${part + 1})`, async ({ studio: s }, info) => {
    test.slow()
    await store(s, Object.fromEntries(changeable.map(({ id }, i) => [id, spare[i]])))
    await s.open()
    expect(await acting(s, info, ids, (i) => [spare[i]])).toEqual(ids.map((i) => changeable[i].id + ' ' + spare[i]))
    expect(await acting(s, info, ids, own)).toEqual([])
  })
  test(`[SET-01] a removed key does nothing (${part + 1})`, async ({ studio: s }, info) => {
    test.slow()
    await store(s, Object.fromEntries(changeable.map(({ id }) => [id, ''])))
    await s.open()
    expect(await acting(s, info, ids, own)).toEqual([])
  })
}

const row = (s: Studio, name: string) => s.dialog('Settings').getByRole('listitem').filter({ has: s.page.getByText(name, { exact: true }) })
const stored = (s: Studio) => s.page.evaluate(() => JSON.parse(localStorage.getItem('mattcut-shortcuts') ?? '{}'))
async function settings(s: Studio) {
  await s.click('Settings')
  await expect(s.dialog('Settings')).toBeVisible()
}

test('[TOP-09][SET-02][SET-03][SET-04][SET-05] a key is changed, shown everywhere, reset and removed', async ({ studio: s, page }) => {
  await s.start('clip.mp4')
  await s.seek(1)
  await settings(s)
  await s.button('Change Split', row(s, 'Split')).click()
  await expect(row(s, 'Split')).toContainText('Press the new keys')
  await page.keyboard.press('Shift')
  await expect(row(s, 'Split')).toContainText('Press the new keys')
  await page.keyboard.press('Escape')
  await expect(row(s, 'Split').locator('kbd')).toHaveText('B or Ctrl+B')
  await expect(s.dialog('Settings')).toBeVisible()
  await s.button('Change Split', row(s, 'Split')).click()
  await page.keyboard.press('x')
  await expect(row(s, 'Split').locator('kbd')).toHaveText('X')
  expect(await stored(s)).toEqual({ split: 'x' })
  await page.keyboard.press('Escape')
  await expect(page.getByTitle('Split at playhead (X)')).toBeVisible()
  await expect(page.locator('footer')).toContainText('X · Split')
  await page.getByTitle('More').click()
  await expect(page.getByRole('menuitem', { name: /^Split ?X$/ })).toBeVisible()
  await page.keyboard.press('Escape')
  await page.getByTitle('Keyboard shortcuts and help').click()
  await expect(s.dialog('Editor help').locator('.keys')).toContainText('SplitX')
  await page.keyboard.press('Escape')
  await page.reload()
  await s.idle()
  await s.seek(1)
  await page.keyboard.press('b')
  await page.keyboard.press('Control+b')
  await page.waitForTimeout(150)
  await expect(s.shots).toHaveCount(1)
  await page.keyboard.press('x')
  await expect(s.shots).toHaveCount(2)
  await settings(s)
  await s.button('Remove the key of Split', row(s, 'Split')).click()
  await expect(row(s, 'Split')).toContainText('No key')
  await s.button('Reset Split', row(s, 'Split')).click()
  await expect(row(s, 'Split').locator('kbd')).toHaveText('B or Ctrl+B')
  await expect(s.button('Reset Split', row(s, 'Split'))).toHaveCount(0)
  expect(await stored(s)).toEqual({})
  await s.button('Remove the key of Split', row(s, 'Split')).click()
  await page.keyboard.press('Escape')
  await expect(page.getByTitle('Split at playhead', { exact: true })).toBeVisible()
  await expect(page.locator('footer')).not.toContainText('Split')
})

test('[SET-06][SET-07] keys in use, fixed keys and keys of the browser', async ({ studio: s, page }) => {
  await s.start('clip.mp4')
  await settings(s)
  const split = row(s, 'Split')
  const change = async (key: string) => {
    await s.button('Change Split', split).click()
    await page.keyboard.press(key)
  }
  await change('l')
  await expect(split).toContainText('L is used by "Lock or unlock".')
  await s.button('Cancel', split).click()
  await expect(split.locator('kbd')).toHaveText('B or Ctrl+B')
  await change('l')
  await s.button('Use it here', split).click()
  await expect(split.locator('kbd')).toHaveText('L')
  await expect(row(s, 'Lock or unlock')).toContainText('No key')
  // Its own key comes back only when the other command gives it up.
  await s.button('Reset Lock or unlock', row(s, 'Lock or unlock')).click()
  await expect(row(s, 'Lock or unlock')).toContainText('L is used by "Split".')
  await s.button('Use it here', row(s, 'Lock or unlock')).click()
  await expect(row(s, 'Lock or unlock').locator('kbd')).toHaveText('L')
  await expect(split).toContainText('No key')
  for (const [key, text] of [['Control+z', 'Ctrl+Z is used by "Undo".'], ['Delete', 'Delete is used by "Delete".'], ['Tab', 'Tab is used by "Go to the next control".']]) {
    await change(key)
    await expect(split).toContainText(text)
    await expect(s.button('Use it here', split)).toHaveCount(0)
    await s.button('Cancel', split).click()
  }
  // The keys of the browser itself never reach the page, so they are sent to it directly.
  for (const [key, shift] of [['t', false], ['n', true], ['w', false], ['Tab', false], ['Tab', true]] as const) {
    await s.button('Change Split', split).click()
    await page.evaluate(([name, held]) => document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: name, code: name === 'Tab' ? name : 'Key' + name.toUpperCase(), ctrlKey: true, shiftKey: held, bubbles: true, cancelable: true })), [key, shift] as const)
    await expect(split).toContainText('The browser keeps this shortcut for itself.')
    await s.button('Cancel', split).click()
  }
  for (const name of ['Undo', 'Redo', 'Cut', 'Copy', 'Paste', 'Select all', 'Delete', 'Close or cancel', 'Go to the next control', 'Open the item menu']) {
    await expect(row(s, name).locator('kbd')).toBeVisible()
    await expect(row(s, name).getByRole('button')).toHaveCount(0)
  }
})

test('[SET-08][SET-09] search finds commands, and all keys are reset after a question', async ({ studio: s, page }) => {
  await s.start('clip.mp4')
  await settings(s)
  const dialog = s.dialog('Settings')
  await dialog.getByLabel('Search shortcuts').fill('ripple')
  await expect(dialog.getByRole('listitem')).toHaveCount(2)
  await dialog.getByLabel('Search shortcuts').fill('ctrl+shift+b')
  await expect(dialog.getByRole('listitem')).toHaveCount(1)
  await dialog.getByLabel('Search shortcuts').fill('nothing like it')
  await expect(dialog).toContainText('No matching commands')
  await dialog.getByLabel('Search shortcuts').fill('')
  await s.button('Remove the key of Split', row(s, 'Split')).click()
  await s.button('Remove the key of Blade', row(s, 'Blade')).click()
  await s.button('Reset all shortcuts', dialog).click()
  await s.button('Cancel', dialog).click()
  expect(await stored(s)).toEqual({ split: '', blade: '' })
  await s.button('Reset all shortcuts', dialog).click()
  await s.button('Reset all', dialog).click()
  expect(await stored(s)).toEqual({})
  await expect(row(s, 'Blade').locator('kbd')).toHaveText('C')
  await page.keyboard.press('Escape')
})

test('[SET-10] damaged storage counts as the default, and blocked storage keeps a choice until the page closes', async ({ studio: s, page }) => {
  await page.addInitScript(() => {
    if (!sessionStorage.getItem('seen')) localStorage.setItem('mattcut-shortcuts', '{"split":7,"lock":"x","nonsense":"q"}')
    sessionStorage.setItem('seen', '1')
  })
  await s.start('clip.mp4')
  await s.seek(1)
  await page.keyboard.press('b')
  await expect(s.shots).toHaveCount(2)
  await expect(page.getByTitle(/\(X\)$/)).toBeVisible()
  await page.addInitScript(() => { Storage.prototype.setItem = Storage.prototype.getItem = () => { throw Error('blocked') } })
  await page.reload()
  await s.idle()
  await settings(s)
  await s.button('Change Split', row(s, 'Split')).click()
  await page.keyboard.press('x')
  await page.keyboard.press('Escape')
  await expect(page.getByTitle('Split at playhead (X)')).toBeVisible()
})

test('[SET-11] at 390 px the shortcuts can be changed, with the keyboard alone', async ({ studio: s, page }) => {
  await s.start('clip.mp4')
  await page.setViewportSize({ width: 390, height: 844 })
  await s.button('Settings').focus()
  await page.keyboard.press('Enter')
  const box = (await s.dialog('Settings').boundingBox())!
  expect(box.x >= 0 && box.x + box.width <= 390).toBe(true)
  const change = s.button('Change Blade', row(s, 'Blade'))
  await s.dialog('Settings').getByLabel('Search shortcuts').fill('blade')
  for (let i = 0; i < 6 && !(await change.evaluate((el) => el === document.activeElement)); i++) await page.keyboard.press('Tab')
  await expect(change).toBeFocused()
  await page.keyboard.press('Enter')
  await page.keyboard.press('Shift+K')
  await expect(row(s, 'Blade').locator('kbd')).toHaveText('Shift+K')
  await expect(change).toBeFocused()
})
