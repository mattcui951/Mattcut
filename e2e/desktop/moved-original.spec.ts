import { changes, content, importAndMove, oneEdit, original, severalEdits } from '../moved'
import { expect } from '../studio'
import { test as base } from './app'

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
