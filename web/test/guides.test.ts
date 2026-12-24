import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createSequence, duplicateSequence, switchSequence } from '../src/sequences'
import { blank } from '../src/project'
import { rulerStep } from '../src/ruler'

test('ruler steps are 1, 2 or 5 times a power of ten, the smallest with 50 px between labels', () => {
  for (const [scale, step] of [[1, 50], [0.5, 100], [0.49, 200], [0.25, 200], [0.24, 500], [0.1, 500], [2.5, 20], [5, 10], [10, 5], [25, 2], [50, 1]])
    assert.equal(rulerStep(scale), step, String(scale))
})

test('every timeline has its own guides, and a duplicate takes them along', () => {
  const guides = [{ id: 'a', axis: 'x' as const, at: 0.25 }]
  const p = { ...blank(), guides }
  const copy = duplicateSequence(p, 'Copy', 0)
  assert.deepEqual(copy.guides, guides)
  assert.notEqual(copy.guides, guides)
  const empty = createSequence(p, 'Empty', 0)
  assert.equal(empty.guides, undefined)
  assert.equal(switchSequence(empty, 'main', 0).guides, guides)
})
