import assert from 'node:assert/strict'
import { test } from 'node:test'
import { MadeUpDisk } from './made-up-indexeddb'
import { startPage } from './made-up-pages'
import { edit, open, sets, withFiles } from './version-example'

type Row = Record<string, unknown> & { id: string }
/** What 1.2.0 finds: the records in the index on `updated`. */
const seenBy120 = (disk: MadeUpDisk) => disk.rows('mattcut-studio', 'projects').filter((row) => 'updated' in row).map(({ id }) => id).sort()
const rows = (disk: MadeUpDisk) => disk.databases.get('mattcut-studio')!.tables.get('projects')!.rows
/** Stores a project as an earlier MattCut did. An original is one of 1.2.0. */
function age(disk: MadeUpDisk, id: string, updated: number, original = false) {
  const { value, bytes } = rows(disk).get(id)!, { changed: _, formatVersion, revision, tracks, magnet, follow, ...record } = value as Row
  rows(disk).set(id, { value: { ...record, updated, ...(!original && { formatVersion, revision, tracks, magnet, follow }) }, bytes })
}

test('the list has projects with either field in order, whichever of them is the newest', async () => {
  const disk = new MadeUpDisk(), { project } = await startPage(disk), ids = async () => (await project.projects()).map(({ id }) => id)
  for (const id of ['a', 'b', 'c']) await project.saveProject(withFiles(id, id))
  const now = Date.now()
  age(disk, 'a', now - 1000)
  age(disk, 'b', now + 1000)
  assert.deepEqual(await ids(), ['b', 'c', 'a'])
  age(disk, 'b', now - 2000)
  assert.deepEqual(await ids(), ['c', 'a', 'b'])
  assert.deepEqual(seenBy120(disk), ['a', 'b'])
})
test('a project with the old field stays as it is when it is read, and its next save hides it from 1.2.0', async () => {
  const disk = new MadeUpDisk(), page = await startPage(disk)
  await page.project.saveProject(withFiles('one', 'media'))
  age(disk, 'one', 5)
  const before = rows(disk).get('one'), writes = disk.writes.length, { session } = await open(page, 'one')
  assert.deepEqual([rows(disk).get('one') === before, disk.writes.length, seenBy120(disk)], [true, writes, ['one']])
  await edit(session, sets(3))
  assert.deepEqual([seenBy120(disk), (await page.project.storedFiles('one')).length], [[], 1])
})
test('a new project is hidden from 1.2.0 from its first save', async () => {
  const disk = new MadeUpDisk(), { project } = await startPage(disk)
  await project.saveProject(withFiles('new', 'media'))
  assert.deepEqual([rows(disk).size, seenBy120(disk)], [1, []])
})
test('the upgraded copy of an original is hidden from 1.2.0 from its first save, and the original stays unchanged', async () => {
  const disk = new MadeUpDisk(), page = await startPage(disk)
  await page.project.saveProject(withFiles('original', 'media'))
  age(disk, 'original', 5, true)
  const before = rows(disk).get('original'), { project, revision } = await page.project.restore('original')
  await page.project.saveProject(project, revision)
  assert.notEqual(project.id, 'original')
  assert.deepEqual([seenBy120(disk), rows(disk).get('original') === before, rows(disk).size], [['original'], true, 2])
})
test('an original of 1.2.0 is not written when it is opened, edited, deleted, restored and duplicated', async () => {
  const disk = new MadeUpDisk(), page = await startPage(disk), { project } = page
  await project.saveProject(withFiles('original', 'media'))
  age(disk, 'original', 5, true)
  const before = rows(disk).get('original'), writes = disk.writes.length
  const same = (step: string) => assert.deepEqual([rows(disk).get('original') === before, seenBy120(disk)], [true, ['original']], step)
  const { session } = await open(page, 'original')
  await edit(session, sets(3))
  assert.equal((await project.restore(session.project.id)).project.stillSeconds, 3)
  same('opened and edited')
  await project.deleteProject('original')
  assert.equal((await project.projects()).find(({ id }) => id === 'original')!.deleted, true)
  same('deleted')
  await project.undelete('original')
  assert.equal((await project.projects()).find(({ id }) => id === 'original')!.deleted, false)
  same('restored')
  await project.duplicateProject('original', session.project.id)
  same('duplicated')
  assert.equal(rows(disk).size, 3)
  assert.deepEqual(disk.writes.slice(writes).filter((one) => one === 'put projects original'), [])
})
test('duplicate, delete and remove for good work with hidden projects', async () => {
  const disk = new MadeUpDisk(), { project } = await startPage(disk)
  for (const id of ['open', 'other']) await project.saveProject(withFiles(id, id))
  await project.duplicateProject('other', 'open')
  assert.deepEqual([seenBy120(disk), (await project.projects())[0].id], [[], 'open'])
  await project.deleteProject('other')
  assert.equal((await project.projects()).find(({ id }) => id === 'other')!.deleted, true)
  await project.removeForGood(['other'])
  assert.equal((await project.projects()).length, 2)
})
test('duplicate never writes an original of 1.2.0, also when it would open next, so the copy does', async () => {
  const disk = new MadeUpDisk(), { project } = await startPage(disk)
  for (const id of ['original', 'other']) await project.saveProject(withFiles(id, id))
  age(disk, 'original', Date.now() - 1000, true)
  age(disk, 'other', 5)
  const before = rows(disk).get('original'), next = (await project.projects()).find((one) => !one.original && !one.deleted)!.id
  assert.equal(next, 'original')
  const { id } = await project.duplicateProject('other', next)
  assert.deepEqual([rows(disk).get('original') === before, seenBy120(disk), (await project.projects())[0].id], [true, ['original', 'other'], id])
})
test('duplicate does not write an original that has an upgraded copy and is duplicated itself', async () => {
  const disk = new MadeUpDisk(), { project } = await startPage(disk)
  await project.saveProject(withFiles('original', 'media'))
  age(disk, 'original', 5, true)
  const upgraded = await project.restore('original')
  await project.saveProject(upgraded.project, upgraded.revision)
  await project.deleteProject(upgraded.project.id)
  const before = rows(disk).get('original')
  assert.equal((await project.projects()).find((one) => !one.original && !one.deleted), undefined)
  const { id } = await project.duplicateProject('original', 'original')
  assert.deepEqual([rows(disk).get('original') === before, seenBy120(disk), rows(disk).size, (await project.projects()).some((one) => one.id === id)], [true, ['original'], 3, true])
})
