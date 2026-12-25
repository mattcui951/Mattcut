import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Kept, Owner } from '../src/owner'
import { browser, settled } from './made-up-locks'

const late = Error('late')
/** Two pages. The second one answers with `asked`. */
function pages(asked: (id: string, owner: Owner) => Promise<void> = async (id, owner) => owner.letGo(id)) {
  const one = browser()
  const first = new Owner(async () => { throw new Kept() }, one.channel(), one.locks)
  const second: Owner = new Owner((id) => asked(id, second), one.channel(), one.locks)
  return { ...one, one, first, second }
}

test('a free project is taken without a word, and only once', async () => {
  const { one, first } = pages()
  await Promise.all([first.take('a', 100, late, assert.fail), first.take('a', 100, late, assert.fail)])
  await first.take('a', 100, late, assert.fail)
  assert.deepEqual([first.has('a'), one.locked, one.words], [true, ['a'], []])
  first.letGo('a')
  await settled()
  assert.deepEqual([first.has('a'), one.locked], [false, []])
  await first.take('a', 100, late)
  assert.equal(first.has('a'), true)
})

test('a project goes to the page that wants it only after the other one let go', async () => {
  let save = () => {}, waits = 0
  const { one, first, second } = pages(async (id, owner) => {
    await new Promise<void>((done) => { save = done })
    owner.letGo(id)
  })
  await second.take('a', 100, late)
  await second.take('b', 100, late)
  let got = false
  const taking = first.take('a', 5000, late, () => waits++).then(() => { got = true })
  await settled()
  assert.deepEqual([waits, got, second.has('a'), first.has('a')], [1, false, true, false])
  save()
  await taking
  assert.deepEqual([first.has('a'), second.has('a'), second.has('b'), one.locked], [true, false, true, ['a', 'b']])
})

test('a page that cannot save keeps the project and says why', async () => {
  const { one, first, second } = pages(() => Promise.reject(Error('The disk is full.')))
  await second.take('a', 100, late)
  await assert.rejects(first.take('a', 5000, late), (error) => error instanceof Kept && error.message === 'The disk is full.')
  assert.deepEqual([second.has('a'), first.has('a')], [true, false])
  await assert.rejects(second.take('b', 5000, late).then(() => first.take('b', 5000, late)), Kept)
  second.letGo('a')
  await first.take('a', 5000, late)
  assert.deepEqual(one.locked, ['a', 'b'])
})

test('after the limit the page gives up, and does not get the project later', async () => {
  const { one, first, second } = pages(() => new Promise(() => {}))
  await second.take('a', 100, late)
  await assert.rejects(first.take('a', 10, late), late)
  second.letGo('a')
  await settled()
  assert.deepEqual([first.has('a'), one.locked], [false, []])
})

test('when both pages want a project at the same moment one gets it and answers the other', async () => {
  const { first, second } = pages()
  const [mine, other] = await Promise.allSettled([first.take('a', 5000, late), second.take('a', 5000, late)])
  assert.equal(mine.status, 'fulfilled')
  assert.ok(other.status === 'rejected' && other.reason instanceof Kept && other.reason.reason === undefined)
  first.letGo('a')
  await settled()
  await Promise.all([second.take('a', 5000, late), first.take('a', 5000, late)])
  assert.deepEqual([first.has('a'), second.has('a')], [true, false])
})
