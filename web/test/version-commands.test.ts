import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Answer } from '../src/commands/answering'
import type { Project } from '../src/project'
import { browser } from './made-up-locks'
import { MadeUpDisk } from './made-up-indexeddb'
import { day, startPage } from './made-up-pages'
import { adds, edit, kept, open, sets, whole, withFiles } from './version-example'

type Commands = {
  page: typeof import('../src/commands/page'); sessions: typeof import('../src/commands/sessions'); window: typeof import('../src/commands/window')
  host: typeof import('../src/commands/host'); owner: typeof import('../src/owner')
}
/** The hidden page with one saved project, and the commands that it carries out. */
async function hidden(project: Project, disk = new MadeUpDisk()) {
  const page = await startPage(disk), made = browser(), names = () => made.locked
  const commands = await page.load<Commands['page']>('commands/page'), { Sessions } = await page.load<Commands['sessions']>('commands/sessions'), { Owner } = await page.load<Commands['owner']>('owner')
  await page.project.saveProject(project)
  const sessions = new Sessions(page.project, (asked) => new Owner(asked, made.channel(), made.locks), async () => false)
  const say = (line: string, more = {}) => commands.carryOut({ words: line.split(' '), window: false, busy: false, ...more }, undefined, sessions)
  return {
    disk, page, sessions, names, say,
    async text(line: string) {
      const { code, output, error } = await say(line) as Answer
      return [code, output || error]
    },
    async run(line: string) {
      const { code, output } = await say(line + ' --json') as Answer
      return { code, ...JSON.parse(output) }
    },
  }
}

