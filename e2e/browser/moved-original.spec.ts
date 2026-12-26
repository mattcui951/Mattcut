import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { changes, content, importAndMove, oneEdit, original, severalEdits } from '../moved'
import { expect, test as base } from '../studio'

/** The browser of a person keeps its data on the disk. The usual page of the tests keeps it in memory, where a save does not read the media. */
const test = base.extend<{ original: string }>({
  original,
  context: async ({ playwright, launchOptions, viewport, baseURL }, use) => {
    const profile = mkdtempSync(join(tmpdir(), 'mattcut-browser-'))
    const context = await playwright.chromium.launchPersistentContext(profile, { ...launchOptions, viewport, baseURL, serviceWorkers: 'block' })
    await use(context)
    await context.close()
    rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
  },
})

for (const [how, change] of Object.entries(changes))
  test(`[ORIG-03] an edit is there after a reload when the original of an imported video was ${how}`, async ({ studio: s, original }) => {
    await importAndMove(s, original, change)
    await oneEdit(s)
    await s.page.reload()
    expect(await content(s)).toEqual({ ratio: '9:16', shots: 1, titles: [], whole: true })
  })

test('[ORIG-04] several edits are there after a reload when the original of an imported video was renamed', async ({ studio: s, original }) => {
  await importAndMove(s, original, changes.renamed)
  await severalEdits(s)
  await s.page.reload()
  expect(await content(s)).toEqual({ ratio: '9:16', shots: 2, titles: ['Holiday'], whole: true })
})
