import type { Page } from '@playwright/test'
import { cue, layers, openProject, shot, small, tone } from '../project'
import { test, expect, Studio, type Draft } from '../studio'

/** Every command that changes items, with the keys or the pointer. */
type Kind = 'shot' | 'overlay' | 'title' | 'caption' | 'sound'
type Command = { act: (s: Studio, id: string) => Promise<unknown>; not?: Kind[] }
const press = (key: string) => (s: Studio) => s.page.keyboard.press(key)
const move = (dx: number, dy = 0) => async (s: Studio, id: string) => {
  await s.item(id).scrollIntoViewIfNeeded()
  await s.drag(s.item(id), dx, dy, { x: 25, y: 9 })
}
const edge = (side: 'start' | 'end', dx: number) => async (s: Studio, id: string) => {
  await s.item(id).scrollIntoViewIfNeeded()
  const box = (await s.item(id).boundingBox())!
  const x = side === 'start' ? box.x + 3 : box.x + box.width - 3, y = box.y + box.height / 2
  await s.page.mouse.move(x, y)
  await s.page.mouse.down()
  await s.page.mouse.move(x + dx, y, { steps: 4 })
  await s.page.mouse.up()
}
const commands: Record<string, Command> = {
  Delete: { act: press('Delete') },
  Cut: { act: press('Control+x') },
  Paste: { act: press('Control+v') },
  Duplicate: { act: press('Control+d') },
  Disable: { act: press('v') },
  Split: { act: press('b') },
  'Split with Ctrl': { act: press('Control+b') },
  'Split all': { act: press('Control+Shift+B') },
  'Freeze frame': { act: async (s) => { await s.page.keyboard.press('Shift+F'); await s.idle() } },
  'Trim start': { act: press('[') },
  'Trim end': { act: press(']') },
  'Ripple trim start': { act: press('q') },
  'Ripple trim end': { act: press('w') },
  // With the magnet on, shots do not move freely. The title and the caption start at 0.
  'Nudge back': { act: press(','), not: ['shot', 'title', 'caption'] },
  'Nudge on': { act: press('.'), not: ['shot'] },
  'Jump on': { act: press('Shift+>'), not: ['shot'] },
  'Track up': { act: press('Alt+Shift+ArrowUp') },
  'Track down': { act: press('Alt+Shift+ArrowDown'), not: ['shot'] },
  Group: { act: async (s, id) => {
    await s.item(id === 'm2' ? 'm3' : 'm2').click({ modifiers: ['Control'], position: { x: 30, y: 8 } })
    await s.page.keyboard.press('Control+g')
  } },
  'Paste attributes': { act: async (s) => {
    await s.page.keyboard.press('Control+Alt+v')
    const apply = s.button('Apply', s.dialog('Paste attributes'))
    if (await apply.isVisible()) await apply.click()
  } },
  Drag: { act: (s, id) => move(id === 'm1' ? 700 : 90)(s, id) },
  'Drag to the next row': { act: (s, id) => move(0, id === 's1' ? 30 : -24)(s, id) },
  'Start edge': { act: edge('start', 30) },
  'End edge': { act: edge('end', -30) },
  'Blade': { act: async (s, id) => {
    await s.page.keyboard.press('c')
    await s.item(id).click({ position: { x: 60, y: 8 } })
    await s.page.keyboard.press('a')
  } },
  'Blade through all': { act: async (s, id) => {
    await s.page.keyboard.press('c')
    await s.item(id).click({ position: { x: 60, y: 8 }, modifiers: ['Shift'] })
    await s.page.keyboard.press('a')
  } },
}
/** What the commands work on, all of it under the playhead at 1.5 s, and where attributes come from. */
const target: Record<Kind, [string, string]> = {
  shot: ['m1', 'm2'], overlay: ['o-low', 'o-top'], title: ['Low title', 'Top title'], caption: ['First caption', 'Upper caption'], sound: ['s1', 's3'],
}
const every = (d: Draft): Draft[] => [...d.segments, ...d.overlays, ...d.texts, ...d.audio]
/** The whole saved project without its time stamp, playhead and revision. */
const whole = ({ updated, activeSequence, revision, ...d }: Draft) => d