test('versions are listed, and one comes back by its id or the start of it', async () => {
  const { page, say, text, run, disk } = await hidden(withFiles('project-1', 'one')), id = 'project-1'
  assert.deepEqual(await text('project versions --project ' + id), [0, 'There are no saved versions.'])
  assert.deepEqual((await run('project versions --project ' + id)).result, { versions: [] })
  const before = await whole(page, (await page.project.restore(id)).project)
  const [clip] = (await page.project.restore(id)).project.clips.slice(-1)
  assert.equal((await run(`media remove --media ${clip.id} --project ${id}`)).code, 0)
  assert.equal((await run('project set --still-seconds 2 --project ' + id)).code, 0)
  const [version] = await page.keeper.list(id), listed = await run('project versions --project ' + id)
  assert.deepEqual([listed.project, listed.revision, listed.notes], [{ id, name: 'Example' }, 2, []])
  assert.deepEqual(listed.result, { versions: [{ id: version.id, time: new Date(version.time).toISOString(), why: 'command', length: 9 }] })
  assert.match((await text('project versions --project ' + id))[1] as string, new RegExp(`^${version.id.slice(0, 8)}  \\d{4}-\\d\\d-\\d\\d \\d\\d:\\d\\d  before changes by command  9 s$`))
  const answer = await run(`project restore --version ${version.id.slice(0, 8)} --project ${id}`), [made] = await page.keeper.list(id)
  assert.deepEqual([answer.code, answer.revision, answer.result, answer.notes], [0, 3, { changed: true, ids: [] }, [`The state before this is kept as version ${made.id}.`]])
  assert.deepEqual(await whole(page, (await page.project.restore(id)).project), before)
  assert.match((await text('project versions --project ' + id))[1] as string, /before a restore.*\n.*before changes by command/)
  assert.equal((await run('undo --project ' + id)).code, 0)
  assert.equal((await page.project.restore(id)).project.clips.length, 2)
  assert.deepEqual(kept(disk), ['one'])
  assert.equal(((await say('project restore --version ' + version.id + ' --project ' + id)) as Answer).output, `Done: project restore\nThe state before this is kept as version ${(await page.keeper.list(id))[0].id}.`)
})
test('a version that is not there, another revision and a full disk change nothing', async () => {
  const { page, text, run, disk } = await hidden(withFiles('project-1', 'one'))
  await run('project set --still-seconds 2 --project project-1')
  const [{ id }] = await page.keeper.list('project-1')
  for (const wanted of ['nothing', id.slice(0, 3), 'x'])
    assert.deepEqual(await text(`project restore --version ${wanted} --project project-1`), [3, `Error: There is no version "${wanted}".\nUse mattcut project versions to see them.`])
  assert.equal((await run(`project restore --version ${id} --if-revision 7 --project project-1`)).code, 4)
  assert.equal((await run(`project versions --if-revision 7 --project project-1`)).code, 4)
  assert.equal((await run('project restore --project project-1')).code, 2)
  assert.equal((await page.keeper.list('project-1')).length, 1)
  const clip = (await page.project.restore('project-1')).project.clips[2], before = await disk.content()
  disk.room = disk.used
  assert.deepEqual(await text(`media remove --media ${clip.id} --project project-1`), [5, 'Error: There is not enough free space to keep the earlier version, so nothing was changed.'])
  assert.deepEqual(await disk.content(), before)
})
test('an original from before an update has no versions, and its copy keeps the first one', async () => {
  const { page, disk, run, text, names } = await hidden(withFiles('project-1', 'one'))
  delete disk.rows('mattcut-studio', 'projects')[0].formatVersion
  assert.deepEqual(await text('project versions --project project-1'), [0, 'There are no saved versions.'])
  assert.equal((await run('project restore --version 12345678 --project project-1')).code, 3)
  assert.deepEqual([disk.rows('mattcut-studio', 'projects').length, disk.rows('mattcut-versions', 'versions').length, names()], [1, 0, []])
  const { project, code } = await run('project set --still-seconds 2 --project project-1')
  assert.deepEqual([code, (await page.keeper.list(project.id)).length, names()], [0, 1, [project.id]])
  assert.match((await text('project versions --project project-1'))[1] as string, new RegExp(project.id))
})
test('project duplicate writes no original of 1.2.0, neither the copied one nor the one that opens next', async () => {
  const { page, disk, run } = await hidden(withFiles('project-1', 'one')), row = () => disk.rows('mattcut-studio', 'projects').find(({ id }) => id === 'project-1')!
  // As 1.2.0 stored it, and newer than all copies.
  row().updated = Date.now() + day
  delete row().formatVersion
  delete row().changed
  const before = await disk.content(), copies: string[] = []
  for (const from of ['project-1', 'copy']) {
    assert.equal((await page.project.projects())[0].id, 'project-1')
    const { code, project } = await run('project duplicate --project ' + (from === 'copy' ? copies[0] : from))
    assert.equal(code, 0)
    copies.push(project.id)
  }
  const after = await disk.content(), own = (all: typeof after) => all.filter((one) => (one as string[])[2] === 'project-1')
  assert.deepEqual([own(after), after.filter((one) => (one as string[])[1] === 'projects').length], [own(before), 3])
})
test('versions of the project in the window are listed here, and put back there', async () => {
  const { page, say, run, disk } = await hidden(withFiles('project-1', 'one')), { session } = await open(page, 'project-1')
  await run('project set --still-seconds 2 --project project-1')
  const window = await startPage(disk), there = await open(window, 'project-1'), [{ id }] = await window.keeper.list('project-1')
  assert.equal(session.project.id, 'project-1')
  const more = { window: true, open: { id: 'project-1', name: 'Example' } }
  assert.equal(((await say('project versions --project current', more)) as Answer).code, 0)
  assert.deepEqual(await say(`project restore --version ${id} --project project-1`, more), { inWindow: 'project-1' })
  assert.deepEqual(await say(`project restore --version ${id} --project current`, more), { inWindow: null })
  const { host } = await window.load<Commands['host']>('commands/host'), { carryOut } = await window.load<Commands['window']>('commands/window')
  host.attach({ session: there.session, busy: () => false, open: async () => {}, settle: () => {}, mayClose: async () => true })
  await edit(there.session, adds('two'))
  const answer = await carryOut({ words: ['project', 'restore', '--version', id, '--project', 'current'], project: null, last: true }) as Answer
  assert.deepEqual([answer.code, there.session.project.clips.length, there.session.project.stillSeconds, there.session.origin], [0, 3, undefined, 'command'])
  await edit(there.session, sets(5))
  assert.equal((await window.keeper.list('project-1')).length, 2)
})
