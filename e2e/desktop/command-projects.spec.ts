import type { TestInfo } from '@playwright/test'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { layers, openProject } from '../project'
import { expect, type Draft } from '../studio'
import type { DesktopStudio } from './app'
import { alive, commandPage, hidden, lines, Terminal, test } from './terminal'

test.setTimeout(120_000)

type EditorPage = { mattcutCommand: (message: { words?: string[]; project?: string | null; last?: boolean }) => Promise<unknown>; commands: number }
/** Runs a script in the hidden page, which stands beside the window. */
const inHidden = <T>(s: DesktopStudio, script: string) => s.app.evaluate(({ BrowserWindow }, [url, code]) =>
  BrowserWindow.getAllWindows().find((one) => one.webContents.getURL() === url)!.webContents.executeJavaScript(code), [commandPage, script]) as Promise<T>
/** Makes the next run in the hidden page wait in the middle, after it has the project. `letGo` ends that. */
async function holdRun(s: DesktopStudio) {
  await inHidden(s, `(() => {
    const { text } = Blob.prototype
    let reads = 0
    window.held = false
    window.letGo = new Promise((go) => { window.go = go })
    // The page looks at the steps before it asks the window and once more after that. Only then it opens the project.
    Blob.prototype.text = async function () {
      if (++reads === 3) {
        window.held = true
        await window.letGo
        Blob.prototype.text = text
      }
      return text.call(this)
    }
  })()`)
  return {
    held: () => expect.poll(() => inHidden(s, 'window.held')).toBe(true),
    letGo: () => inHidden(s, 'window.go()'),
  }
}
/** Makes every save in a page fail until `mend` is called. */
const breakSaves = `(() => {
  const { put } = IDBObjectStore.prototype
  IDBObjectStore.prototype.put = () => { throw new DOMException('Made up.', 'QuotaExceededError') }
  window.mend = () => { IDBObjectStore.prototype.put = put }
})()`
/** The whole record of a project, with the bytes of its files, as one text. */
const record = (s: DesktopStudio, id: string) => s.page.evaluate(async (id) => {
  const db = await new Promise<IDBDatabase>((ok) => { const r = indexedDB.open('mattcut-studio', 1); r.onsuccess = () => ok(r.result) })
  const value = await new Promise((ok) => { const r = db.transaction('projects').objectStore('projects').get(id); r.onsuccess = () => ok(r.result) })
  db.close()
  const digest = async (bytes: BufferSource) => [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))].join()
  const plain = async (one: unknown): Promise<unknown> => {
    if (one instanceof File) return [one.name, one.type, one.lastModified, one.size, await digest(await one.arrayBuffer())]
    if (one instanceof ArrayBuffer || ArrayBuffer.isView(one)) return [one.constructor.name, one.byteLength, await digest(one as ArrayBuffer)]
    if (Array.isArray(one)) return Promise.all(one.map(plain))
    if (one && typeof one === 'object') return Promise.all(Object.entries(one).map(async ([key, part]) => [key, await plain(part)]))
    return one === undefined ? 'undefined' : one
  }
  return JSON.stringify(await plain(value))
}, id)
/** Puts a changed copy of the record of the latest project beside it. */
const putOld = (s: DesktopStudio, id: string) => s.page.evaluate(async (id) => {
  const db = await new Promise<IDBDatabase>((ok) => { const r = indexedDB.open('mattcut-studio', 1); r.onsuccess = () => ok(r.result) })
  await new Promise<void>((ok) => {
    const store = db.transaction('projects', 'readwrite').objectStore('projects'), all = store.getAll()
    all.onsuccess = () => {
      const [{ formatVersion, tracks, magnet, follow, revision, ...old }] = all.result.sort((a, b) => b.updated - a.updated)
      store.put({ ...old, id, name: 'Old', updated: 1000 }).onsuccess = () => ok()
    }
  })
  db.close()
}, id)

