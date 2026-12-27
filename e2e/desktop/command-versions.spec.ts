import { _electron, type TestInfo } from '@playwright/test'
import { randomBytes } from 'node:crypto'
import { mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { earlierApp, root } from '../paths'
import { layers, openProject } from '../project'
import { expect, fixture, type Draft } from '../studio'
import { DesktopStudio, electronPath } from './app'
import { alive, choose, inHidden, lines, record, rename, Terminal, test } from './terminal'

test.setTimeout(180_000)

const ok = <T extends { code: number }>(answer: T) => {
  expect(answer).toMatchObject({ code: 0 })
  return answer
}
const versions = async (t: Terminal, id: string): Promise<{ id: string; why: string }[]> => ok(await t.ask('project', 'versions', '--project', id)).result.versions
const state = async (t: Terminal, id: string) => ok(await t.ask('state', '--project', id)).result
const media = async (t: Terminal, id: string): Promise<Draft[]> => (await state(t, id)).media
/** A record without what every save changes: the time, the revision, and the addresses that each opening makes for its files. A part without a value counts as absent. */
const lasting = (text: string) => {
  const { updated: _, changed: __, revision: ___, ...rest } = Object.fromEntries(JSON.parse(text, (_, value) => Array.isArray(value)
    ? value.filter((one) => !(Array.isArray(one) && one.length === 2 && (one[1] === 'undefined' || (one[0] === 'url' && String(one[1]).startsWith('blob:'))))) : value))
  return rest
}
const content = async (s: DesktopStudio, id: string) => lasting(await record(s, id))
/** Only a project in Recently deleted can go for good. */
const removeForGood = async (t: Terminal, id: string) => {
  ok(await t.ask('project', 'delete', '--project', id))
  ok(await t.ask('project', 'delete', '--project', id, '--for-good', '--yes'))
}
/** How many files are kept for versions. */
const countKept = async () => {
  const db = await new Promise<IDBDatabase>((ok) => { const r = indexedDB.open('mattcut-versions', 1); r.onsuccess = () => ok(r.result) })
  const count = await new Promise<number>((ok) => { const r = db.transaction('files').objectStore('files').count(); r.onsuccess = () => ok(r.result) })
  db.close()
  return count
}
const kept = (s: DesktopStudio) => s.page.evaluate(countKept)
/** The size of a folder in MB. Files can go while it is read. */
function size(folder: string): number {
  let sum = 0
  for (const entry of readdirSync(folder, { recursive: true, withFileTypes: true })) {
    try {
      if (entry.isFile()) sum += statSync(join(entry.parentPath, entry.name)).size
    } catch {
      continue
    }
  }
  return sum / 1024 / 1024
}
/** Writes a video that a box, which every player skips, makes 100 MB larger. Gives its size in MB. */
function large(file: string) {
  const box = Buffer.alloc(8), empty = 100 * 1024 * 1024
  box.writeUInt32BE(8 + empty)
  box.write('free', 4)
  writeFileSync(file, Buffer.concat([readFileSync(fixture('clip.mp4')), box, randomBytes(empty)]))
  return statSync(file).size / 1024 / 1024
}
/** `One` with three sources is saved, and the empty project `Two` is open. */
async function withTwo(s: DesktopStudio, info: TestInfo) {
  await s.open()
  await openProject(s, info, layers())
  await rename(s, 'One')
  const { id } = await s.draft('One')
  await s.click('Projects')
  await s.click('New project')
  await expect(s.shots).toHaveCount(0)
  await rename(s, 'Two')
  return { t: new Terminal(s.profile), id: id as string }
}
/** Changes `One` by command, so that it has a version with a source that it does not have any more. */
async function drop(t: Terminal, id: string) {
  const [{ id: first }] = (await media(t, id)).filter(({ name }) => name === 'quad.png')
  ok(await t.ask('media', 'remove', '--media', first, '--project', id))
  const [version, ...others] = await versions(t, id)
  expect([version.why, others]).toEqual(['command', []])
  return version.id
}

test('[CLI-51] a large file is stored once, whether the project or only a version needs it, and its space comes back', async ({ terminal: t }, info) => {
  const file = info.outputPath('large.mp4'), now = () => size(t.profile)
  large(file)
  /**
   * Every save writes the files of a project anew, and Chromium removes the old copies when it likes, at the latest at the next start.
   * So MattCut ends and starts again before the profile is measured. Before that it says how many contents the versions keep.
   */
  const again = async (contents: number) => {
    expect(await t.inPage(`(${countKept})()`), 'contents kept for versions').toBe(contents)
    const { pid } = t.channel()
    ok(await t.ask('quit'))
    await expect.poll(() => alive(pid)).toBe(false)
    ok(await t.ask('projects'))
  }
  try {
    const { project: { id: first } } = ok(await t.ask('project', 'new', 'Large')), before = now()
    ok(await t.ask('import', file, '--project', first))
    // A duplicate has no versions.
    const { project: { id } } = ok(await t.ask('project', 'duplicate', '--project', first))
    await removeForGood(t, first)
    const once = expect.poll(() => Math.round(now() - before), { timeout: 60_000, message: 'MB of the profile with the file once' })
    await once.toBeLessThan(130)
    expect(await versions(t, id)).toEqual([])
    ok(await t.ask('project', 'set', '--fps', '25', '--project', id))
    const [version, ...others] = await versions(t, id)
    expect(others).toEqual([])
    await again(0)
    await expect.poll(() => Math.round(now() - before), { timeout: 60_000, message: 'MB after a version was made' }).toBeLessThan(130)
    expect(now() - before).toBeGreaterThan(100)
    const [{ id: large }] = await media(t, id)
    ok(await t.ask('media', 'remove', '--media', large, '--project', id))
    await again(1)
    await expect.poll(() => Math.round(now() - before), { timeout: 60_000, message: 'MB after the source was removed' }).toBeLessThan(130)
    expect(now() - before).toBeGreaterThan(100)
    ok(await t.ask('project', 'restore', '--version', version.id, '--project', id))
    expect(await media(t, id)).toMatchObject([{ name: 'large.mp4' }])
    ok(await t.ask('undo', '--project', id))
    await removeForGood(t, id)
    await again(0)
    await expect.poll(() => Math.round(now() - before), { timeout: 60_000, message: 'MB after the last version is gone' }).toBeLessThan(30)
  } finally {
    rmSync(file)
  }
})

/** Imports a source of 100 MB into a new project, lets `work` do its commands, and checks that old copies never take more than the limit. */
async function withinLimit(t: Terminal, info: TestInfo, work: () => Promise<void>) {
  const file = info.outputPath('large.mp4'), source = large(file)
  let watching = true, most = 0
  try {
    ok(await t.ask('project', 'new', 'Large'))
    const before = size(t.profile), watch = (async () => {
      for (; watching; await new Promise((done) => setTimeout(done, 100))) most = Math.max(most, size(t.profile) - before)
    })()
    ok(await t.ask('import', file, '--project', 'Large'))
    await work()
    watching = false
    await watch
    // The stored project, 1 GB of old copies, and three copies of the largest project.
    expect(Math.round(most)).toBeLessThan(source + 1e9 / 1024 / 1024 + 3 * source)
    expect(most, 'the source is stored').toBeGreaterThan(source)
  } finally {
    watching = false
    rmSync(file)
  }
}
const setRate = (t: Terminal, i: number) => t.ask('project', 'set', '--fps', ['24', '25'][i % 2], '--project', 'Large')

test('[CLI-56] commands without a pause never fill the disk with old copies', async ({ terminal: t }, info) => {
  await withinLimit(t, info, async () => {
    for (let i = 0; i < 25; i++) ok(await setRate(t, i))
  })
})

test('[CLI-57] commands for the project in the window do not either, and a person never waits for them', async ({ app: s }, info) => {
  await s.open()
  const t = new Terminal(s.profile)
  await withinLimit(t, info, async () => {
    await choose(s, 'Large')
    await expect(s.shots).toHaveCount(1)
    let began = 0, done = 0
    const commands = (async () => {
      for (; done < 25; done++) {
        began = Date.now()
        ok(await setRate(t, done))
      }
    })()
    commands.catch(() => {})
    // A command that is held back takes longer than any other.
    await expect.poll(() => Date.now() - began, { timeout: 30_000 }).toBeGreaterThan(1500)
    const held = done
    await s.page.getByLabel('Canvas aspect ratio').selectOption('1:1')
    await s.expectDraft((draft) => draft.ratio, '1:1')
    expect(done, 'the command still waits').toBe(held)
    await commands
    await s.expectDraft((draft) => [draft.ratio, draft.fps], ['1:1', 24])
  })
})

test('[CLI-52] killed between keeping a file and saving the project, MattCut has the project and its version', async ({ launch }, info) => {
  const s = await launch(), { t, id } = await withTwo(s, info), before = await record(s, id)
  ok(await t.ask('state', '--project', id))
  // The hidden page saves the project no more, and says when it is about to.
  await inHidden(s, `(() => {
    const { transaction } = IDBDatabase.prototype
    IDBDatabase.prototype.transaction = function (names, mode, ...more) {
      if (this.name !== 'mattcut-studio' || mode !== 'readwrite') return transaction.call(this, names, mode, ...more)
      window.held = true
      return { objectStore: () => ({ put() {} }) }
    }
  })()`)
  const [{ id: quad }] = (await media(t, id)).filter(({ name }) => name === 'quad.png')
  const running = t.run(['media', 'remove', '--media', quad, '--project', id])
  await expect.poll(() => inHidden(s, '!!window.held')).toBe(true)
  expect([await kept(s), await record(s, id)]).toEqual([1, before])
  const { pid } = t.channel()
  process.kill(pid)
  await expect.poll(() => alive(pid)).toBe(false)
  expect((await running).code).toBe(4)

  const next = await launch(s.profile), [version, ...others] = await versions(t, id)
  expect([await record(next, id), version.why, others]).toEqual([before, 'command', []])
  // The project has the file itself, so the kept one goes.
  await expect.poll(() => kept(next)).toBe(0)
  ok(await t.ask('media', 'remove', '--media', quad, '--project', id))
  expect((await media(t, id)).map(({ name }) => name)).not.toContain('quad.png')
  ok(await t.ask('project', 'restore', '--version', version.id, '--project', id))
  expect(await content(next, id)).toEqual(lasting(before))
})

test('[CLI-53] Versions in the Projects dialog puts a version back, and Undo takes it away', async ({ app: s }, info) => {
  const { t, id } = await withTwo(s, info), before = await content(s, id)
  await drop(t, id)
  const after = await content(s, id)
  await s.click('Projects')
  const list = s.page.locator('.projects > .recent').first(), shown = s.button('Versions of One')
  await expect(list.getByTitle('Versions')).toHaveCount(1)
  expect(await list.locator('.draft', { hasText: 'One' }).getByRole('button').evaluateAll((all) => all.slice(1).map((one) => one.getAttribute('title')))).toEqual(['Versions', 'Duplicate', 'Delete'])
  await shown.press('Enter')
  await expect(shown).toHaveAttribute('aria-expanded', 'true')
  await expect(list).toContainText('Before changes by command')
  const restore = s.button(/^Restore One of /), at = (await restore.getAttribute('aria-label'))!.slice('Restore One of '.length)
  await s.page.keyboard.press('Tab')
  await s.page.keyboard.press('Tab')
  await s.page.keyboard.press('Tab')
  await expect(restore).toBeFocused()
  await s.page.keyboard.press('Enter')
  await expect(s.dialog('Projects')).toHaveCount(0)
  await expect(s.notice).toContainText(`Version of ${at} restored. Undo takes it back.`)
  await expect(s.shots).toHaveCount(3)
  await s.saved()
  expect(await content(s, id)).toEqual(before)
  expect((await versions(t, id)).map(({ why }) => why)).toEqual(['restore', 'command'])
  await s.page.getByTitle('Undo (Ctrl+Z)').click()
  await expect(s.shots).toHaveCount(2)
  await s.saved()
  expect(await content(s, id)).toEqual(after)

  // The same in the project that is open now, with the list closed again first.
  await s.click('Projects')
  await shown.click()
  await expect(list).toContainText('Before a restore')
  await shown.click()
  await expect(restore).toHaveCount(0)
  await shown.click()
  await restore.last().click()
  await expect(s.shots).toHaveCount(3)
  await s.saved()
  expect(await content(s, id)).toEqual(before)
})

test('[CLI-54] project restore puts a version back without a window and in it, and undo takes it away', async ({ app: s }, info) => {
  const { t, id } = await withTwo(s, info), before = await content(s, id), version = await drop(t, id), after = await content(s, id)
  const text = await t.run(['project', 'versions', '--project', 'One'])
  expect(lines(text.stdout)).toMatch(new RegExp(`^${version.slice(0, 8)}  \\d{4}-\\d\\d-\\d\\d \\d\\d:\\d\\d  before changes by command  10 s\n$`))
  const { notes, project } = ok(await t.ask('project', 'restore', '--version', version.slice(0, 8), '--project', id))
  expect([project, notes]).toEqual([{ id, name: 'One' }, [`The state before this is kept as version ${(await versions(t, id))[0].id}.`]])
  expect(await content(s, id)).toEqual(before)
  ok(await t.ask('undo', '--project', id))
  expect(await content(s, id)).toEqual(after)
  // On Windows Playwright starts a shell, whose number app.process() gives.
  expect(t.channel().pid).toBe(await s.app.evaluate(() => process.pid))
  await choose(s, 'One')
  await expect(s.shots).toHaveCount(2)
  ok(await t.ask('project', 'restore', '--version', version, '--project', 'current'))
  await expect(s.shots).toHaveCount(3)
  await s.saved()
  expect(await content(s, id)).toEqual(before)
  await s.page.getByTitle('Undo (Ctrl+Z)').click()
  await expect(s.shots).toHaveCount(2)
  await s.saved()
  expect(await content(s, id)).toEqual(after)
})

/** The last MattCut without commands, with a profile that is there already. */
async function launchEarlier(profile: string) {
  const { ELECTRON_RUN_AS_NODE: _, ...env } = process.env as Record<string, string>
  const app = await _electron.launch({ executablePath: electronPath, args: ['-r', join(root, 'e2e/electron-mocks.cjs'), join(earlierApp, 'desktop'), '--user-data-dir=' + profile, '--disable-background-networking', '--mute-audio'], env })
  const s = new DesktopStudio(app, await app.firstWindow(), profile)
  s.page.setDefaultTimeout(8000)
  expect(await app.evaluate(({ app: a }) => a.getPath('userData')), 'uses the temporary folder').toBe(profile)
  await s.idle()
  return s
}
test('[CLI-55] a project from a MattCut without versions keeps its version here, also after that MattCut was open again, which does not list it', async ({ launch }, info) => {
  const profile = realpathSync(mkdtempSync(join(tmpdir(), 'mattcut-e2e-'))), open: DesktopStudio[] = []
  try {
    const first = await launchEarlier(profile)
    open.push(first)
    await first.open()
    await openProject(first, info, layers())
    await rename(first, 'One')
    const { id } = await first.draft('One'), before = await content(first, id)
    await first.app.close()

    const here = await launch(profile), t = new Terminal(profile)
    open.push(here)
    await expect(here.shots).toHaveCount(3)
    expect(await content(here, id)).toEqual(before)
    const version = await drop(t, id)
    await expect(here.shots).toHaveCount(2)
    await here.saved()
    const after = await content(here, id), stored = await record(here, id)
    await here.app.close()

    const again = await launchEarlier(profile)
    open.push(again)
    await expect(again.page.locator('.projectname')).toHaveText('Teton Sunrise')
    await again.saved()
    await again.click('Projects')
    const listed = again.page.locator('.projects > .recent').first()
    await expect(listed).toContainText('Teton Sunrise')
    await expect(listed.getByRole('button', { name: /^One/ })).toHaveCount(0)
    expect(await record(again, id)).toBe(stored)
    await again.app.close()

    const back = await launch(profile)
    open.push(back)
    expect(await record(back, id)).toBe(stored)
    await choose(back, 'One')
    await expect(back.shots).toHaveCount(2)
    await back.saved()
    expect(await content(back, id)).toEqual(after)
    expect((await versions(t, id)).map((one) => one.id)).toEqual([version])
    ok(await t.ask('project', 'restore', '--version', version, '--project', id))
    await expect(back.shots).toHaveCount(3)
    await back.saved()
    expect(await content(back, id)).toEqual(before)
  } finally {
    for (const s of open) await s.app.close().catch(() => {})
    await expect(() => rmSync(profile, { recursive: true, force: true })).toPass({ timeout: 20_000 })
  }
})
