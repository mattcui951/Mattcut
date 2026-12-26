import assert from 'node:assert/strict'
import { test } from 'node:test'
import { answer } from '../src/commands/cli'
import type { Values } from '../src/commands/command'
import type { Project } from '../src/project'
import { Session, type Origin } from '../src/session'
import { madeUpFiles } from './made-up-files'
import { example } from './session-example'

/** Runs one command on the example, and gives the result with both kinds of answer. */
async function after(name: string, values: Values, more: Partial<Project> = {}, origin: Origin = 'command') {
  const session = new Session(() => Promise.resolve())
  session.open({ ...example(), ...more })
  const result = await session.run(name, values, origin, undefined, madeUpFiles().port)
  return { result, text: answer(result, false), json: JSON.parse(answer(result, true)) }
}
const steps = (...list: object[]) => ({ file: new File([JSON.stringify(list)], 'steps.json') })
const back = { command: 'move', item: 'm3', swap: 'previous' }, on = { ...back, swap: 'next' }

test('a swap names the linked items that went along, with their new starts', async () => {
  const { result, text, json } = await after('move', { item: 'm3', swap: 'previous' })
  const moved = [{ id: 'high', start: 2 }, { id: 'y', start: 8 }, { id: 's2', start: 8 }], said = 'Moved 3 linked items: high to 2 s, y to 8 s, s2 to 8 s.'
  assert.deepEqual([result.moved, result.removed], [moved, 0])
  assert.equal(text, 'Done: move  m3\n' + said)
  assert.deepEqual([json.result, json.notes], [{ changed: true, ids: ['m3'], moved }, [said]])
  const one = await after('move', { item: 'm3', swap: 'previous' }, { follow: { text: true, audio: false, overlay: false } })
  assert.equal(one.text, 'Done: move  m3\nMoved 1 linked item: high to 2 s.')
})

test('an item that the command moved itself is not named, and without linked items none is', async () => {
  const own = await after('move', { item: ['m3', 'high'], to: 0 })
  assert.deepEqual(own.result.ids, ['m3', 'high'])
  assert.deepEqual(own.result.moved.map(({ id }) => id).sort(), ['low', 's1', 's2', 'x', 'y', 'z'])
  const off = await after('move', { item: 'm3', swap: 'previous' }, { follow: { text: false, audio: false, overlay: false } })
  assert.deepEqual([off.result.moved, off.text, off.json.result, off.json.notes], [[], 'Done: move  m3', { changed: true, ids: ['m3'] }, []])
})

test('a delete names the later items that went along, and counts those of the deleted shot', async () => {
  const { result, text } = await after('delete', { item: 'm1' })
  assert.deepEqual([result.moved, result.removed], [[{ id: 'y', start: 2 }, { id: 's2', start: 2 }, { id: 'high', start: 3 }], 4])
  assert.equal(text, 'Done: delete  m1\nMoved 3 linked items: y to 2 s, s2 to 2 s, high to 3 s.\nRemoved 4 linked items.')
})

test('a run names each item once, with its last start, and none that is back in its place', async () => {
  assert.deepEqual((await after('run', steps(back, on))).result.moved, [])
  const { result, text, json } = await after('run', steps(back, back))
  assert.deepEqual(result.moved.map(({ id, start }) => [id, start]), [['high', 0], ['x', 4], ['low', 4], ['z', 5], ['s1', 5], ['y', 8], ['s2', 8]])
  // More than five are cut short in the sentence alone.
  const said = 'Moved 7 linked items: high to 0 s, x to 4 s, low to 4 s, z to 5 s, s1 to 5 s and 2 more.'
  assert.equal(text, 'Done: run  m3\n' + said)
  assert.deepEqual([json.result.moved, json.notes], [result.moved, [said]])
  const chosen = await after('run', steps(back, { command: 'trim', item: 'high', end: 4 }))
  assert.deepEqual([chosen.result.ids, chosen.result.moved.map(({ id }) => id)], [['m3', 'high'], ['y', 's2']])
  const gone = await after('run', steps(back, { command: 'delete', item: 'm2' }))
  assert.deepEqual([gone.result.moved, gone.result.removed], [[{ id: 'high', start: 2 }], 2])
})

test('the editor gets the same notes and the same number of removed items as before', async () => {
  const { result } = await after('delete', { item: 'm1' }, {}, 'person')
  assert.equal(result.moved.length, 3)
  assert.deepEqual([result.notes, result.problems, result.removed], [[], [], 4])
})
