import assert from 'node:assert/strict'
import { test } from 'node:test'
import { saveProblem } from '../src/draft-folder'

test('says why a copy could not be written', () => {
  const problem = (name: string) => saveProblem(new DOMException('From the browser.', name))
  assert.equal(problem('NotFoundError'), 'The folder is missing. Bring it back or choose another one.')
  assert.equal(problem('NoModificationAllowedError'), 'MattCut may not write there. Choose another folder.')
  assert.equal(problem('NotAllowedError'), 'MattCut may not write there. Choose another folder.')
  assert.equal(problem('QuotaExceededError'), 'There is not enough free space.')
  assert.equal(problem('InvalidStateError'), 'From the browser.')
  assert.equal(saveProblem(Error('Folder settings have changed.')), 'Folder settings have changed.')
  assert.equal(saveProblem(undefined), '')
})
