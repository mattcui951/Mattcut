import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Project } from '../src/project'
import { MadeUpDisk, madeUpFile, reading } from './made-up-indexeddb'
import { alone, day, startPage, time } from './made-up-pages'
import { sound } from './session-example'
import { adds, both, checkFiles, command, drops, edit, kept, listed, open, plain, sets, setup, whole, withFiles } from './version-example'

const full = 'There is not enough free space to keep the earlier version, so nothing was changed.'
const unkept = 'The files of an earlier version could not be kept, so nothing was changed.'
const noVersion = 'No version could be saved before the change, so nothing was changed.'
const code = (expected: number, message: string) => (error: unknown) => {
  assert.equal((error as { code?: number }).code, expected, String(error))
  assert.ok((error as Error).message.startsWith(message), (error as Error).message)
  return true
}

test('a command makes a version of the state before it, and the next one within a day makes none', async () => {
  const { page, session, id } = await setup(withFiles('p', 'one')), before = await whole(page, session.project)
  await session.run('project set', { stillSeconds: 2 }, 'command')
  await session.saved()
  const [version, ...others] = await page.keeper.list(id)
  assert.deepEqual([version.why, version.length, others], ['command', 9, []])
  await session.run('project set', { stillSeconds: 3 }, 'command')
  await session.run('project rename', { name: 'Other' }, 'command')
  await session.run('undo', {}, 'command')
  assert.equal((await listed(page, id)).length, 1)
  assert.deepEqual(await whole(page, (await page.project.openVersion(id, version.id)).project), before)
  await edit(session, sets(4))
  await session.run('project set', { stillSeconds: 5 }, 'command')
  assert.equal((await listed(page, id)).length, 2)
})
test('a command that changes nothing or fails makes no version', async () => {
  const { page, session, id } = await setup(plain('p'))
  await session.run('project set', { stillSeconds: 2 }, 'command')
  await edit(session, sets(3))
  await session.run('project set', { stillSeconds: 3 }, 'command')
  await assert.rejects(session.run('split', { item: ['nothing'], at: 1 }, 'command'))
  assert.equal((await listed(page, id)).length, 1)
})
test('a version is made again after 24 hours, also after a restart', async () => {
  const { disk, page, session, id } = await setup(plain('p'))
  await command(session, sets(2))
  time.ahead += day - 60_000
  await command(session, sets(3))
  assert.equal((await listed(page, id)).length, 1)
  const next = await startPage(disk), again = await open(next, id)
  await command(again.session, sets(4))
  assert.equal((await listed(next, id)).length, 1)
  time.ahead += 60_000
  await command(again.session, sets(5))
  assert.equal((await listed(next, id)).length, 2)
})
test('the newest three stay for 30 days, and one that was just restored as a fourth', async () => {
  const { page, session, id } = await setup(plain('p')), made: string[] = []
  for (let i = 1; i < 6; i++) {
    made.unshift((await command(session, sets(i)))!)
    await edit(session, sets(i + 0.5))
  }
  assert.deepEqual(await listed(page, id), made.slice(0, 3))
  const state = await session.restore(made[2])
  await session.saved()
  assert.deepEqual(await listed(page, id), [state, ...made.slice(0, 3)])
  assert.equal(session.project.stillSeconds, 2.5)
  const next = await command(session, sets(9))
  assert.deepEqual(await listed(page, id), [next, state, made[0]])
  time.ahead += 30 * day + 1000
  await page.keeper.start(alone)
  assert.deepEqual(await listed(page, id), [])
})
test('a removed file is kept as long as a version needs it, and only once', async () => {
  const { disk, page, session, id } = await setup(withFiles('p', 'one', 'two')), before = await whole(page, session.project)
  const version = (await command(session, sets(2)))!
  await page.keeper.idle()
  assert.deepEqual(kept(disk), [])
  await edit(session, drops('one'))
  assert.deepEqual(kept(disk), ['one'])
  await edit(session, adds('one'))
  await page.keeper.idle()
  assert.deepEqual(kept(disk), [])
  await command(session, drops('one', 'two'))
  assert.deepEqual(kept(disk), ['one', 'two'])
  await session.restore(version)
  await session.saved()
  await page.keeper.idle()
  assert.deepEqual(await whole(page, session.project), before)
  assert.deepEqual(kept(disk), [])
  session.history(true)
  await session.saved()
  await page.keeper.idle()
  assert.deepEqual(kept(disk), ['one', 'two'])
  time.ahead += 31 * day
  await page.keeper.start(alone)
  assert.deepEqual(kept(disk), [])
  assert.deepEqual(disk.rows('mattcut-versions', 'versions'), [])
  assert.equal((await page.project.restore(id)).project.clips.length, 2)
})
test('sounds and the timelines of compounds keep their files too', async () => {
  const other = { ...plain('q'), audio: [sound('inner', 0, 1, 'a1', { file: madeUpFile('inner') })] }
  const { clips: _, id: __, name: ___, ...timeline } = other
  const start: Project = { ...plain('p'), audio: [sound('outer', 0, 1, 'a1', { file: madeUpFile('outer') })], activeSequence: { id: 's1', name: 'One', playhead: 0, index: 0 }, otherSequences: [{ id: 's2', name: 'Two', playhead: 0, timeline }] }
  const { disk, page, session } = await setup(start), before = await whole(page, session.project)
  const version = (await command(session, (p) => ({ ...p, audio: [], otherSequences: [] })))!
  assert.deepEqual(kept(disk), ['inner', 'outer'])
  await session.restore(version)
  assert.deepEqual(await whole(page, session.project), before)
})
test('a restore is one step to undo, keeps the name and passes locks', async () => {
  const { page, session, id } = await setup(withFiles('p', 'one'))
  await command(session, both(drops('one'), sets(2)))
  await edit(session, (p) => ({ ...p, segments: p.segments.map((one) => ({ ...one, locked: true })) }))
  session.rename('New name')
  await session.saved()
  const now = await whole(page, session.project), { revision } = session, [first] = await listed(page, id)
  const made = await session.restore(first)
  await session.saved()
  assert.deepEqual([session.project.name, session.project.id, session.revision], ['New name', id, revision + 1])
  assert.equal(session.project.clips.length, 3)
  assert.equal((await page.keeper.list(id))[0].why, 'restore')
  assert.equal((await listed(page, id))[0], made)
  session.history(true)
  await session.saved()
  assert.deepEqual(await whole(page, session.project), now)
  assert.equal(session.canUndo, true)
})
test('a version whose file is missing stays listed, cannot be restored and does not count as fresh', async () => {
  const { disk, page, session, id } = await setup(withFiles('p', 'one'))
  await command(session, drops('one'))
  const [version] = await listed(page, id)
  disk.databases.get('mattcut-versions')!.tables.get('files')!.rows.clear()
  const before = await disk.content()
  await assert.rejects(session.restore(version), code(5, 'This version cannot be restored, because one.mp4 is missing.'))
  assert.deepEqual(await disk.content(), before)
  assert.ok(await command(session, sets(2)))
  assert.equal((await listed(page, id)).length, 2)
})
test('deleting for good takes the versions along, Recently deleted keeps them, and a copy has none', async () => {
  const { disk, page, session, id } = await setup(withFiles('p', 'one'))
  await command(session, drops('one'))
  const copy = await page.project.duplicateProject(id, id)
  // A copy moves the time of the open project on by a moment.
  time.ahead += 10
  assert.deepEqual(await listed(page, copy.id), [])
  await page.project.deleteProject(id)
  assert.deepEqual([(await listed(page, id)).length, kept(disk)], [1, ['one']])
  await page.project.undelete(id)
  assert.equal((await listed(page, id)).length, 1)
  await page.project.deleteProject(id)
  await page.project.removeForGood([id])
  assert.deepEqual([await listed(page, id), kept(disk)], [[], []])
  assert.deepEqual((await page.project.projects()).map((one) => one.id), [copy.id])
})
test('a project that is read only to pack it stays as it is, and a deleted one is not read', async (t) => {
  const { disk, page, session, id } = await setup(withFiles('p', 'one')), made = new Set<string>(), make = URL.createObjectURL
  t.mock.method(URL, 'createObjectURL', () => { const url = make(new Blob()); made.add(url); return url })
  t.mock.method(URL, 'revokeObjectURL', (url: string) => void made.delete(url))
  await edit(session, sets(3))
  const before = await disk.content(), writes = disk.writes.length, found = await page.project.storedProject(id)
  assert.equal(found!.id, id)
  assert.deepEqual(await whole(page, found!), await whole(page, session.project))
  assert.deepEqual([made.size, disk.writes.length, await disk.content()], [0, writes, before])
  await page.project.deleteProject(id)
  assert.equal(await page.project.storedProject(id), undefined)
  await page.project.removeForGood([id])
  assert.equal(await page.project.storedProject(id), undefined)
})
test('two projects share a kept file, and it stays until both let go', async () => {
  const { disk, page, session } = await setup(withFiles('p', 'one')), other = await setup(withFiles('q', 'one'), disk)
  await command(session, drops('one'))
  await command(other.session, drops('one'))
  assert.deepEqual(kept(disk), ['one'])
  await page.project.deleteProject('p')
  await page.project.removeForGood(['p'])
  assert.deepEqual(kept(disk), ['one'])
  await other.session.restore((await listed(other.page, 'q'))[0])
  await other.session.saved()
  await other.page.keeper.idle()
  assert.deepEqual(kept(disk), [])
})
test('two projects can keep different files with the same key', async () => {
  const { disk, page, session } = await setup(withFiles('p', 'same@x')), other = await setup(withFiles('q', 'same@y'), disk)
  const [one, two] = [await whole(page, session.project), await whole(other.page, other.session.project)]
  await command(session, drops('same@x'))
  await command(other.session, drops('same@y'))
  assert.deepEqual(kept(disk), ['same@x', 'same@y'])
  await session.restore((await listed(page, 'p'))[0])
  await other.session.restore((await listed(other.page, 'q'))[0])
  assert.deepEqual([await whole(page, session.project), await whole(other.page, other.session.project)], [one, two])
})

