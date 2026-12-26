import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Pace } from '../src/pace'

/** A pace whose clock moves only by `go`. */
function made() {
  let now = 0, timers: { at: number; act: () => void }[] = []
  const pace = new Pace(() => now, (act, time) => void timers.push({ at: now + time, act }))
  const settle = () => new Promise((done) => setImmediate(done))
  return {
    pace,
    async go(time: number) {
      now += time
      const due = timers.filter(({ at }) => at <= now)
      timers = timers.filter(({ at }) => at > now)
      for (const { act } of due) act()
      await settle()
    },
    /** A change that begins now. `state` is waiting, or whether it waited, or why it was stopped. */
    async change(signal?: AbortSignal) {
      const change = { state: 'waiting' as unknown }
      void pace.wait(signal).then((waited) => { change.state = waited }, (error) => { change.state = error })
      await settle()
      return change
    },
  }
}
const write = async () => {}
const MB = 1_000_000

test('up to 1 GB without a pause no change waits, above it one waits until 2.5 seconds after the last save', async () => {
  const { pace, go, change } = made()
  for (let i = 0; i < 10; i++) {
    assert.equal((await change()).state, false)
    await pace.save(100 * MB, write)
    await go(300)
  }
  assert.equal((await change()).state, false)
  await pace.save(1, write)
  const first = await change(), second = await change()
  await go(2000)
  // A save meanwhile, such as that of another command, begins the pause anew.
  await pace.save(0, write)
  await go(2499)
  assert.deepEqual([first.state, second.state], ['waiting', 'waiting'])
  await go(1)
  assert.deepEqual([first.state, second.state], [true, true])
  await pace.save(1000 * MB, write)
  assert.equal((await change()).state, false, 'the sum began at 0 again')
})

test('a pause of its own begins the sum anew, and one that is too short does not', async () => {
  const { pace, go, change } = made()
  await pace.save(900 * MB, write)
  await go(2500)
  await pace.save(900 * MB, write)
  assert.equal((await change()).state, false)
  await go(2499)
  await pace.save(200 * MB, write)
  const held = await change()
  assert.equal(held.state, 'waiting')
  await go(2500)
  assert.equal(held.state, true)
  await pace.save(2000 * MB, write)
  await go(2500)
  assert.equal((await change()).state, false)
})

test('a save that takes long is no pause, also when it fails', async () => {
  const { pace, go, change } = made()
  let fail!: (error: Error) => void
  const save = pace.save(2000 * MB, () => new Promise<void>((_, failed) => { fail = failed }))
  save.catch(() => {})
  await go(10_000)
  const held = await change()
  await go(2000)
  fail(Error('full'))
  await assert.rejects(save, /full/)
  await go(2499)
  assert.equal(held.state, 'waiting')
  await go(1)
  assert.equal(held.state, true)
})

test('a stop ends the wait of its own command only', async () => {
  const { pace, go, change } = made(), stop = new AbortController()
  await pace.save(2000 * MB, write)
  const stopped = await change(stop.signal), other = await change()
  await go(1000)
  stop.abort(Error('left'))
  await go(0)
  assert.deepEqual([(stopped.state as Error).message, other.state], ['left', 'waiting'])
  await go(1500)
  assert.equal(other.state, true)
  await pace.save(2000 * MB, write)
  assert.equal(((await change(stop.signal)).state as Error).message, 'left')
})

test('while saves go on without a pause a change waits 6 seconds at most, and a new sum counts from there', async () => {
  const { pace, go, change } = made(), stop = new AbortController()
  await pace.save(2000 * MB, write)
  const held = await change(), stopped = await change(stop.signal)
  for (let second = 1; second < 6; second++) {
    await go(1000)
    await pace.save(100 * MB, write)
    if (second === 3) stop.abort(Error('left'))
  }
  await go(999)
  assert.deepEqual([held.state, (stopped.state as Error).message], ['waiting', 'left'])
  await go(1)
  assert.equal(held.state, true)
  await pace.save(1000 * MB, write)
  assert.equal((await change()).state, false)
  await pace.save(1, write)
  const next = await change()
  assert.equal(next.state, 'waiting')
  await go(2500)
  assert.equal(next.state, true)
})

test('it says once that something was saved', async () => {
  const { pace } = made()
  assert.equal(pace.take(), false)
  await pace.save(0, write)
  assert.deepEqual([pace.take(), pace.take()], [true, false])
})
