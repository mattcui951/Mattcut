import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Session } from '../src/session'
import { MadeUpDisk, type MadeUpPage } from './made-up-indexeddb'
import { day, startPage, time, type Page } from './made-up-pages'
import { adds, both, checkFiles, command, drops, edit, kept, listed, open, sets, whole, withFiles, type Change } from './version-example'
import { dice, fasterKeys } from './version-orders'

const orders = 1000, parts = 4
/** Every fourth order, so that four files run beside each other. */
export const testSharedOrders = (part: number) => test(`random orders of projects that share files, with other pages that start in between, part ${part} of ${parts}`, async (t) => {
  fasterKeys(t)
  const disk = new MadeUpDisk(), pages: Page[] = [], done = { restored: 0, between: 0 }
  while (pages.length < 30) pages.push(await startPage(disk))
  for (let seed = part - 1; seed < orders; seed += parts) await order(seed, disk, pages, done)
  assert.ok(done.restored > 50 && done.between > 1000, JSON.stringify(done))
  assert.deepEqual(kept(disk), [])
})

/** A project, the page that has it open, and what the store must know: its versions, newest first, each with the state it has to give back. */
type Side = { id: string; page: Page; session?: Session; busy: boolean; list: { id: string; time: number; last?: number; from?: string; state: string[] }[] }