/** A MattCut with its window. `One` has items on all tracks, and the empty project `Two` is open. */
async function withTwo(s: DesktopStudio, info: TestInfo) {
  const t = new Terminal(s.profile)
  await s.open()
  await openProject(s, info, layers())
  await rename(s, 'One')
  const one = (await s.draft('One')).id as string
  await s.click('Projects')
  await s.click('New project')
  await expect(s.shots).toHaveCount(0)
  await rename(s, 'Two')
  return { t, one, two: (await s.draft('Two')).id as string }
}
async function rename(s: DesktopStudio, name: string) {
  await s.click('Projects')
  await s.page.getByLabel('Project name').fill(name)
  await s.expectDraft((draft) => draft.name, name)
  await s.saved()
  await s.page.keyboard.press('Escape')
}
async function choose(s: DesktopStudio, name: string) {
  await s.click('Projects')
  await s.page.locator('.projects > .recent').first().getByRole('button', { name: new RegExp('^' + name) }).click()
}
const nameInWindow = async (s: DesktopStudio) => {
  await s.click('Projects')
  const name = await s.page.getByLabel('Project name').inputValue()
  await s.page.keyboard.press('Escape')
  return name
}
const ok = (answer: { code: number }) => expect(answer).toMatchObject({ code: 0 })
const place = (id: string) => (draft: Draft) => draft.overlays.find((item: Draft) => item.id === id)?.start

test('[CLI-12] projects are made, listed, changed, taken back and deleted without a window', async ({ terminal: t }) => {
  const none = await t.run(['projects'])
  expect([none.code, lines(none.stdout)]).toEqual([0, 'There are no projects.\n'])
  const { project: { id }, result } = await t.ask('project', 'new', 'Summer trip', '--ratio', '9:16')
  expect(result).toEqual({ changed: true, ids: [id] })
  const text = await t.run(['projects'])
  expect(lines(text.stdout)).toMatch(new RegExp(`^${id.slice(0, 8)}  Summer trip  \\d{4}-\\d\\d-\\d\\d \\d\\d:\\d\\d\n$`))
  ok(await t.ask('project', 'set', '--fps', '25', '--project', 'Summer trip'))
  const fps = async () => (await t.ask('state', '--project', id.slice(0, 8))).result.fps
  expect(await fps()).toBe(25)
  ok(await t.ask('undo', '--project', id))
  expect(await fps()).toBe(30)
  ok(await t.ask('redo', '--project', id))
  expect(await fps()).toBe(25)
  const copy = await t.ask('project', 'duplicate', '--project', id)
  expect((await t.ask('state', '--project', 'Summer trip copy')).result).toMatchObject({ id: copy.project.id, fps: 25, ratio: '9:16' })
  ok(await t.ask('project', 'delete', '--project', id))
  const listed = async (...more: string[]) => (await t.ask('projects', ...more)).result.projects.map((one: { id: string }) => one.id)
  expect([await listed(), await listed('--deleted')]).toEqual([[copy.project.id], [id]])
  ok(await t.ask('project', 'undelete', '--project', id))
  expect((await listed()).sort()).toEqual([id, copy.project.id].sort())
  ok(await t.ask('project', 'delete', '--project', id))
  const refused = await t.ask('project', 'delete', '--project', id, '--for-good')
  expect([refused.code, refused.message]).toEqual([2, 'Deleting for good cannot be undone. Add --yes to do it.'])
  ok(await t.ask('project', 'delete', '--project', id, '--for-good', '--yes'))
  expect([await listed(), await listed('--deleted')]).toEqual([[copy.project.id], []])
  expect(t.state()).toMatchObject({ windows: [hidden], fetches: 0 })
})

test('[CLI-13] state changes no byte of the record, and an original from before an update stays too', async ({ app: s }, info) => {
  const { t, one } = await withTwo(s, info), before = await record(s, one)
  const state = await t.ask('state', '--project', one)
  expect(state.result).toMatchObject({ id: one, name: 'One', duration: 10 })
  expect((await t.run(['state', '--project', 'One'])).code).toBe(0)
  expect(await record(s, one)).toBe(before)

  await choose(s, 'One')
  await s.saved()
  await putOld(s, 'old-1')
  const old = await record(s, 'old-1')
  expect((await t.ask('state', '--project', 'old-1')).project).toEqual({ id: 'old-1', name: 'Old' })
  // The sample from the first start is one of them.
  expect((await t.ask('projects')).result.projects.map(({ name }: Draft) => name)).toEqual(['One', 'Two', 'Teton Sunrise', 'Old'])
  const changed = await t.ask('split', '--all', '--at', '1', '--project', 'old-1'), { id } = changed.project
  expect(changed.notes).toContain(`The project is from an older version, so a copy was made. Its id is ${id}.`)
  const again = await t.ask('state', '--project', 'old-1')
  expect([again.code, again.message, again.hint]).toEqual([1, 'This is the original from before an update, which stays as it is.', id])
  ok(await t.ask('undo', '--project', id))
  expect(await record(s, 'old-1')).toBe(old)
})

