import { strict as assert } from 'node:assert'
import { test } from 'node:test'
import { adjacentMarker, markerNear } from '../src/markers'

test('adjacent marker navigation chooses the closest distinct timestamp without wrapping', () => {
  const markers = [7, 2, 4, 0]
  assert.equal(adjacentMarker(markers, 4, -1), 2)
  assert.equal(adjacentMarker(markers, 4, 1), 7)
  assert.equal(adjacentMarker(markers, 7, 1), undefined)
  assert.equal(adjacentMarker(markers, 0, -1), undefined)
  assert.equal(adjacentMarker(markers, 1, -1), 0)
  assert.equal(adjacentMarker(markers, 3.999999999, 1), 7)
  assert.equal(adjacentMarker([], 0, 1), undefined)
})

test('the picker edits the closest marker within one frame', () => {
  assert.equal(markerNear([2.03, 2], 2.005, 30), 2)
  assert.equal(markerNear([0], 0.01, 30), 0)
  assert.equal(markerNear([0], 0.1, 30), undefined)
})
