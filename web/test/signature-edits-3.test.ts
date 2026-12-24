import test from 'node:test'
import { randomEdits } from './signature-edits'

test('in 5,000 random edits, one that changes a picture of a part changes its signature (3 of 4)', () => randomEdits(3))
