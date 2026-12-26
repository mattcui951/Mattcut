import assert from 'node:assert/strict'
import { mock, test, type TestContext } from 'node:test'
import { copiedWith, copyItems, pasteItems, type Copied } from '../src/clipboard'
import { save } from '../src/commands/answering'
import { losesChanges, MissingFiles, noProjectFile, notFound } from '../src/not-saved'
import type { Project, Song } from '../src/project'
import { createSequence } from '../src/sequences'
import { Session } from '../src/session'
import { contentOf, MadeUpDisk, madeUpFile, reading } from './made-up-indexeddb'
import { startPage, type Page } from './made-up-pages'
import { example, sound } from './session-example'
import { adds, both, command, drops, edit, media, plain, sets, setup, whole, withFiles } from './version-example'

const moved = 'moved, changed or deleted before MattCut could store'
const song = (content: string): Song => ({ name: content, file: madeUpFile(content, { name: content + '.mp3', type: 'audio/mpeg' }), buffer: {} as AudioBuffer, analysis: { beats: [], peaks: [], bpm: 0, accents: [], sections: [] } })
const settled = () => new Promise((done) => setImmediate(done))
const filesIn = (page: Page, p: Project) => page.versions.filesOf(p)
const contents = (page: Page, p: Project) => Promise.all(filesIn(page, p).map(contentOf))
/** Moves the originals of all files that the project has now. */
const moveAll = (page: Page, p: Project) => { for (const file of filesIn(page, p)) reading.gone.add(file) }
const readable = async (page: Page, p: Project) => (await Promise.all(filesIn(page, p).map((file) => file.slice(0, 1).arrayBuffer().then(() => true, () => false)))).every(Boolean)
const stored = (disk: MadeUpDisk) => disk.rows('mattcut-studio', 'projects')[0]

test('an edit is stored after the originals of picture, sound and song are gone, on every timeline and in the undo history', async () => {
  const { disk, page, session, id, said } = await setup(plain('p'))
  await edit(session, (p) => ({ ...adds('picture')(p), audio: [sound('s1', 1, 4, 'a1', { file: madeUpFile('sound') })] }))
  await edit(session, (p) => createSequence({ ...p, song: song('song') }, 'Second', 0))
  await edit(session, (p) => ({ ...p, audio: [sound('s2', 0, 2, p.tracks.find(({ kind }) => kind === 'audio')?.id ?? 'a1', { file: madeUpFile('second') })], tracks: [...p.tracks.filter(({ kind }) => kind !== 'audio'), { id: 'a1', kind: 'audio' }] }))
  const before = session.project, { revision } = session, names = (await contents(page, before)).toSorted(), old = before.clips.find(({ file }) => file)!
  assert.deepEqual(names, ['picture', 'second', 'song', 'sound'])
  const freed = mock.method(URL, 'revokeObjectURL', () => {})
  moveAll(page, before)
  assert.equal(await readable(page, before), false)
  assert.equal(await session.checkFiles(), true)
  const now = session.project, clip = now.clips.find(({ file }) => file)!
  assert.deepEqual([session.revision, await readable(page, now), (await contents(page, now)).toSorted()], [revision, true, names])
  assert.deepEqual([clip.id, clip.url !== old.url, freed.mock.calls.some(({ arguments: [url] }) => url === old.url)], [old.id, true, true])
  freed.mock.restore()
  assert.equal(await session.checkFiles(), false)
  await edit(session, sets(3))
  assert.deepEqual([session.status, stored(disk).stillSeconds, said], ['Saved locally', 3, []])
  // One step for each edit, and none for the replacement.
  for (let steps = 4; steps; steps--) {
    assert.ok(session.canUndo)
    session.history(true)
    assert.ok(await readable(page, session.project))
  }
  assert.equal(session.canUndo, false)
  for (let steps = 4; steps; steps--) session.history(false)
  assert.ok(await readable(page, session.project))
  await session.saved()
  assert.deepEqual((await Promise.all((await page.project.storedFiles(id)).map(contentOf))).toSorted(), names)
})

test('without a check before it a save looks after the files itself, and an edit from the project before does no harm', async () => {
  const { disk, page, session } = await setup(plain('p'))
  await edit(session, adds('one'))
  const before = session.project
  moveAll(page, before)
  await edit(session, sets(3))
  assert.deepEqual([stored(disk).stillSeconds, await readable(page, session.project)], [3, true])
  session.edit(before, sets(4)(before))
  await session.saved()
  assert.deepEqual([stored(disk).stillSeconds, await readable(page, session.project), session.status], [4, true, 'Saved locally'])
})

