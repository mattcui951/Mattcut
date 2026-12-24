import assert from 'node:assert/strict'
import { test } from 'node:test'
import { previewDimensions } from '../src/render'

test('preview quality limits or divides the project resolution, never below 180', () => {
  const short = (resolution: 480 | 720 | 1080 | 1440 | 2160) =>
    (['auto', 'full', 'half', 'quarter'] as const).map((quality) => previewDimensions('1:1', resolution, quality).width)
  assert.deepEqual(short(480), [480, 480, 240, 180])
  assert.deepEqual(short(720), [720, 720, 360, 180])
  assert.deepEqual(short(1080), [1080, 1080, 540, 270])
  assert.deepEqual(short(1440), [1080, 1440, 720, 360])
  assert.deepEqual(short(2160), [1080, 2160, 1080, 540])
  assert.deepEqual(previewDimensions('9:16', 2160, 'half'), { width: 1080, height: 1920 })
})