test('without space a command, a run and a restore change nothing', async () => {
  for (const refused of ['command', 'run', 'restore'] as const) {
    const { disk, page, session, id } = await setup(withFiles('p', 'one'))
    const [version] = [await command(session, adds('two'))]
    const source = session.project.clips.at(-1)!.id, before = await disk.content(), { project, revision } = session
    disk.room = disk.used
    const steps = new File([JSON.stringify([{ command: 'project set', stillSeconds: 7 }, { command: 'media remove', media: session.project.clips[2].id }])], 'steps.json')
    const change = refused === 'restore' ? session.restore(version!) : refused === 'run' ? session.run('run', { file: 'steps.json' }, 'command', undefined, { read: async () => [steps] })
      : session.run('media remove', { media: session.project.clips[2].id }, 'command')
    await assert.rejects(change, code(5, full), refused)
    await page.keeper.idle()
    assert.deepEqual([await disk.content(), session.project, session.revision, session.canUndo], [before, project, revision, true])
    assert.ok(source && (await listed(page, id)).length === 1)
  }
})
test('without space the work of a person is saved, and the versions that need the file go', async () => {
  const { disk, page, session, id, said } = await setup(withFiles('p', 'one', 'two'))
  const first = (await command(session, drops('two')))!
  await edit(session, sets(2))
  await command(session, both(sets(3), (p) => ({ ...p, clips: p.clips.filter(({ file }) => !file) })))
  await edit(session, adds('big'.repeat(50)))
  const needsBig = (await command(session, sets(4)))!
  disk.room = disk.used
  await edit(session, both(drops('big'.repeat(50)), sets(5)))
  assert.deepEqual(said, ['An earlier version was removed, because there was not enough free space for its files.'])
  assert.equal((await page.project.restore(id)).project.stillSeconds, 5)
  const left = await listed(page, id)
  assert.ok(left.includes(first) && !left.includes(needsBig))
  assert.deepEqual(kept(disk), ['one', 'two'])
})
test('a kept file gives its space back when the work of a person needs it', async () => {
  const { disk, page, session, id, said } = await setup(withFiles('p', 'one'.repeat(20)))
  await command(session, sets(2))
  disk.room = disk.used + 65
  await edit(session, both(drops('one'.repeat(20)), adds('new'.repeat(40))))
  assert.deepEqual([said, kept(disk), await listed(page, id)], [['An earlier version was removed, because there was not enough free space for its files.'], [], []])
  assert.equal((await page.project.restore(id)).project.clips.length, 3)
})
test('a save of a person that fails removes no version, and the next one keeps the file', async () => {
  const { disk, page, session, id, said } = await setup(withFiles('p', 'one'.repeat(20))), before = await whole(page, session.project)
  const version = (await command(session, sets(2)))!, room = (disk.room = disk.used + 10)
  await assert.rejects(edit(session, both(drops('one'.repeat(20)), adds('huge'.repeat(400)))))
  assert.deepEqual([await listed(page, id), said], [[version], []])
  const { project } = await page.project.openVersion(id, version)
  assert.deepEqual(await whole(page, project), before)
  disk.room = room + 5000
  await session.saved()
  assert.deepEqual([await listed(page, id), kept(disk), said], [[version], ['one'.repeat(20)], []])
})