test('[CLI-14] a change by command shows at once in the window as one step', async ({ app: s }, info) => {
  const { t, one } = await withTwo(s, info)
  await choose(s, 'One')
  await expect(s.shots).toHaveCount(3)
  const { result, revision } = await t.ask('split', '--item', 'm1', '--at', '1', '--project', 'current')
  expect(result.ids).toHaveLength(1)
  await expect(s.shots).toHaveCount(4)
  expect((await s.draft('One')).revision).toBe(revision)
  await s.page.getByTitle('Undo (Ctrl+Z)').click()
  await expect(s.shots).toHaveCount(3)
  ok(await t.ask('redo', '--project', one.slice(0, 8)))
  await expect(s.shots).toHaveCount(4)
  expect((await t.ask('projects')).result.projects.map(({ name, open }: Draft) => [name, open])).toEqual([['One', true], ['Two', false], ['Teton Sunrise', false]])
  const refused = await t.ask('project', 'delete', '--project', 'One')
  expect([refused.code, refused.message]).toEqual([1, 'This project is open in the window. Open another one there first.'])
})

test('[CLI-15] a command waits for a drag, and gives up after 5 seconds', async ({ app: s }, info) => {
  const { t } = await withTwo(s, info)
  await choose(s, 'One')
  await s.item('o-late').scrollIntoViewIfNeeded()
  await s.page.evaluate(() => {
    const editor = window as unknown as EditorPage, { mattcutCommand } = editor
    editor.commands = 0
    editor.mattcutCommand = (message) => {
      if (message.words) editor.commands++
      return mattcutCommand(message)
    }
  })
  const arrived = (count: number) => expect.poll(() => s.page.evaluate(() => (window as unknown as EditorPage).commands)).toBe(count)
  const start = place('o-late')(await s.draft('One')), box = (await s.item('o-late').boundingBox())!
  await s.page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
  await s.page.mouse.down()
  await s.page.mouse.move(box.x + box.width / 2 + 40, box.y + box.height / 2, { steps: 4 })
  const refused = await t.ask('split', '--item', 'm1', '--at', '1', '--project', 'current')
  expect([refused.code, refused.message]).toEqual([4, 'MattCut is busy in the window. Try again in a moment.'])
  await expect(s.shots).toHaveCount(3)
  const waiting = t.ask('split', '--item', 'm1', '--at', '1', '--project', 'current')
  await arrived(2)
  await s.page.mouse.up()
  ok(await waiting)
  await expect(s.shots).toHaveCount(4)
  expect(place('o-late')(await s.draft('One'))).toBeGreaterThan(start)
})

test('[CLI-16] the window gets a project from a running command, with both changes, and gives it back', async ({ app: s }, info) => {
  const { t, one } = await withTwo(s, info)
  ok(await t.ask('project', 'set', '--fps', '25', '--project', one))
  const gate = await holdRun(s), steps = JSON.stringify([{ command: 'split', item: 'm1', at: 1 }])
  const running = t.run(['run', '-', '--project', one], { input: steps })
  await gate.held()
  await choose(s, 'One')
  await expect(s.page.locator('.wait')).toHaveText('Waiting for a command to finish…')
  await gate.letGo()
  expect((await running).code).toBe(0)
  await s.idle()
  await expect(s.shots).toHaveCount(4)
  await s.saved()
  expect(await s.draft('One')).toMatchObject({ fps: 25, segments: { length: 4 } })
  const first = await t.ask('undo', '--project', one)
  expect([first.code, first.message]).toEqual([1, 'Nothing to undo.'])

  // And back, right after an edit of the person.
  await s.item('m2').click()
  await s.page.keyboard.press('Delete')
  await expect(s.shots).toHaveCount(3)
  await choose(s, 'Two')
  await expect(s.shots).toHaveCount(0)
  ok(await t.ask('split', '--item', 'm3', '--at', '5', '--project', one))
  const { result } = await t.ask('state', '--project', one)
  const main = result.tracks.find(({ kind }: Draft) => kind === 'main').items
  expect([main.length, main.some(({ id }: Draft) => id === 'm2')]).toEqual([4, false])
  await choose(s, 'One')
  await expect(s.shots).toHaveCount(4)
})

