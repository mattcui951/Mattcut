import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readDevice } from '../src/output-device'

test('a damaged stored output device counts as the system default', () => {
  assert.deepEqual(readDevice('{"id":"a","name":"Speakers","more":1}'), { id: 'a', name: 'Speakers' })
  for (const saved of [null, '', 'x', 'null', '[]', '{"id":"a"}', '{"id":"","name":"b"}', '{"id":1,"name":"b"}']) assert.equal(readDevice(saved), undefined)
})