test('two different files with the same key each come back with their version', async () => {
  for (const again of [false, true]) {
    const { disk, page, session, id } = await setup(withFiles('p', 'same@x')), first = await whole(page, session.project)
    const v1 = (await command(session, sets(2)))!
    await edit(session, both(drops('same@x'), adds('same@y')))
    assert.deepEqual(kept(disk), ['same@x'])
    const second = await whole(page, session.project), v2 = (await command(session, sets(3)))!
    if (again) await edit(session, adds('same@x'))
    await edit(session, drops('same@y'))
    await page.keeper.idle()
    const next = await startPage(disk)
    for (const [version, state, content] of [[v1, first, 'same@x'], [v2, second, 'same@y']] as const) {
      const { project } = await next.project.openVersion(id, version), { file } = project.clips.at(-1)!
      assert.deepEqual(await whole(next, project), state)
      assert.deepEqual(new Uint8Array(await file!.arrayBuffer()), new Uint8Array(await madeUpFile(content).arrayBuffer()))
    }
    if (again) await edit(session, drops('same@x'))
    assert.deepEqual(kept(disk), ['same@x', 'same@y'])
  }
})
test('one file takes the place of another with the same key in one step', async () => {
  // Relinking puts another file into the same source.
  const { disk, page, session, id } = await setup(withFiles('p', 'same@x')), before = await whole(page, session.project), version = (await command(session, sets(2)))!
  await edit(session, (p) => ({ ...p, clips: p.clips.map((one) => (one.file ? { ...one, file: madeUpFile('same@y') } : one)) }))
  await page.keeper.idle()
  assert.deepEqual(kept(disk), ['same@x'])
  await session.restore(version)
  assert.deepEqual(await whole(page, session.project), before)
  await session.saved()
  await page.keeper.idle()
  assert.deepEqual(kept(disk), ['same@y'])
  assert.equal((await listed(page, id)).length, 2)
})
test('two different files with the same key at once are kept at once, and come back after a restart', async () => {
  const { disk, page, session, id } = await setup(withFiles('p', 'same@x', 'same@y')), before = await whole(page, session.project)
  const version = (await command(session, sets(2)))!
  await page.keeper.idle()
  assert.deepEqual(kept(disk), ['same@x', 'same@y'])
  let next = await startPage(disk)
  await next.keeper.start(alone)
  assert.deepEqual(kept(disk), ['same@x', 'same@y'])
  assert.deepEqual(await whole(next, (await next.project.openVersion(id, version)).project), before)
  const { session: later } = await open(next, id)
  await edit(later, drops('same@x', 'same@y'))
  next = await startPage(disk)
  assert.deepEqual(await whole(next, (await next.project.openVersion(id, version)).project), before)
})
test('the same file twice is one file, and is not kept as long as the project has one of them', async () => {
  const { disk, page, session, id } = await setup(withFiles('p', 'same@x', 'same@x'))
  const version = (await command(session, sets(2)))!
  await edit(session, (p) => ({ ...p, clips: p.clips.slice(0, -1) }))
  await page.keeper.idle()
  assert.deepEqual(kept(disk), [])
  assert.equal((await page.project.openVersion(id, version)).project.clips.length, 4)
})
test('a file is read completely only when another one has its key', async () => {
  const { disk, page, session, id } = await setup(withFiles('p', 'alone@x', 'other@x'))
  reading.bytes.clear()
  // A key reads 1 MB, and each save looks whether the first byte can be read.
  await command(session, sets(2))
  await edit(session, drops('alone@x'))
  await page.keeper.idle()
  assert.deepEqual(kept(disk), ['alone@x'])
  assert.ok([...reading.bytes.values()].every((bytes) => bytes <= 1024 * 1024 + 10), JSON.stringify([...reading.bytes]))
  // Two readings of one record are the same files.
  await page.project.duplicateProject(id, id)
  await edit(session, sets(3))
  assert.ok(reading.bytes.get('other@x')! <= 1024 * 1024 * 2 + 10, String(reading.bytes.get('other@x')))
  await edit(session, adds('alone@x'))
  await page.keeper.idle()
  assert.deepEqual(kept(disk), [])
  assert.ok(reading.bytes.get('alone@x')! > 1_100_000)
})
test('a read error or a stop during the comparison keeps the file', async () => {
  const { disk, page, session, id } = await setup(withFiles('p', 'same@x')), before = await whole(page, session.project)
  const version = (await command(session, drops('same@x')))!
  let pieces = 0
  // The save reads one byte of the new file, and the key 16 pieces. After them comes the comparison.
  reading.wait = async () => { if (++pieces > 17) reading.broken.add('same@x') }
  await edit(session, adds('same@x'))
  await page.keeper.idle()
  reading.wait = async () => {}
  reading.broken.clear()
  assert.ok(pieces > 17)
  assert.deepEqual(kept(disk), ['same@x'])
  assert.deepEqual(await whole(page, (await page.project.openVersion(id, version)).project), before)
  await edit(session, sets(3))
  await page.keeper.idle()
  assert.deepEqual(kept(disk), [])
})
test('a kept file goes only after it was read once more, also when the project has the very same one again', async () => {
  const { disk, page, session, id } = await setup(withFiles('p', 'one')), before = await whole(page, session.project)
  const version = (await command(session, sets(2)))!
  await edit(session, drops('one'))
  await page.keeper.idle()
  assert.deepEqual(kept(disk), ['one'])
  // From the moment that the project has it again it cannot be read.
  reading.wait = async () => { if (JSON.stringify(disk.rows('mattcut-studio', 'projects')[0], (_, value) => (value instanceof File ? value.name : value)).includes('one.mp4"')) reading.broken.add('one') }
  try {
    session.history(true)
    await session.saved()
    await page.keeper.idle()
    assert.ok(reading.broken.has('one'))
  } finally {
    reading.wait = async () => {}
    reading.broken.clear()
  }
  assert.deepEqual(kept(disk), ['one'])
  assert.deepEqual(await whole(page, (await page.project.openVersion(id, version)).project), before)
  // The next version compares both and finds them the same. Once the change is saved the file cannot be read, so that does not count any more.
  time.ahead += day
  reading.wait = async () => { if (disk.rows('mattcut-versions', 'versions').length === 2 && disk.rows('mattcut-studio', 'projects')[0].stillSeconds === 2.5) reading.broken.add('one') }
  try {
    assert.ok(await command(session, sets(2.5)))
    await page.keeper.idle()
    assert.ok(reading.broken.has('one'))
  } finally {
    reading.wait = async () => {}
    reading.broken.clear()
  }
  assert.deepEqual(kept(disk), ['one'])
  await edit(session, sets(3))
  await page.keeper.idle()
  assert.deepEqual(kept(disk), [])
})
test('a file that cannot be kept for another reason stops a command, and costs a person the version', async () => {
  const { disk, page, session, id, said } = await setup(withFiles('p', 'one'))
  await command(session, sets(2))
  reading.broken.add('one')
  try {
    const before = await disk.content()
    await assert.rejects(command(session, drops('one')), code(5, unkept))
    assert.deepEqual(await disk.content(), before)
    await edit(session, drops('one'))
    assert.deepEqual([said, await listed(page, id)], [['An earlier version was removed, because its files could not be kept.'], []])
  } finally {
    reading.broken.clear()
  }
  // After a restart not even the key of the file is known.
  const next = await setup(withFiles('q', 'two'), disk)
  await command(next.session, sets(2))
  const page2 = await startPage(disk), again = await open(page2, 'q')
  reading.broken.add('two')
  try {
    await assert.rejects(command(again.session, drops('two')), code(5, unkept))
    await edit(again.session, drops('two'))
    assert.deepEqual([again.said, await listed(page2, 'q')], [['An earlier version was removed, because its files could not be kept.'], []])
  } finally {
    reading.broken.clear()
  }
})
test('when no version can be saved the command changes nothing, and a person can go on', async () => {
  const { disk, page, session, id } = await setup(plain('p')), before = await disk.content(), { project } = session
  page.base.failing = { database: 'mattcut-versions', error: new DOMException('The disk is broken.', 'UnknownError') }
  await assert.rejects(command(session, sets(2)), code(5, noVersion + ' The disk is broken.'))
  assert.deepEqual([await disk.content(), session.project], [before, project])
  await edit(session, sets(3))
  assert.equal((await page.project.restore(id)).project.stillSeconds, 3)
  page.base.failing = { database: 'mattcut-studio', error: new DOMException('The disk is broken.', 'UnknownError') }
  await assert.rejects(edit(session, sets(4)))
  await assert.rejects(command(session, sets(5)), code(5, noVersion + ' The disk is broken.'))
  assert.equal(session.project.stillSeconds, 4)
  // Otherwise it keeps trying.
  session.close()
})
test('an edit while the version is made is not lost, and the version has it', async () => {
  const { page, session, id } = await setup(withFiles('p', 'one'))
  let turn = 0, edited: string[] = []
  const version = (await command(session, (p) => ({ ...p, frameStep: 9 }), {
    async rest() {
      // It is asked for before the version and after it.
      if (++turn !== 2) return
      assert.equal(page.base.disk.rows('mattcut-versions', 'versions').length, 1)
      session.edit(session.project, both(drops('one'), sets(7))(session.project))
      edited = await whole(page, session.project)
    },
  }))!
  assert.deepEqual([session.project.stillSeconds, session.project.frameStep], [7, 9])
  assert.deepEqual(await listed(page, id), [version])
  assert.deepEqual(await whole(page, (await page.project.openVersion(id, version)).project), edited)
  assert.deepEqual(kept(page.base.disk), [])
})
test('a command that is stopped while its version is made leaves nothing behind', async () => {
  const { disk, page, session, id } = await setup(withFiles('p', 'one')), stop = new AbortController(), { project } = session
  let turn = 0
  await assert.rejects(command(session, drops('one'), { signal: stop.signal, rest: async () => { if (++turn === 2) stop.abort() } }))
  assert.deepEqual([session.project, await listed(page, id), kept(disk)], [project, [], []])
})