test('[CLI-17] after 30 seconds the window keeps its project, and at the start it opens an empty one', async ({ app: s }, info) => {
  const { t, one } = await withTwo(s, info)
  ok(await t.ask('project', 'set', '--fps', '25', '--project', one))
  const gate = await holdRun(s)
  const running = t.run(['run', '-', '--project', one], { input: JSON.stringify([{ command: 'split', item: 'm1', at: 1 }]) })
  await gate.held()
  await choose(s, 'One')
  const late = 'A command is still working on this project. Try again in a moment.'
  await expect(s.notice).toContainText(late, { timeout: 40_000 })
  await s.page.keyboard.press('Escape')
  expect(await nameInWindow(s)).toBe('Two')
  // The command made One the last project, so MattCut wants it at the start.
  await s.page.reload()
  await expect(s.notice).toContainText(late, { timeout: 45_000 })
  await expect(s.shots).toHaveCount(0)
  expect(['One', 'Two']).not.toContain(await nameInWindow(s))
  await gate.letGo()
  expect((await running).code).toBe(0)
  expect((await t.ask('state', '--project', one)).result.fps).toBe(25)
})

test('[CLI-18] a click at the same moment as a command never undoes it', async ({ app: s }, info) => {
  const { t } = await withTwo(s, info)
  await choose(s, 'One')
  await expect(s.shots).toHaveCount(3)
  // In one task: the command changes the project, and the button still belongs to the picture before.
  await s.page.evaluate(async () => {
    const running = (window as unknown as EditorPage).mattcutCommand({ words: ['split', '--item', 'm1', '--at', '1', '--project', 'current'], project: null, last: true })
    document.querySelector<HTMLButtonElement>('[data-item="m3"] > button')!.click()
    await running
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Delete', code: 'Delete', bubbles: true }))
  })
  await s.saved()
  const { result } = await t.ask('state', '--project', 'current')
  const main = result.tracks.find(({ kind }: Draft) => kind === 'main').items
  expect(main.filter(({ id }: Draft) => id !== 'm3')).toHaveLength(3)
})

test('[CLI-19] two commands on one project at the same time are both there', async ({ terminal: t }) => {
  const { project: { id } } = await t.ask('project', 'new', 'Both')
  const both = await Promise.all([t.ask('project', 'set', '--fps', '25', '--project', id), t.ask('project', 'set', '--ratio', '1:1', '--project', id)])
  both.forEach(ok)
  expect(both.map(({ revision }) => revision).sort()).toEqual([1, 2])
  expect((await t.ask('state', '--project', id)).result).toMatchObject({ fps: 25, ratio: '1:1', revision: 2 })
})

test('[CLI-20] after MattCut was killed between two commands the project is as it was saved', async ({ terminal: t }) => {
  const { project: { id } } = await t.ask('project', 'new', 'Kept')
  const { revision } = await t.ask('project', 'set', '--fps', '25', '--project', id), { pid } = t.channel()
  process.kill(pid)
  await expect.poll(() => alive(pid)).toBe(false)
  expect((await t.ask('state', '--project', id)).result).toMatchObject({ fps: 25, revision })
  expect((await t.ask('undo', '--project', id)).message).toBe('Nothing to undo.')
})

