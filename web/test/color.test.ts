import assert from 'node:assert/strict'
import { test } from 'node:test'
import { colorGrade } from '../src/color'
import { gradePixels } from './reference-2d'
import { resolveVisual } from '../src/render-composition'

test('legacy grades resolve at full strength and None preserves manual corrections', () => {
  const manual = { brightness: 1.2, contrast: 0.8, exposure: 0.25, saturation: 0.6, hue: 15 } as const
  const full = colorGrade(resolveVisual({ ...manual, filter: 'warm' }))
  const none = colorGrade(resolveVisual({ ...manual, filter: 'none' }))
  const zero = colorGrade(resolveVisual({ ...manual, filter: 'warm', filterStrength: 0 }))
  assert.equal(full.amount, 1)
  assert.equal(full.graded.sepia, 0.35)
  assert.equal(none.amount, 0)
  assert.equal(zero.amount, 0)
  assert.deepEqual(zero.baseline, none.baseline)
})

test('software rendering mixes the two grades and preserves pixel transparency', () => {
  const color = [86, 117, 185, 132]
  const pixels = (filterStrength: number) => {
    const data = Uint8ClampedArray.from(color)
    gradePixels(data, colorGrade(resolveVisual({ filter: 'mono', brightness: 1.1, filterStrength })))
    return [...data]
  }
  const baseline = pixels(0)
  const full = pixels(1)
  const blended = pixels(0.5)
  assert.notDeepEqual(baseline, color)
  assert.equal(full[0], full[1])
  assert.equal(full[0], full[2])
  assert.equal(blended[3], color[3])
  for (let channel = 0; channel < 3; channel++) {
    assert.ok(Math.abs(blended[channel] - (baseline[channel] + full[channel]) / 2) <= 1)
  }
})