for (const beside of ['', ', also with a second project that shares its files', ', also while a second project drops the same file']) test(`killed at any moment, MattCut loses neither the project nor a version${beside}`, async () => {
  let killed = 0
  for (const act of ['command', 'edit', 'restore'] as const) for (let at = 1; ; at++) {
    const { disk, page, session, id } = await setup(withFiles('p', 'one', 'same@x')), first = await whole(page, session.project)
    const version = (await command(session, both(drops('one'), sets(2))))!
    const q = beside ? await setup(withFiles('q', 'one', 'same@x'), disk) : undefined, firstOfQ = q && (await whole(q.page, q.session.project))
    if (q) await command(q.session, both(drops('one'), sets(2)))
    await page.keeper.idle()
    await edit(session, sets(3))
    await page.keeper.idle()
    const before = await whole(page, session.project)
    page.base.count = 0
    page.base.killedAt = at
    const change = both(drops('same@x'), adds('same@y', 'one'))
    let ended = false
    const job = (act === 'command' ? command(session, change) : act === 'edit' ? edit(session, change) : session.restore(version).then(() => session.saved()))
      .then(() => page.keeper.idle()).then(() => { ended = true }, () => { ended = true })
    const jobOfQ = q && beside.includes('while') && edit(q.session, drops('same@x'))
    while (!ended && !page.base.dead) await new Promise((done) => setImmediate(done))
    if (ended) {
      await job
      await jobOfQ
      break
    }
    killed++
    await jobOfQ
    for (let i = 0; i < 20; i++) await new Promise((done) => setImmediate(done))
    const after = await whole(page, session.project), next = await startPage(disk)
    await next.keeper.start(alone)
    const now = await whole(next, (await next.project.restore(id)).project)
    assert.ok([before, after].some((state) => JSON.stringify(state) === JSON.stringify(now)), `${act} ${at}`)
    const versions = await next.keeper.list(id)
    assert.equal(versions.at(-1)!.id, version)
    assert.deepEqual(await whole(next, (await next.project.openVersion(id, version)).project), first, `${act} ${at}`)
    if (versions.length > 1) assert.deepEqual(await whole(next, (await next.project.openVersion(id, versions[0].id)).project), before, `${act} ${at}`)
    if (q) {
      assert.deepEqual(await whole(next, (await next.project.openVersion(q.id, (await listed(next, q.id))[0])).project), firstOfQ, `${act} ${at}`)
      assert.deepEqual(await whole(next, (await next.project.restore(q.id)).project), await whole(q.page, q.session.project), `${act} ${at}`)
    }
    await checkFiles(next, disk, `${act} ${at}`)
  }
  assert.ok(killed > 20, String(killed))
})
test('the versions of a project that is not there go when MattCut starts, unless a page has it', async () => {
  const { disk, page, session, id } = await setup(withFiles('p', 'one'))
  await command(session, drops('one'))
  disk.databases.get('mattcut-studio')!.tables.get('projects')!.rows.clear()
  await page.keeper.start(async () => {})
  assert.equal((await listed(page, id)).length, 1)
  await page.keeper.start(alone)
  assert.deepEqual([await listed(page, id), kept(disk)], [[], []])
})
test('a project that another page saved after its deletion stays when it should go for good, and so do its versions', async () => {
  const { disk, page, session, id } = await setup(withFiles('p', 'one')), before = await whole(page, session.project), other = await startPage(disk)
  const version = (await command(session, drops('one')))!
  await other.project.deleteProject(id)
  time.ahead += 10
  await edit(session, sets(2))
  await other.project.removeForGood([id])
  assert.deepEqual([await listed(other, id), kept(disk)], [[version], ['one']])
  assert.deepEqual(await whole(page, (await page.project.openVersion(id, version)).project), before)
})
test('two pages that change two projects with the same files at once lose no version', async () => {
  const disk = new MadeUpDisk(), states = new Map<string, string[]>(), contents = ['one', 'two', 'same@x', 'same@y']
  const sides = [await setup(withFiles('p', 'one', 'same@x'), disk), await setup(withFiles('q', 'one', 'same@y'), disk)]
  for (let round = 0; round < 60; round++) {
    await Promise.all(sides.map(async ({ page, session, id }, side) => {
      const before = await whole(page, session.project), content = contents[(round * 7 + side * (round % 4)) % 4], change = both((round + side) % 3 ? drops(content) : adds(content), sets(1 + round))
      const list = await page.keeper.list(id), old = list[round % (list.length || 1)]
      const made = round % 5 === 4 && old ? await session.restore(old.id, 'command') : round % 5 === 2 ? await edit(session, change) : await command(session, change)
      await session.saved()
      if (made) states.set(made, before)
    }))
    for (const { page } of sides) await page.keeper.idle()
    for (const { page, id } of sides) for (const one of await listed(page, id)) assert.deepEqual(await whole(page, (await page.project.openVersion(id, one)).project), states.get(one), `round ${round}`)
  }
  assert.ok(states.size > 30, String(states.size))
  for (const { page } of sides) await checkFiles(page, disk, 'at the end')
})
test('MattCut tidies up the versions of every project at the start, except of one that a page has', async () => {
  const { disk, page, session, id } = await setup(withFiles('p', 'one'))
  await command(session, drops('one'))
  disk.databases.get('mattcut-studio')!.tables.get('projects')!.rows.clear()
  let letGo = () => {}, over: Promise<void> | undefined
  await new Promise<void>((held) => { over = navigator.locks.request('mattcut-project:' + id, () => new Promise<void>((done) => { letGo = done; held() })) })
  await page.project.startVersions()
  assert.equal((await listed(page, id)).length, 1)
  letGo()
  await over
  await page.project.startVersions()
  assert.deepEqual([await listed(page, id), kept(disk)], [[], []])
})
test('the contents of a kept file are written once and deleted once', async () => {
  const { disk, page, session, id } = await setup(withFiles('p', 'one', 'two')), other = await setup(withFiles('q', 'one'), disk)
  const written = () => disk.writes.filter((one) => one.includes(' files ')).map((one) => one.split(' ')[0])
  await command(session, sets(2))
  assert.deepEqual(written(), [])
  await edit(session, drops('one'))
  assert.deepEqual(written(), ['put'])
  await command(other.session, drops('one'))
  const [{ stamps }] = disk.rows('mattcut-versions', 'kept')
  const next = await startPage(disk)
  // Nothing of a start needs space for the contents.
  disk.room = disk.used
  await next.keeper.start(alone)
  for (const one of ['p', 'q']) assert.notEqual(disk.rows('mattcut-versions', 'kept')[0].stamps[one], stamps[one])
  disk.room = Infinity
  assert.deepEqual(disk.rows('mattcut-versions', 'kept').map(({ projects }) => projects), [['p', 'q']])
  await page.project.deleteProject('q')
  await page.project.removeForGood(['q'])
  assert.deepEqual([disk.rows('mattcut-versions', 'kept').map(({ projects }) => projects), written()], [[['p']], ['put']])
  await page.project.deleteProject(id)
  await page.project.removeForGood([id])
  assert.deepEqual([written(), disk.rows('mattcut-versions', 'kept')], [['put', 'delete'], []])
})
test('a project that cannot be tidied up at the start does not stop the others', async () => {
  const disk = new MadeUpDisk(), sides = [await setup(withFiles('p', 'one'), disk), await setup(withFiles('q', 'two'), disk), await setup(withFiles('r', 'three'), disk)]
  for (const { session } of sides) await command(session, (p) => ({ ...p, clips: [] }))
  disk.databases.get('mattcut-studio')!.tables.get('projects')!.rows.clear()
  const [{ page }] = sides, met: string[] = []
  await page.keeper.start(async (id, work) => {
    met.push(id)
    if (met.length === 1) throw Error('Made up.')
    await work()
  })
  assert.equal(met.length, 3)
  for (const [i, id] of met.entries()) assert.equal((await listed(page, id)).length, i ? 0 : 1)
  assert.equal(kept(disk).length, 1)
})
test('a page that starts while another one is about to drop a file leaves the kept one alone', async () => {
  const p = await setup(withFiles('p', 'one')), { disk, page, session, id } = p, before = await whole(page, session.project), other = await startPage(disk)
  const version = (await command(session, sets(2)))!
  await edit(session, drops('one'))
  await undoUncompared(p)
  assert.deepEqual(kept(disk), ['one'])
  const next = page.project.recordOf(drops('one')(session.project), session.revision + 1)
  await page.keeper.save(next, false, async () => {
    await other.keeper.start(async () => {})
    disk.databases.get('mattcut-studio')!.tables.get('projects')!.rows.set(id, { value: next, bytes: 0 })
  })
  assert.deepEqual(kept(disk), ['one'])
  assert.deepEqual(await whole(page, (await page.project.openVersion(id, version)).project), before)
})
/** Undoes the step that dropped "one". The project has it again, and it stays kept because it cannot be compared. */
async function undoUncompared({ disk, page, session, id }: Awaited<ReturnType<typeof setup>>) {
  reading.wait = async () => { if (disk.rows('mattcut-studio', 'projects').find((one) => one.id === id)!.clips.length === 3) reading.broken.add('one') }
  try {
    session.history(true)
    await session.saved()
    await page.keeper.idle()
  } finally {
    reading.wait = async () => {}
    reading.broken.clear()
  }
}
test('a copy that gives the project a new time does not let another page drop its kept file while it is saved without it', async () => {
  const p = await setup(withFiles('p', 'one')), { disk, page, session, id } = p, before = await whole(page, session.project), other = await startPage(disk)
  await page.project.saveProject(withFiles('q', 'two'))
  const version = (await command(session, sets(2)))!
  await edit(session, drops('one'))
  await undoUncompared(p)
  const next = page.project.recordOf(drops('one')(session.project), session.revision + 1)
  await page.keeper.save(next, false, async () => {
    await page.project.duplicateProject('q', id)
    await other.keeper.start(async () => {})
    disk.databases.get('mattcut-studio')!.tables.get('projects')!.rows.set(id, { value: next, bytes: 0 })
  })
  assert.deepEqual(kept(disk), ['one'])
  assert.deepEqual(await whole(page, (await page.project.openVersion(id, version)).project), before)
})
test('neither does a copy between the version of a command and its save', async () => {
  const p = await setup(withFiles('p', 'one')), { disk, page, session, id } = p, before = await whole(page, session.project), other = await startPage(disk)
  await page.project.saveProject(withFiles('q', 'two'))
  const version = (await command(session, sets(2)))!
  await edit(session, drops('one'))
  await undoUncompared(p)
  let turn = 0
  await command(session, drops('one'), {
    async rest() {
      // It is asked for before the version and after it.
      if (++turn !== 2) return
      await page.project.duplicateProject('q', id)
      await other.keeper.start(async () => {})
      assert.deepEqual(kept(disk), ['one'])
    },
  })
  assert.equal(turn, 2)
  assert.deepEqual(kept(disk), ['one'])
  assert.deepEqual(await whole(page, (await page.project.openVersion(id, version)).project), before)
})
for (const both of [false, true]) test(`a page that starts while ${both ? 'two projects are' : 'one of two projects is'} about to drop a shared file leaves the kept one alone`, async () => {
  const p = await setup(withFiles('p', 'one')), { disk, page, session, id } = p
  const q = await setup(withFiles('q', 'one'), disk), sides = [p, q], other = await startPage(disk), versions: string[] = []
  const states = await Promise.all(sides.map((side) => whole(side.page, side.session.project)))
  for (const side of sides) versions.push((await command(side.session, sets(2)))!)
  for (const side of sides) await edit(side.session, drops('one'))
  for (const side of sides) await undoUncompared(side)
  const next = page.project.recordOf(drops('one')(session.project), session.revision + 1)
  await page.keeper.save(next, false, async () => {
    if (both) await edit(q.session, drops('one'))
    await other.keeper.start(async () => {})
    disk.databases.get('mattcut-studio')!.tables.get('projects')!.rows.set(id, { value: next, bytes: 0 })
  })
  assert.deepEqual(kept(disk), ['one'])
  for (const [i, side] of sides.entries()) assert.deepEqual(await whole(page, (await page.project.openVersion(side.id, versions[i])).project), states[i])
})
test('a kept file with one stamp for all projects is let go of only by the project that the stamp names, and by every project after a start', async () => {
  for (const names of [['p'], ['p', 'q']]) for (const owner of [...names, 'nobody']) {
    const disk = new MadeUpDisk(), sides: Awaited<ReturnType<typeof setup>>[] = [], label = `${names} ${owner}`
    for (const name of names) sides.push(await setup(withFiles(name, 'one'), disk))
    const states = await Promise.all(sides.map(({ page, session }) => whole(page, session.project)))
    for (const { session } of sides) await command(session, sets(2))
    for (const { session } of sides) await edit(session, drops('one'))
    for (const side of sides) await undoUncompared(side)
    const { rows } = disk.databases.get('mattcut-versions')!.tables.get('kept')!, [[key, { value }]] = rows, { stamps, ...note } = value as { stamps: Record<string, string> }
    rows.set(key, { value: { ...note, stamp: stamps[owner] ?? crypto.randomUUID() }, bytes: 0 })
    const projects = () => disk.rows('mattcut-versions', 'kept').flatMap((one) => one.projects as string[]), left = names.filter((name) => name !== owner)
    const same = async (page = sides[0].page) => {
      for (const [i, { id }] of sides.entries()) assert.deepEqual(await whole(page, (await page.project.openVersion(id, (await listed(page, id))[0])).project), states[i], label)
    }
    // Every project is open, so the start only compares.
    await (await startPage(disk)).keeper.start(async () => {})
    assert.deepEqual(projects(), left, label)
    // Nothing but a change of the note writes it in the new way.
    assert.deepEqual(disk.rows('mattcut-versions', 'kept').map((one) => 'stamp' in one), left.length ? [owner === 'nobody'] : [], label)
    await same()
    const next = await startPage(disk)
    await next.keeper.start(alone)
    assert.deepEqual([projects(), kept(disk)], [[], []], label)
    await same(next)
  }
})
test('a drop that was under way counts also in a kept file with one stamp for all projects', async () => {
  const p = await setup(withFiles('p', 'one')), { disk, page, session, id } = p, before = await whole(page, session.project)
  const version = (await command(session, sets(2)))!
  await edit(session, drops('one'))
  await undoUncompared(p)
  const table = disk.databases.get('mattcut-versions')!.tables.get('kept')!, [[key, { value }]] = table.rows, { stamps: _, ...note } = value as { stamps: unknown }
  // The record that is there now, and the one before it.
  for (const [revision, left] of [[session.revision, ['one']], [session.revision - 1, []]] as const) {
    const [{ changed: updated }] = disk.rows('mattcut-studio', 'projects')
    table.rows.set(key, { value: { ...note, stamp: `${id} ${updated} ${revision} ${crypto.randomUUID()}` }, bytes: 0 })
    await (await startPage(disk)).keeper.start(async () => {})
    assert.deepEqual(kept(disk), left)
    assert.deepEqual(await whole(page, (await page.project.openVersion(id, version)).project), before)
  }
})
test('versions are the same when the browser has let go of some files, and only more is read', async () => {
  const { WeakRef: Real } = globalThis, gone = new Set<string>()
  const run = async (...lost: string[]) => {
    for (const one of lost) gone.add(one)
    const { disk, page, session, id } = await setup(withFiles('p', 'one', 'same@x', 'two@x', 'three@x')), found: unknown[] = []
    reading.bytes.clear()
    const look = async () => {
      await page.keeper.idle()
      const versions = await Promise.all((await listed(page, id)).map(async (one) => whole(page, (await page.project.openVersion(id, one)).project)))
      found.push([versions, kept(disk), await whole(page, session.project)])
      await checkFiles(page, disk, 'gone')
    }
    await command(session, sets(2))
    await look()
    // The project is read once more beside the session.
    await page.project.restore(id)
    await edit(session, drops('two@x', 'one'))
    await look()
    await command(session, both(drops('same@x'), adds('same@y')))
    await look()
    session.history(true)
    await session.saved()
    await look()
    await session.restore((await listed(page, id)).at(-1)!)
    await session.saved()
    await look()
    // An entry whose file is gone goes with the next one.
    assert.ok([...page.keeper['contents'].values()].filter((one) => !one.deref()).length <= 1)
    gone.clear()
    return { text: JSON.stringify(found).replace(/clip-\d+/g, 'clip'), read: [...reading.bytes.values()].reduce((sum, one) => sum + one, 0), page, id }
  }
  globalThis.WeakRef = class<T extends object> {
    constructor(private readonly value: T) {}
    deref() { return gone.has((this.value as { content?: string }).content ?? '') ? undefined : this.value }
  } as unknown as WeakRefConstructor
  try {
    const all = await run()
    for (const lost of [['same@x'], ['one', 'three@x'], ['one', 'same@x', 'same@y', 'two@x', 'three@x']]) {
      const some = await run(...lost)
      assert.equal(some.text, all.text, lost.join())
      assert.ok(some.read > all.read, `${lost}: ${some.read} ${all.read}`)
    }
  } finally {
    globalThis.WeakRef = Real
  }
})
test('two saves in the same millisecond do not mix up files with the same key', async (t) => {
  const now = Date.now()
  t.mock.method(Date, 'now', () => now)
  const { page, session, id } = await setup(withFiles('same-time', 'x@1'))
  await edit(session, both(drops('x@1'), adds('x@2')))
  const state = await whole(page, session.project)
  await session.run('undo', {}, 'command')
  await session.saved()
  const [version] = await listed(page, id)
  assert.deepEqual(await whole(page, (await page.project.openVersion(id, version)).project), state)
})