test('[CLI-21] project open shows the window with that project, and leaves the others alone', async ({ terminal: t }) => {
  const { project: first } = await t.ask('project', 'new', 'First'), { project: second } = await t.ask('project', 'new', 'Second')
  const updated = async (id: string) => (await t.ask('projects')).result.projects.find((one: Draft) => one.id === id).updated
  const before = await updated(second.id), without = await t.ask('undo', '--project', 'current')
  expect([without.code, without.message, without.hint]).toEqual([3, 'No project is open in a window.', 'Use mattcut projects to find one.'])
  const opened = await t.run(['project', 'open', '--project', 'First'])
  expect([opened.code, lines(opened.stdout)]).toEqual([0, 'The project is open in the window.\n'])
  const visible = () => t.state().windows.filter((one) => one.visible).map(({ url }) => url)
  await expect.poll(visible).toEqual(['mattcut://app/mattcut/'])
  expect((await t.ask('state', '--project', 'current')).project).toEqual(first)
  expect(await updated(second.id)).toBe(before)
  const { result } = await t.ask('project', 'open', '--project', second.id)
  expect(result).toEqual({ changed: false, ids: [] })
  expect((await t.ask('state', '--project', 'current')).project).toEqual(second)
  expect(visible()).toHaveLength(1)
  const { pid } = t.channel()
  writeFileSync(join(t.profile, 'close-window'), '')
  await expect.poll(() => alive(pid)).toBe(false)
})

test('[CLI-22] a wrong project or revision is told with the way on', async ({ terminal: t }) => {
  const same = [(await t.ask('project', 'new', 'Same')).project.id, (await t.ask('project', 'new', 'Same')).project.id]
  const twice = await t.ask('state', '--project', 'Same')
  expect([twice.code, twice.message, twice.hint!.split(', ').sort()]).toEqual([2, 'Several projects are named "Same".', same.sort()])
  const none = await t.ask('state', '--project', 'Other')
  expect([none.code, none.message, none.hint]).toEqual([3, 'There is no project "Other".', 'Use mattcut projects to see them.'])
  const old = await t.ask('project', 'rename', 'X', '--project', same[0], '--if-revision', '7')
  expect([old.code, old.message, old.hint]).toEqual([4, 'The project is at revision 0, not 7, so nothing was changed.', 'Read state again.'])
  ok(await t.ask('project', 'rename', 'X', '--project', same[0], '--if-revision', '0'))
})

test('[CLI-23] when the last save fails the project stays where it is, with its changes', async ({ app: s }, info) => {
  const { t, one } = await withTwo(s, info)
  ok(await t.ask('state', '--project', one))
  await inHidden(s, breakSaves)
  const unsaved = await t.ask('project', 'set', '--fps', '25', '--project', one)
  expect([unsaved.code, unsaved.message]).toEqual([5, 'The change was made, but it could not be saved. Made up.'])
  await choose(s, 'One')
  await expect(s.notice).toContainText('Made up.')
  await s.page.keyboard.press('Escape')
  expect(await nameInWindow(s)).toBe('Two')
  await inHidden(s, 'window.mend()')
  await s.page.evaluate(breakSaves)
  await s.click('Projects')
  await s.page.getByLabel('Project name').fill('Two by hand')
  await s.page.keyboard.press('Escape')
  await choose(s, 'One')
  await expect(s.notice).toContainText('Unsaved · check storage')
  await s.page.keyboard.press('Escape')
  expect(await nameInWindow(s)).toBe('Two by hand')
  await s.page.evaluate('window.mend()')
  await choose(s, 'One')
  await expect(s.shots).toHaveCount(3)
  await s.saved()
  expect([(await s.draft('One')).fps, (await s.draft('Two by hand'))?.name]).toEqual([25, 'Two by hand'])
})

test('[CLI-24] an unexpected error of one command does not end another', async ({ app: s }, info) => {
  const { t, one } = await withTwo(s, info)
  const { project: other } = await t.ask('project', 'new', 'Other')
  const gate = await holdRun(s)
  const running = t.run(['run', '-', '--project', one], { input: JSON.stringify([{ command: 'split', item: 'm1', at: 1 }]) })
  await gate.held()
  await inHidden(s, `(() => {
    const { request } = LockManager.prototype
    LockManager.prototype.request = function () {
      LockManager.prototype.request = request
      throw Error('Made up.')
    }
  })()`)
  const faulty = await t.ask('state', '--project', other.id)
  expect([faulty.code, faulty.message]).toEqual([1, 'Made up.'])
  await gate.letGo()
  expect((await running).code).toBe(0)
  ok(await t.ask('undo', '--project', one))
})

