import assert from 'node:assert/strict'
import { test } from 'node:test'
import { betweenSamples } from '../src/audio'

test('a sound at the very beginning never starts before it, also with an offset between two samples', () => {
  const [start, offset] = betweenSamples(0, 1.00001, 2, 48000, 48000)
  assert.ok(start === 0)
  assert.ok(Math.abs(offset - 1.00001) <= 0.5 / 48000)
  // Later there is room for the place between two samples.
  const [later] = betweenSamples(1, 1.00001, 2, 48000, 48000)
  assert.ok(later < 1 && later > 1 - 1 / 48000)
})