test('an original that goes while it is being stored is replaced once, and the save happens again', async () => {
  const disk = new MadeUpDisk(), page = await startPage(disk), stores: number[] = []
  let during = () => {}
  const session = new page.session.Session(async (p, revision) => {
    stores.push(revision)
    during()
    return page.project.saveProject(p, revision)
  })
  session.open(withFiles('p', 'one'))
  await session.saved()
  // One that is gone before the save is found before it.
  moveAll(page, session.project)
  await edit(session, sets(2))
  assert.deepEqual(stores, [0, 1])
  during = () => moveAll(page, session.project)
  // The second try has the copy, and its original does not go.
  const once = during
  during = () => { once(); during = () => {} }
  await edit(session, sets(3))
  assert.deepEqual([stores, stored(disk).stillSeconds, session.status], [[0, 1, 2, 2], 3, 'Saved locally'])
})

test('only a file with the same name, size, type and time takes the place', async () => {
  for (const other of [{ name: 'other.mp4' }, { type: 'video/webm' }, { lastModified: 2e12 }, undefined]) {
    const page = await startPage(), file = madeUpFile('one'), copy = other ? madeUpFile('one', other) : madeUpFile('longer', { name: 'one.mp4' })
    const session = new page.session.Session(async () => {}, undefined, async () => [copy])
    session.open({ ...plain('p'), clips: [media('one')].map((clip) => ({ ...clip, file })) }, 0, false)
    reading.gone.add(file)
    await assert.rejects(session.checkFiles(), { message: `“one.mp4” was ${moved} it. Your last changes are not saved. Put the file back, or remove it from the project.` })
  }
})

test('undo brings back a deleted clip whose original was moved after it, also one that was deleted while it was being saved', async () => {
  for (const quick of [false, true]) {
    const page = await startPage(), id = 'p'
    let go = () => {}, wait: Promise<void> | undefined, called = 0
    const session = new page.session.Session(async (p, revision) => {
      called++
      await wait
      return page.project.saveProject(p, revision)
    })
    session.open(plain(id))
    await session.saved()
    if (quick) wait = new Promise((done) => { go = done })
    session.edit(session.project, adds('one')(session.project))
    if (quick) while (called < 2) await settled()
    else await session.saved()
    const before = await whole(page, session.project), original = session.project
    const deleted = edit(session, drops('one'))
    for (let i = 0; i < 20; i++) await settled()
    session.edit(session.project, sets(2)(session.project))
    for (let i = 0; i < 20; i++) await settled()
    go()
    wait = undefined
    await deleted
    await edit(session, sets(3))
    moveAll(page, original)
    for (let steps = 3; steps; steps--) session.history(true)
    await session.saved()
    assert.equal(session.status, 'Saved locally')
    const { project } = await page.project.restore(id)
    assert.deepEqual(await contents(page, project), ['one'])
    assert.deepEqual(await whole(page, project), before)
  }
})

test('copied sounds and compounds are pasted with the stored files', async () => {
  const { page, session } = await setup(plain('p'))
  await edit(session, (p) => ({ ...p, audio: [sound('s1', 1, 4, 'a1', { file: madeUpFile('sound') })] }))
  let copied: Copied = copyItems(session.project, ['s1'])
  session.view.replaced = (copies, withCopies) => { copied = copiedWith(copied, copies, withCopies) }
  moveAll(page, session.project)
  await session.checkFiles()
  assert.ok(await readable(page, copied.from))
  await edit(session, (p) => ({ ...p, audio: [] }))
  const { project } = pasteItems(session.project, copied, { time: 0 })
  assert.deepEqual([await contents(page, project), await readable(page, project)], [['sound'], true])
})

test('a browser that stores no files has them in one piece, and they are found there', async () => {
  const disk = new MadeUpDisk(), page = await startPage(disk), session = new page.session.Session()
  page.base.refusesFiles = true
  // A picture needs no poster in the package.
  const picture = { ...media('one'), kind: 'image' as const }
  session.open({ ...example(), id: 'p', clips: [picture], segments: [], overlays: [], audio: [sound('s1', 1, 4, 'a1', { file: madeUpFile('sound') })] })
  await session.saved()
  assert.ok('packed' in stored(disk))
  moveAll(page, session.project)
  await edit(session, sets(3))
  assert.deepEqual([session.status, stored(disk).revision, (await contents(page, session.project)).toSorted()], ['Saved locally', 1, ['one', 'sound']])
  assert.deepEqual((await page.project.storedFiles('p')).map(({ name, lastModified }) => [name, lastModified]).toSorted(), [['one.mp4', 1e12], ['sound.mp4', 1e12]])
})