test('[CLI-25] deleting a project in the window waits for its command and leaves nothing open', async ({ app: s }, info) => {
  const { t, one } = await withTwo(s, info)
  ok(await t.ask('project', 'set', '--fps', '25', '--project', one))
  await s.click('Projects')
  await s.button('Delete One').click()
  await expect(s.button('Delete One')).toHaveCount(0)
  expect((await t.ask('undo', '--project', one)).code).toBe(3)
  ok(await t.ask('project', 'undelete', '--project', one))
  expect((await t.ask('state', '--project', one)).result.fps).toBe(25)
})

/**
 * Opens `One` and changes it while the store of the projects is full. It has room again once a project was removed for good.
 * With `everywhere` the list of deleted projects is full too, and only `makeRoom` ends that.
 */
async function fillStore(s: DesktopStudio, info: TestInfo, everywhere = false) {
  await withTwo(s, info)
  await s.click('Projects')
  await s.click('New project')
  await rename(s, 'Three')
  await choose(s, 'One')
  await expect(s.shots).toHaveCount(3)
  await s.saved()
  await s.page.evaluate((everywhere) => {
    const proto = IDBObjectStore.prototype, { put, delete: remove } = proto
    const makeRoom = () => { Object.assign(proto, { put, delete: remove }) }
    Object.assign(window, { makeRoom })
    proto.put = function (...args) {
      if (this.name === 'projects' || (everywhere && this.name === 'deleted')) throw new DOMException('Full', 'QuotaExceededError')
      return put.apply(this, args)
    }
    proto.delete = function (...args) {
      if (this.name === 'projects' && !everywhere) makeRoom()
      return remove.apply(this, args)
    }
  }, everywhere)
  await s.item('m2').click()
  await s.page.keyboard.press('Delete')
  await expect(s.shots).toHaveCount(2)
  await expect(s.page.locator('.saved')).toHaveText('Unsaved · check storage')
  expect((await s.draft('One')).segments).toHaveLength(3)
}
/** Space is made outside MattCut, which does not learn about it. */
const makeRoom = (s: DesktopStudio) => s.page.evaluate(() => (window as unknown as { makeRoom: () => void }).makeRoom())
/** `Three` does not open, because the last change of `One` cannot be saved. */
async function refuseOpening(s: DesktopStudio) {
  await choose(s, 'Three')
  await expect(s.notice).toContainText('Unsaved · check storage')
  await s.page.keyboard.press('Escape')
  expect(await nameInWindow(s)).toBe('One')
  await expect(s.shots).toHaveCount(2)
}
/** `Two` stays in the list. Leaves the dialog open. */
async function refuseDelete(s: DesktopStudio) {
  await s.click('Projects')
  await s.button('Delete Two').click()
  await expect(s.page.locator('.projects > [role=status]')).toHaveText('There is not enough free space for this.')
  // The buttons work again once the list was read anew.
  await expect(s.button('Delete Two')).toBeEnabled()
  await expect(s.page.locator('details.deleted')).toHaveCount(0)
}
/** The description at the start of a .mattcut file. */
const manifest = (file: Buffer): Draft => JSON.parse(file.subarray(12, 12 + file.readUInt32BE(8)).toString())

test('[CLI-26] with full storage a person reads why, saves a file, makes room and goes on', async ({ app: s }, info) => {
  await fillStore(s, info)
  await choose(s, 'Three')
  await expect(s.notice).toContainText('Unsaved · check storage')
  await s.page.keyboard.press('Escape')
  await expect(s.shots).toHaveCount(2)
  await expect(s.page.locator('.saved')).toHaveText('Unsaved · check storage')

  await s.click('Projects')
  const { path } = await s.download(() => s.click('Save file'))
  expect(manifest(readFileSync(path)).scene.segments.map(({ id }: Draft) => id)).toEqual(['m1', 'm3'])
  await s.idle()

  const trash = s.page.locator('details.deleted')
  await s.button('Delete Two').click()
  await trash.locator('summary').click()
  await s.button('Delete Two forever').click()
  await s.button('Delete forever', trash.getByRole('alert')).click()
  await expect(trash).toHaveCount(0)
  await s.page.keyboard.press('Escape')
  await choose(s, 'Three')
  await expect(s.shots).toHaveCount(0)
  expect(await nameInWindow(s)).toBe('Three')
  expect((await s.draft('One')).segments.map(({ id }: Draft) => id)).toEqual(['m1', 'm3'])
})