const looks = (more: (id: string) => Draft, tracks: Draft = {}) => layers({
  tracks: ['o1', 'o2', 'c1', 'c2', 't1', 't2', 'a1', 'a2'].map((id) =>
    ({ id, kind: { o: 'overlay', c: 'caption', t: 'title', a: 'audio' }[id[0]], ...tracks })),
  follow: { text: true, audio: true, overlay: true },
  segments: [shot('m1', 'clip', 0, 3, more('m1')), shot('m2', 'quad', 3, 6, { visual: { hue: 40 }, ...more('m2') }), shot('m3', 'brown', 6, 10, more('m3'))],
  overlays: [
    shot('o-low', 'quad', 0.5, 2.5, { track: 'o1', ...small(-0.3, -0.3), ...more('o-low') }), shot('o-late', 'brown', 5, 7, { track: 'o1', ...more('o-late') }),
    shot('o-top', 'brown', 1, 4, { track: 'o2', ...small(0.3, -0.3) }),
  ],
  texts: [
    cue('First caption', 'caption', 0, 2, { track: 'c1', ...more('First caption') }), cue('Second caption', 'caption', 3, 5, { track: 'c1', ...more('Second caption') }),
    cue('Upper caption', 'caption', 1, 3, { track: 'c2', color: '#ff0000' }),
    cue('Low title', 'title', 0, 3, { track: 't1', ...more('Low title') }), cue('Late title', 'title', 5, 8, { track: 't1', ...more('Late title') }),
    cue('Top title', 'title', 2, 5, { track: 't2', color: '#ff0000' }),
  ],
  audio: [
    tone('s1', 0.5, 2.5, { track: 'a1', ...more('s1') }), tone('s2', 4, 6, { track: 'a1', ...more('s2') }), tone('s3', 1, 3, { track: 'a2', mix: { volume: 0.4 } }),
  ],
})
async function pick(s: Studio, id: string) {
  await s.item(id).scrollIntoViewIfNeeded()
  await s.item(id).click({ position: { x: 25, y: 9 } })
  await s.seek(1.5)
}
async function prepare(s: Studio, info: Parameters<typeof openProject>[1], data: Buffer, kind: Kind) {
  await s.open()
  await openProject(s, info, data)
  await s.page.getByTitle('Snap to cuts, beats and markers').click()
  const [id, source] = target[kind]
  await pick(s, id)
  await s.page.keyboard.press('Control+c')
  await s.item(source).scrollIntoViewIfNeeded()
  await s.item(source).click({ position: { x: 25, y: 9 } })
  await s.page.keyboard.press('Control+Alt+c')
  await s.saved()
  return id
}
const settled = async (page: Page, s: Studio) => {
  await page.waitForTimeout(120)
  await s.idle()
  await s.saved()
}

for (const kind of Object.keys(target) as Kind[]) {
  test(`[UND-01] one undo and one redo return exactly the project, for every command on a ${kind}`, async ({ studio: s, page }, info) => {
    test.slow()
    const id = await prepare(s, info, looks(() => ({})), kind)
    const before = whole(await s.draft())
    const wrong: string[] = []
    for (const [name, { act, not }] of Object.entries(commands)) {
      if (not?.includes(kind)) continue
      await pick(s, id)
      await act(s, id)
      await settled(page, s)
      const after = whole(await s.draft())
      if (JSON.stringify(after) === JSON.stringify(before)) {
        wrong.push(name + ' changed nothing')
        continue
      }
      await page.keyboard.press('Control+z')
      await settled(page, s)
      expect.soft(whole(await s.draft()), name + ', undone').toEqual(before)
      await page.keyboard.press('Control+y')
      await settled(page, s)
      expect.soft(whole(await s.draft()), name + ', repeated').toEqual(after)
      await page.keyboard.press('Control+z')
      await settled(page, s)
    }
    expect(wrong).toEqual([])
  })

  for (const [what, more, tracks] of [
    ['a locked item', (id: string) => (id === target[kind][0] ? { locked: true } : {}), {}],
    ['items on locked tracks', () => ({}), { locked: true }],
    ['locked items after the changed one', (id: string) => (/2|late/i.test(id) || id === 'Second caption' ? { locked: true } : {}), {}],
  ] as const)
    test(`[LCK-01] no command on a ${kind} changes ${what}`, async ({ studio: s, page }, info) => {
      test.slow()
      const id = await prepare(s, info, looks(more, tracks), kind)
      const all = 'locked' in tracks
      if (all) {
        await s.track('Video').getByRole('button', { name: 'Lock track' }).click()
        await settled(page, s)
      }
      const fixed = (d: Draft) => every(d).filter((item) => (all ? /^([oct]1|a1|[octa]2)$/.test(item.track ?? '') || !item.track : item.locked))
      const start = whole(await s.draft()), before = fixed(start)
      expect(before.length).toBeGreaterThan(0)
      for (const [name, { act }] of Object.entries(commands)) {
        await pick(s, id)
        await act(s, id)
        await settled(page, s)
        const now = whole(await s.draft())
        expect.soft(fixed(now), name).toEqual(before)
        if (JSON.stringify(now) === JSON.stringify(start)) continue
        await page.keyboard.press('Control+z')
        await settled(page, s)
        expect.soft(whole(await s.draft()), name + ', undone').toEqual(start)
      }
    })
}

