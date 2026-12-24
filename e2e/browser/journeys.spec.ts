import { test, Studio } from '../studio'
import { journeys } from '../journeys'

for (const [name, journey] of Object.entries(journeys))
  test(`[journey] ${name}`, async ({ studio, context }) => {
    let latest = studio
    await journey(studio, async () => {
      await latest.page.close()
      latest = new Studio(await context.newPage())
      latest.problems = studio.problems
      await latest.watch()
      await latest.page.goto('')
      await latest.idle()
      return latest
    })
  })
