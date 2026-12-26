import { changes, content, importAndMove, oneEdit, openAndMove, original, severalEdits } from '../moved'
import { expect } from '../studio'
import { test as base } from './app'
import { Terminal } from './terminal'

const test = base.extend<{ original: string }>({ original })

for (const [how, change] of Object.entries(changes))
  test(`[ORIG-01] an edit is there after a restart when the original of an imported video was ${how}`, async ({ launch, original }) => {
    let s = await launch()
    await importAndMove(s, original, change)
    await oneEdit(s)
    await s.app.close()
    s = await launch(s.profile)
    expect(await content(s)).toEqual({ ratio: '9:16', shots: 1, titles: [], whole: true })
  })

test('[ORIG-02] several edits are there after a restart when the original of an imported video was renamed', async ({ launch, original }) => {
  let s = await launch()
  await importAndMove(s, original, changes.renamed)
  await severalEdits(s)
  await s.app.close()
  s = await launch(s.profile)
  expect(await content(s)).toEqual({ ratio: '9:16', shots: 2, titles: ['Holiday'], whole: true })
})

test('[ORIG-16] edits of an opened project file are there after a restart when that file was deleted', async ({ launch, original }) => {
  let s = await launch()
  await openAndMove(s, original, changes.deleted)
  await oneEdit(s)
  await s.app.close()
  s = await launch(s.profile)
  expect(await content(s)).toEqual({ ratio: '9:16', shots: 1, titles: [], whole: true })
})

test('[ORIG-12] a change by command and its version have the video after the original was deleted', async ({ launch, original }) => {
  const s = await launch(), t = new Terminal(s.profile)
  await importAndMove(s, original, changes.deleted)
  const [{ id: item }] = (await s.draft()).segments
  expect((await t.ask('split', '--item', item, '--at', '1', '--project', 'current')).code).toBe(0)
  await s.expectDraft(({ segments }) => segments.length, 2)
  const { result } = await t.ask('project', 'versions', '--project', 'current')
  expect((await t.ask('project', 'restore', '--version', result.versions[0].id, '--project', 'current')).code).toBe(0)
  await s.expectDraft(({ segments }) => segments.length, 1)
  expect(await content(s)).toMatchObject({ shots: 1, whole: true })
})