/** Runs every entry of the menu on an overlay. `choose` opens the menu and picks one. */
async function everyEntry(s: Studio, info: Parameters<typeof openProject>[1], select: (id: string) => Promise<unknown>, choose: (name: string) => Promise<unknown>, apply: () => Promise<unknown>) {
  const { page } = s
  await s.open()
  await openProject(s, info, looks(() => ({})))
  await select('o-top')
  await choose('Copy attributes')
  await select('o-low')
  await choose('Copy')
  await s.saved()
  const before = whole(await s.draft())
  const run = async (name: string, act: () => Promise<unknown> = async () => {}) => {
    await choose(name)
    await act()
    await settled(page, s)
    expect.soft(whole(await s.draft()), name).not.toEqual(before)
    await page.keyboard.press('Control+z')
    await settled(page, s)
    expect.soft(whole(await s.draft()), name + ', undone').toEqual(before)
  }
  for (const name of ['Split', 'Split all tracks', 'Freeze frame', 'Cut', 'Paste', 'Duplicate', 'Disable', 'Lock', 'Hide track', 'Mute track', 'Lock track', 'Delete']) {
    await select('o-low')
    await run(name)
  }
  await select('o-low')
  await run('Paste attributes', apply)
  for (const name of ['Select everything after the playhead', 'Select all']) {
    await select('o-low')
    await choose(name)
    await expect.poll(() => page.locator('[data-item].selected').count(), name).toBeGreaterThan(1)
  }
  await run('Group')
}
const entry = (page: Page, name: string) => page.getByRole('menu', { name: 'Selected items' }).locator('button').filter({ hasText: RegExp(`^${name}(Ctrl|Shift|Delete|[A-Z]$|$)`) })

test('[MNU-01] every command and the attributes dialog work with the keyboard alone', async ({ studio: s, page }, info) => {
  test.slow()
  await everyEntry(s, info, async (id) => {
    await s.item(id).focus()
    await page.keyboard.press('Enter')
    for (let i = 0; i < 6; i++) await page.keyboard.press('Alt+ArrowRight')
  }, async (name) => {
    await page.keyboard.press('Shift+F10')
    await expect(entry(page, name)).toBeEnabled()
    for (let i = 0; i < 25 && !(await entry(page, name).evaluate((el) => el === document.activeElement)); i++) await page.keyboard.press('ArrowDown')
    await expect(entry(page, name)).toBeFocused()
    await page.keyboard.press('Enter')
  }, async () => {
    const apply = s.button('Apply', s.dialog('Paste attributes'))
    for (let i = 0; i < 12 && !(await apply.evaluate((el) => el === document.activeElement)); i++) await page.keyboard.press('Tab')
    await expect(apply).toBeFocused()
    await page.keyboard.press('Enter')
  })
})

test('[MNU-02] every command and the attributes dialog can be reached by touch at 390 px', async ({ browser, baseURL }, info) => {
  test.slow()
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, baseURL, serviceWorkers: 'block' })
  const s = new Studio(await context.newPage()), { page } = s
  await everyEntry(s, info, async (id) => {
    await s.item(id).scrollIntoViewIfNeeded()
    await s.item(id).tap()
  }, async (name) => {
    await page.getByTitle('More').tap()
    await entry(page, name).tap()
  }, async () => {
    const box = (await s.dialog('Paste attributes').boundingBox())!
    expect(box.x >= 0 && box.x + box.width <= 390 && box.y >= 0 && box.y + box.height <= 844).toBe(true)
    await s.button('Apply', s.dialog('Paste attributes')).tap()
  })
  await context.close()
})

test('[HLP-01] Help lists the shortcuts of the timeline', async ({ studio: s, page }) => {
  await s.start('quad.png')
  await page.getByTitle('Keyboard shortcuts and help').click()
  for (const line of ['Split all tracksCtrl+Shift+B', 'Select toolA', 'BladeC', 'Ripple trim startQ', 'Ripple trim endW', 'Disable or enableV', 'Preview under pointerS', 'Copy attributesCtrl+Alt+C', 'Paste attributesCtrl+Alt+V'])
    await expect(s.dialog('Editor help')).toContainText(line)
})