test('a file that was never stored is named until it is back or out of the project', async () => {
  const { disk, session } = await setup(plain('p')), one = media('one'), add = (p: Project) => ({ ...p, clips: [...p.clips, one] })
  reading.gone.add(one.file!)
  const text = `“one.mp4” was ${moved} it. Your last changes are not saved. Put the file back, or remove it from the project.`
  await assert.rejects(edit(session, add), { message: text })
  assert.deepEqual([session.status, session.trouble, session.project.clips.includes(one)], ['Not saved', { text, reason: `“one.mp4” was ${moved} it. Put the file back, or remove it from the project.`, asFile: false }, true])
  await assert.rejects(save(session), { code: 5, message: 'The change was made, but it could not be saved. ' + text })
  await assert.rejects(command(session, sets(2)), { code: 5, message: 'No version could be saved before the change, so nothing was changed. ' + text })
  reading.gone.delete(one.file!)
  session.retry()
  await session.saved()
  assert.deepEqual([session.status, session.trouble, stored(disk).clips.length], ['Saved locally', undefined, 3])
  const two = media('two')
  reading.gone.add(two.file!)
  await assert.rejects(edit(session, (p) => ({ ...p, clips: [...p.clips, two] })))
  await edit(session, drops('two'))
  assert.deepEqual([session.status, session.trouble], ['Saved locally', undefined])
})

test('a version before a command and its restore work after the original is gone', async () => {
  const { page, session, id } = await setup(plain('p'))
  await edit(session, adds('one'))
  const before = await whole(page, session.project)
  moveAll(page, session.project)
  const version = (await command(session, both(drops('one'), sets(2))))!
  assert.deepEqual(await whole(page, (await page.project.openVersion(id, version)).project), before)
  await session.restore(version)
  await session.saved()
  assert.deepEqual(await whole(page, (await page.project.restore(id)).project), before)
})

test('the files are looked after before a version is made, also when everything is saved', async () => {
  const page = await startPage(), seen: boolean[] = []
  const session = new page.session.Session(page.project.saveProject, {
    async before({ present }) {
      seen.push((await Promise.all(page.versions.filesOf(present as never).map((file) => file.slice(0, 1).arrayBuffer().then(() => true, () => false)))).every(Boolean))
      return { made: 'version', back: async () => {} } as never
    },
  })
  session.open(withFiles('p', 'one'))
  await session.saved()
  moveAll(page, session.project)
  await command(session, sets(2))
  assert.ok(seen.length && seen.every(Boolean), String(seen))
})

/** A session whose saves fail with `error`, and the clock of the test. */
async function failing(t: TestContext, error?: Error) {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const state = { error, tries: 0, running: 0, most: 0, wait: undefined as Promise<void> | undefined }
  const session = new Session(async () => {
    state.tries++
    state.most = Math.max(state.most, ++state.running)
    await state.wait
    state.running--
    if (state.error) throw state.error
  })
  session.open(example())
  await settled()
  return { state, session, async after(ms: number) { t.mock.timers.tick(ms); await settled(); return state.tries } }
}

test('a save that failed is tried again after 5 s, 15 s and then every 60 s, and from the start after one that worked', async (t) => {
  const { state, session, after } = await failing(t, Error('Broken.'))
  assert.deepEqual([state.tries, session.status, session.trouble], [1, 'Not saved', { text: 'Your last changes are not saved. MattCut keeps trying. To be safe, save the project as a file.', reason: 'MattCut keeps trying. To be safe, save the project as a file.', asFile: true }])
  const times = [[4999, 1], [1, 2], [14_999, 2], [1, 3], [59_999, 3], [1, 4], [59_999, 4], [1, 5]]
  for (const [ms, tries] of times) assert.equal(await after(ms), tries)
  state.error = undefined
  assert.equal(await after(60_000), 6)
  assert.deepEqual([session.status, session.trouble, await after(600_000)], ['Saved locally', undefined, 6])
  state.error = Error('Broken.')
  session.rename('A')
  await settled()
  assert.deepEqual([state.tries, await after(4999), await after(1)], [7, 7, 8])
  session.close()
  assert.equal(await after(600_000), 8)
})

