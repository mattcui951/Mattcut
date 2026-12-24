import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readDefaults, startingDefaults } from '../src/new-project'

test('stored defaults are checked field by field', () => {
  const good = { ratio: '9:16', resolution: 1080, fps: 25, stillSeconds: 2.5, frameStep: 12, magnet: false, follow: { text: false, audio: true, overlay: false } }
  assert.deepEqual(readDefaults(JSON.stringify(good)), good)
  for (const damaged of [null, 'no json', '7', 'null', '[]']) assert.deepEqual(readDefaults(damaged), startingDefaults)
  const bad = { ratio: '4:3', resolution: 700, fps: 23, stillSeconds: 0, frameStep: 1.5, magnet: 'yes', follow: { text: 1, audio: false } }
  assert.deepEqual(readDefaults(JSON.stringify(bad)), { ...startingDefaults, follow: { text: true, audio: false, overlay: true } })
  assert.equal(readDefaults(JSON.stringify({ stillSeconds: 601 })).stillSeconds, 5)
  assert.equal(readDefaults(JSON.stringify({ frameStep: 121 })).frameStep, 5)
})