/** One order. Each page is new to the projects of an order, so one of an earlier order is as good as a new one. */
async function order(seed: number, disk: MadeUpDisk, pages: Page[], done: { restored: number; between: number }) {
  const roll = dice(seed), contents = (seed % 8 ? ['a', 'b', 'c'] : ['a', 's@1', 's@2']).map((one) => seed + one), log: string[] = [], sides: Side[] = []
  const some = () => contents[roll(contents.length)], label = () => `seed ${seed}: ${log.join(', ')}`
  let used = 0
  const newPage = () => pages[used++]
  const add = async (id: string) => {
    const page = newPage()
    sides.push({ id, page, session: (await open(page, id)).session, busy: false, list: [] })
  }
  const copy = async ({ id, page }: Side) => {
    const made = await page.project.duplicateProject(id, id)
    await add(made.id)
  }
  const change = (): Change => both(roll(3) ? drops(some()) : adds(some()), roll(3) ? sets(1 + roll(1000) / 100) : roll(2) ? adds(some()) : drops(some(), some()))

  /** The projects that a starting page has for itself at the moment. */
  const taken = new Set<string>()
  const start = async () => newPage().keeper.start(async (id, work) => {
    if (taken.has(id) || sides.some((side) => side.id === id && (side.session || side.busy))) return
    taken.add(id)
    await work().finally(() => taken.delete(id))
  })
  const act = async (side: Side) => {
    const { id, page, session } = side, name = String.fromCharCode(112 + sides.indexOf(side)), what = roll(14)
    side.busy = true
    const add = (made: string, state: string[], from?: string) => side.list.unshift({ id: made, time: time.ahead, state, ...(from && { from }) })
    if (!session) {
      log.push(name + ' opens')
      side.page = newPage()
      side.session = (await open(side.page, id)).session
    } else {
      const before = await whole(page, session.project), newest = side.list[0], due = !newest || newest.last !== session.revision || time.ahead - newest.time >= day
      if (what < 4) {
        const undo = roll(4) === 0 && session.canUndo
        log.push(name + (undo ? ' undo by command' : ' command'))
        const made = undo ? (await session.run('undo', {}, 'command'), await session.saved(), (await page.keeper.list(id))[0].id) : await command(session, change())
        assert.equal(undo ? made !== newest?.id : !!made, due, label())
        if (due) add(made!, before)
        side.list[0].last = session.revision
      } else if (what < 8) {
        log.push(name + ' edit')
        await edit(session, change())
      } else if (what < 10 && (session.canUndo || session.canRedo)) {
        const undo = session.canUndo && (!session.canRedo || roll(3) > 0)
        log.push(name + (undo ? ' undo' : ' redo'))
        session.history(undo)
        await session.saved()
      } else if (what === 10 && newest) {
        const { id: from, state } = side.list[roll(side.list.length)], origin = roll(2) ? 'command' : 'person'
        log.push(`${name} restore ${origin}`)
        const made = await session.restore(from, origin)
        await session.saved()
        done.restored++
        assert.deepEqual(await whole(page, session.project), state, label())
        add(made!, before, from)
        if (origin === 'command') side.list[0].last = session.revision
      } else if (what === 11) {
        log.push(name + ' closes')
        side.session = undefined
      } else if (what === 12 && sides.length < 3) {
        log.push(name + ' copy')
        await copy(side)
      } else if (what === 13 && sides.length > 1) {
        log.push(name + ' deleted')
        await remove(side)
      }
      side.list = side.list.filter((one, i) => i < 3 || one.id === side.list[0].from)
    }
    side.busy = false
  }
  const remove = async (side: Side) => {
    sides.splice(sides.indexOf(side), 1)
    // A copy moves the time of its project on by a millisecond, and a save after the deletion would count.
    await new Promise((done) => setTimeout(done, 3))
    await side.page.project.deleteProject(side.id)
    await side.page.project.removeForGood([side.id])
  }

  // Before some transactions another project goes on, or another page starts, and also between the transactions of those.
  const paused = new Set<MadeUpPage>()
  let count = Infinity
  disk.between = (base) => {
    if (--count || paused.size > 1 || paused.has(base)) return
    return (async () => {
      paused.add(base)
      done.between++
      const free = sides.filter((side) => !side.busy && !taken.has(side.id) && !paused.has(side.page.base))
      log.push('[')
      count = 1 + roll(12)
      if (free.length && roll(2)) await act(free[roll(free.length)])
      else {
        log.push('start')
        await start()
      }
      log.push(']')
      count = roll(2) ? 1 + roll(12) : Infinity
      paused.delete(base)
    })()
  }
  const check = async (strict = false) => {
    for (const { id, page, list } of sides) {
      assert.deepEqual(await listed(page, id), list.map((one) => one.id), label())
      for (const one of list) assert.deepEqual(await whole(page, (await page.project.openVersion(id, one.id)).project), one.state, label())
    }
    if (strict) await checkFiles(pages[0], disk, label(), strict)
  }

  const first = newPage()
  for (const id of ['project-' + seed, 'other-' + seed].slice(roll(2))) {
    await first.project.saveProject(withFiles(id, some(), some()))
    await add(id)
  }
  await copy(sides[0])
  for (let step = 0; step < 12; step++) {
    if (roll(8) === 0) {
      time.ahead += [day / 3, day][roll(2)]
      log.push('time')
    }
    count = 1 + roll(12)
    if (roll(6)) await act(sides[roll(sides.length)])
    else {
      log.push('start')
      await start()
    }
    // A comparison that goes on beside the work can be the one that waits.
    do {
      count = Infinity
      await new Promise((done) => setImmediate(done))
    } while (paused.size)
    if (roll(3) === 0) await check()
  }
  const rest = async () => {
    for (const { keeper } of pages) await keeper.idle()
    for (const { id, page } of sides) await page.keeper['check'](id)
  }
  for (const side of sides) if (!side.session) await act(side)
  await rest()
  await check()
  // As long as a project has two files with the same key, both stay kept for its versions.
  for (const { session } of sides) if (contents.slice(1).every((one) => one.includes('@') && session!.project.clips.some(({ file }) => (file as { content?: string } | undefined)?.content === one))) await edit(session!, drops(contents[1 + roll(2)]))
  await rest()
  await check(true)
  while (sides.length) await remove(sides[0])
  assert.deepEqual([kept(disk), disk.rows('mattcut-versions', 'kept'), disk.rows('mattcut-versions', 'versions')], [[], [], []], label())
  disk.between = undefined
}
