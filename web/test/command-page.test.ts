import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { carryOut } from '../src/commands/page'

const alone = { window: false, busy: false }
const say = (words: string[], state = alone) => carryOut({ words, ...state })
const saved = (name: string) => readFileSync(new URL('./saved/' + name, import.meta.url), 'utf8').replaceAll('\r\n', '\n').trimEnd()

test('help and commands answer on standard output', () => {
  assert.deepEqual(say([]), { code: 0, output: saved('help.txt'), error: '' })
  assert.deepEqual(say(['help']), say([]))
  assert.deepEqual(JSON.parse(say(['commands', '--json']).output), JSON.parse(saved('commands.json')))
})

test('an error is a text on standard error, and with --json an object on standard output too', () => {
  assert.deepEqual(say(['spilt']), { code: 2, output: '', error: 'Error: There is no command "spilt".\nDid you mean "split"?' })
  const both = say(['state', '--project', 'x', '--json'])
  assert.deepEqual([both.code, both.error], [6, 'Error: This command is not ready yet.'])
  assert.deepEqual(JSON.parse(both.output), { ok: false, command: 'state', code: 6, message: 'This command is not ready yet.' })
  assert.equal(JSON.parse(say(['spilt', '--json']).output).code, 2)
  assert.equal(say(['spilt', '--', '--json']).output, '')
})

test('with --json nothing outside of ASCII is written', () => {
  const { output, error } = say(['中文 😀 é', '--json'])
  assert.match(output, /^[\0-\x7f]+$/)
  assert.equal(JSON.parse(output).message, 'There is no command "中文 😀 é".')
  assert.match(error, /中文 😀 é/)
})

test('words are checked before a command is refused as not ready', () => {
  assert.equal(say(['split', '--project', 'x']).code, 2)
  assert.deepEqual(say(['import', 'a.mp4', '-', '--project', 'x']), { code: 2, output: '', error: 'Error: import takes files by path, not from standard input.' })
  assert.equal(say(['run', '-', '--project', 'x']).code, 6)
})

test('quit closes MattCut only without a window and without another command', () => {
  assert.deepEqual(say(['quit']), { code: 0, output: 'MattCut was closed.', error: '', quit: true })
  assert.deepEqual(JSON.parse(say(['quit', '--json']).output), { ok: true, command: 'quit', closed: true })
  assert.deepEqual(say(['quit'], { window: true, busy: true }), { code: 4, output: '', error: 'Error: The MattCut window is open, so MattCut was not closed.' })
  assert.deepEqual(say(['quit'], { window: false, busy: true }), { code: 4, output: '', error: 'Error: Another command is still running.' })
  for (const words of [['quit', 'now'], ['quit', '--', '--json']]) assert.deepEqual([say(words).code, say(words).quit], [2, undefined])
})
