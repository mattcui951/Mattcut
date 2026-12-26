import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { MadeUpDisk } from './made-up-indexeddb'
import { alone, day, startPage, time, type Page } from './made-up-pages'
import { adds, both, checkFiles, command, drops, edit, kept, listed, open, sets, whole, withFiles, type Change } from './version-example'

/** The same numbers for the same seed. */
export function dice(seed: number) {
  return (sides: number) => {
    seed = (seed + 0x6d2b79f5) | 0
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) % sides
  }
}
/** The key of a file goes over a megabyte. The start of each of its 16 pieces is enough for these files. */
export function fasterKeys(t: TestContext) {
  const { digest } = crypto.subtle
  t.mock.method(crypto.subtle, 'digest', (name: string, data: Uint8Array) =>
    digest.call(crypto.subtle, name, Buffer.concat(Array.from({ length: 16 }, (_, i) => data.subarray(i && 8 + i * 65_536, 100 + i * 65_536)))))
}
const orders = 2000, parts = 4
/** Every fourth order, so that four files run beside each other. */
export const testOrders = (part: number) => test(`random orders of commands, edits, undo, restores, restarts and time, part ${part} of ${parts}`, async (t) => {
  fasterKeys(t)
  const disk = new MadeUpDisk(), pages = [await startPage(disk)]
  let restored = 0
  for (let seed = part - 1; seed < orders; seed += parts) restored += await order(seed, disk, pages)
  assert.ok(restored > 250, String(restored))
  assert.deepEqual(kept(disk), [])
})
/** One order. Each page meets a project only once, so an earlier page is as good as a new one. */
async function order(seed: number, disk: MadeUpDisk, pages: Page[]) {
  const roll = dice(seed), id = 'project-' + seed, contents = ['a', 'b', 'c', ...(seed % 8 ? ['d'] : ['s@1', 's@2', 's@3'])].map((one) => seed + one), log: string[] = []
  const some = () => contents[roll(contents.length)], states = new Map<string, string[]>(), start = time.ahead
  let at = 0, page = pages[0], restored = 0
  await page.project.saveProject(withFiles(id, some(), some()))
  let { session } = await open(page, id)
  /** What the store must know: each version with its time, and the last change by a command. */
  let list: { id: string; time: number; last?: number; from?: string }[] = []
  const change = (): Change => both(roll(2) ? adds(some()) : drops(some()), roll(3) ? sets(1 + roll(1000) / 100) : roll(2) ? adds(some()) : drops(some(), some()))
  const trimmed = (starting = false) => list.filter((one, i) => {
    const spared = one.id === list[0].from, young = time.ahead - one.time <= 30 * day
    return (i < 3 || spared) && (young || (spared && !starting))
  })
  for (let step = 0; step < 14; step++) {
    const what = roll(12), before = await whole(page, session.project), label = () => `seed ${seed}: ${log.join(', ')}`
    const due = !list[0] || list[0].last !== session.revision || time.ahead - list[0].time >= day
    if (what < 4) {
      log.push('command')
      const undo = roll(4) === 0 && session.canUndo
      const made = undo ? (await session.run('undo', {}, 'command'), await session.saved(), (await page.keeper.list(id))[0].id) : await command(session, change())
      assert.equal(undo ? made !== list[0]?.id : !!made, due, label())
      if (due) {
        list.unshift({ id: made!, time: time.ahead })
        states.set(made!, before)
      }
      list[0].last = session.revision
      list = trimmed()
    } else if (what < 7) {
      log.push('edit')
      await edit(session, change())
      list = trimmed()
    } else if (what === 7 && (session.canUndo || session.canRedo)) {
      log.push('undo')
      session.history(session.canUndo)
      await session.saved()
      list = trimmed()
    } else if (what === 8 && list.length) {
      const { id: from } = list[roll(list.length)], origin = roll(2) ? 'command' : 'person'
      log.push('restore ' + origin)
      const made = await session.restore(from, origin)
      await session.saved()
      restored++
      assert.deepEqual(await whole(page, session.project), states.get(from), label())
      list.unshift({ id: made!, time: time.ahead, from, ...(origin === 'command' && { last: session.revision }) })
      states.set(made!, before)
      list = trimmed()
    } else if (what === 9) {
      log.push('restart')
      await page.keeper.idle()
      page = pages[++at] ??= await startPage(disk)
      ;({ session } = await open(page, id))
      await page.keeper.start(alone)
      list = trimmed(true)
      assert.deepEqual(await whole(page, session.project), before, label())
    } else {
      time.ahead += [day / 3, day, 12 * day][roll(3)]
      log.push('time')
      continue
    }
    if (roll(2)) continue
    await page.keeper.idle()
    assert.deepEqual(await listed(page, id), list.map((one) => one.id), label())
    for (const one of list) assert.deepEqual(await whole(page, (await page.project.openVersion(id, one.id)).project), states.get(one.id), label())
    await checkFiles(page, disk, label())
  }
  await page.keeper.idle()
  await page.project.deleteProject(id)
  await page.project.removeForGood([id])
  assert.deepEqual([await listed(page, id), disk.rows('mattcut-versions', 'kept').filter(({ projects }) => projects.includes(id))], [[], []])
  assert.ok(start <= time.ahead)
  return restored
}