test('an edit and the window that comes to the front try again at once, and the time counts from there', async (t) => {
  const { state, session, after } = await failing(t, Error('Broken.'))
  await after(4000)
  session.rename('A')
  await settled()
  assert.deepEqual([state.tries, await after(14_999), await after(1)], [2, 2, 3])
  session.retry()
  await settled()
  assert.equal(state.tries, 4)
  // Nothing begins while a save is running.
  let go = () => {}
  state.wait = new Promise((done) => { go = done })
  session.retry()
  await settled()
  session.retry()
  assert.equal(await after(600_000), 5)
  state.error = undefined
  go()
  await settled()
  session.retry()
  await settled()
  assert.deepEqual([state.tries, state.most, session.status], [5, 1, 'Saved locally'])
})

test('a full disk is tried again only by an edit and the window, not by the clock', async (t) => {
  const { state, session, after } = await failing(t, new DOMException('Full.', 'QuotaExceededError'))
  const text = 'There is not enough free space, so your last changes are not saved. Free some space, or save the project as a file on another drive.'
  assert.deepEqual([session.trouble, await after(600_000)], [{ text, reason: 'There is not enough free space. Free some space, or save the project as a file on another drive.', asFile: true }, 1])
  await assert.rejects(session.saved(), { message: text })
  session.retry()
  await settled()
  session.rename('A')
  await settled()
  assert.equal(state.tries, 4)
  state.error = undefined
  session.retry()
  await settled()
  assert.deepEqual([session.status, session.trouble], ['Saved locally', undefined])
})

test('the texts name each file once', () => {
  const [a, b, c, d] = ['a', 'b', 'c', 'd'].map((name) => madeUpFile(name)), text = (...files: File[]) => new MissingFiles(files).message
  const back = 'Your last changes are not saved. Put the files back, or remove them from the project.'
  assert.equal(text(a, madeUpFile('a')), `“a.mp4” was ${moved} it. Your last changes are not saved. Put the file back, or remove it from the project.`)
  assert.equal(text(a, b), `“a.mp4” and “b.mp4” were ${moved} them. ${back}`)
  assert.equal(text(a, b, c), `“a.mp4”, “b.mp4” and “c.mp4” were ${moved} them. ${back}`)
  assert.equal(text(a, b, c, d), `“a.mp4”, “b.mp4” and 2 more files were ${moved} them. ${back}`)
  assert.equal(new MissingFiles([a, b]).reason, `“a.mp4” and “b.mp4” were ${moved} them. Put the files back, or remove them from the project.`)
  assert.equal(noProjectFile(notFound([a])), 'The project file was not made, because “a.mp4” cannot be found. Put the file back, or remove it from the project.')
  assert.equal(noProjectFile(notFound([a, b])), 'The project file was not made, because “a.mp4” and “b.mp4” cannot be found. Put the files back, or remove them from the project.')
  assert.equal(losesChanges('Trip'), 'Your last changes in “Trip” are not saved. If you open another project now, they are lost.')
  assert.equal(losesChanges('Trip', 'log out'), 'Your last changes in “Trip” are not saved. If you log out now, they are lost.')
})

test('a project file has the stored copies, or is not made', async () => {
  const { page, session } = await setup(plain('p')), originals = await page.load<typeof import('../src/originals')>('originals')
  await edit(session, adds('one'))
  const { project } = session, linked = { ...media('far'), linked: {} as FileSystemFileHandle }
  moveAll(page, project)
  assert.deepEqual([await contents(page, await originals.forProjectFile(project, true)), await readable(page, await originals.forProjectFile(project, true))], [['one'], true])
  reading.gone.add(linked.file!)
  const both = { ...project, clips: [...project.clips, linked] }
  await assert.rejects(originals.forProjectFile(both, true), { message: '“far.mp4” cannot be found. Put the file back, or remove it from the project.' })
  assert.deepEqual(await contents(page, await originals.forProjectFile(both, false)), ['one', 'far'])
  // The copy for the drafts folder leaves them to the folder, and a save too.
  await edit(session, (p) => ({ ...p, clips: [...p.clips, linked] }))
  assert.equal(session.status, 'Saved locally')
})