test('[CLI-27] with full storage and a refused delete a person saves a file and closes the window', async ({ app: s }, info) => {
  await fillStore(s, info, true)
  await refuseOpening(s)
  await refuseDelete(s)
  const { path } = await s.download(() => s.click('Save file'))
  expect(manifest(readFileSync(path)).scene.segments.map(({ id }: Draft) => id)).toEqual(['m1', 'm3'])
  await s.idle()
  const closed = s.app.waitForEvent('close')
  await s.menu('Window', 'Close').catch(() => {})
  await closed
})

test('[CLI-29] once there is room again the last change is saved without a restart', async ({ app: s }, info) => {
  await fillStore(s, info, true)
  await refuseOpening(s)
  await refuseDelete(s)
  await s.page.keyboard.press('Escape')
  await makeRoom(s)
  await choose(s, 'Three')
  await expect(s.shots).toHaveCount(0)
  expect(await nameInWindow(s)).toBe('Three')
  expect((await s.draft('One')).segments.map(({ id }: Draft) => id)).toEqual(['m1', 'm3'])
  await s.click('Projects')
  await expect(s.button('Delete Two')).toBeVisible()
  await expect(s.page.locator('details.deleted')).toHaveCount(0)
})

test('[CLI-28] a change by command is not lost to the drafts folder, and reaches it with the next opening', async ({ app: s }, info) => {
  const { t, one } = await withTwo(s, info)
  // As in the tests of the drafts folder: the private file system of the page stands for the folder.
  await s.page.evaluate(() => {
    Object.assign(window, { showDirectoryPicker: async () => (await navigator.storage.getDirectory()).getDirectoryHandle('Drafts', { create: true }) })
  })
  const files = () => s.page.evaluate(async () => {
    const folder = await (await navigator.storage.getDirectory()).getDirectoryHandle('Drafts'), found: { fps: number; name: string; shots: number }[] = []
    for await (const handle of (folder as unknown as { values: () => AsyncIterable<FileSystemFileHandle> }).values()) {
      const bytes = await handle.getFile().then((file) => file.arrayBuffer()).catch((error: DOMException) => {
        // MattCut replaces the file at the moment.
        if (!['NotFoundError', 'NotReadableError'].includes(error.name)) throw error
      })
      if (!bytes) return undefined
      // A file that is just being made is still empty.
      if (!bytes.byteLength) continue
      const { scene } = JSON.parse(new TextDecoder().decode(bytes.slice(12, 12 + new DataView(bytes).getUint32(8))))
      found.push({ fps: scene.fps ?? 30, name: scene.name, shots: scene.segments.length })
    }
    return found.filter(({ name }) => name === 'One')
  })
  await choose(s, 'One')
  await s.click('Projects')
  await s.click('Choose drafts folder')
  await expect(s.page.locator('.draft-folder-path')).toContainText('Connected')
  await s.page.keyboard.press('Escape')
  await s.item('m2').click()
  await s.page.keyboard.press('Delete')
  await expect.poll(files).toEqual([{ fps: 30, name: 'One', shots: 2 }])
  await choose(s, 'Two')
  await expect(s.shots).toHaveCount(0)
  const { notes } = await t.ask('project', 'set', '--fps', '25', '--project', one)
  expect(notes).toEqual(['The drafts folder is updated when the project is next opened in the MattCut window.'])
  expect(await files()).toEqual([{ fps: 30, name: 'One', shots: 2 }])
  await choose(s, 'One')
  await expect(s.shots).toHaveCount(2)
  await expect.poll(files).toEqual([{ fps: 25, name: 'One', shots: 2 }])
  expect((await t.ask('state', '--project', 'current')).result.fps).toBe(25)
})
