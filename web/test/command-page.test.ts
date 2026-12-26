import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import type { Answer } from '../src/commands/answering'
import { carryOut } from '../src/commands/page'
import type { Port } from '../src/commands/port'
import { Sessions } from '../src/commands/sessions'
import { Owner } from '../src/owner'
import { pace } from '../src/pace'
import { browser } from './made-up-locks'
import { madeUpStore } from './made-up-store'

const alone = { window: false, busy: false }
const pages = browser(), sessions = new Sessions(madeUpStore(), (asked) => new Owner(asked, pages.channel(), pages.locks), async () => false)
const say = async (words: string[], state = alone) => await carryOut({ words, ...state }, undefined, sessions) as Answer
const saved = (name: string) => readFileSync(new URL('./saved/' + name, import.meta.url), 'utf8').replaceAll('\r\n', '\n').trimEnd()

test('help and commands answer on standard output', async () => {
  assert.deepEqual(await say([]), { code: 0, output: saved('help.txt'), error: '' })
  assert.deepEqual(await say(['help']), (await say([])))
  assert.deepEqual(JSON.parse((await say(['commands', '--json'])).output), JSON.parse(saved('commands.json')))
})

test('an error is a text on standard error, and with --json an object on standard output too', async () => {
  assert.deepEqual(await say(['spilt']), { code: 2, output: '', error: 'Error: There is no command "spilt".\nDid you mean "split"?' })
  const both = await say(['state', '--project', 'current', '--json'])
  assert.deepEqual([both.code, both.error], [3, 'Error: No project is open in a window.\nUse mattcut projects to find one.'])
  assert.deepEqual(JSON.parse(both.output), { ok: false, command: 'state', code: 3, message: 'No project is open in a window.', hint: 'Use mattcut projects to find one.' })
  assert.equal(JSON.parse((await say(['spilt', '--json'])).output).code, 2)
  assert.equal((await say(['spilt', '--', '--json'])).output, '')
})

test('with --json nothing outside of ASCII is written', async () => {
  const { output, error } = await say(['中文 😀 é', '--json'])
  assert.match(output, /^[\0-\x7f]+$/)
  assert.equal(JSON.parse(output).message, 'There is no command "中文 😀 é".')
  assert.match(error, /中文 😀 é/)
})

test('words are checked before a project is looked for', async () => {
  assert.equal((await say(['split', '--project', 'x'])).code, 2)
  assert.deepEqual(await say(['import', 'a.mp4', '-', '--project', 'x']), { code: 2, output: '', error: 'Error: import takes files by path, not from standard input.' })
  assert.deepEqual(await say(['import', 'a.mp4', '--project', 'current']), { code: 3, output: '', error: 'Error: No project is open in a window.\nUse mattcut projects to find one.' })
})

test('quit closes MattCut only without a window and without another command', async () => {
  assert.deepEqual(await say(['quit']), { code: 0, output: 'MattCut was closed.', error: '', quit: true })
  assert.deepEqual(JSON.parse((await say(['quit', '--json'])).output), { ok: true, command: 'quit', closed: true })
  assert.deepEqual(await say(['quit'], { window: true, busy: true }), { code: 4, output: '', error: 'Error: The MattCut window is open, so MattCut was not closed.' })
  assert.deepEqual(await say(['quit'], { window: false, busy: true }), { code: 4, output: '', error: 'Error: Another command is still running.' })
  for (const words of [['quit', 'now'], ['quit', '--', '--json']]) assert.deepEqual([(await say(words)).code, (await say(words)).quit], [2, undefined])
})

test('after much was written only commands that change something wait, and a stop leaves everything as it was', async () => {
  const { output, saved } = await say(['project', 'new', 'Held', '--json']), { project: { id } } = JSON.parse(output)
  assert.equal(saved, undefined, 'the made-up store writes nothing')
  await pace.save(2e9, async () => {})
  const state = await say(['state', '--project', id])
  assert.deepEqual([state.code, state.saved], [0, true])
  for (const words of [['projects'], ['project', 'versions', '--project', id], ['help']]) assert.equal((await say(words)).code, 0)
  for (const words of [['project', 'set', '--fps', '25', '--project', id], ['project', 'delete', '--project', id], ['project', 'new', 'Other']]) {
    const stop = new AbortController(), port = { signal: stop.signal } as Port
    let ended = false
    const held = (carryOut({ words, ...alone }, port, sessions) as Promise<Answer>).finally(() => { ended = true })
    await new Promise((done) => setTimeout(done, 50))
    assert.equal(ended, false, words.join(' '))
    // Nothing is held meanwhile, so the project can be read.
    assert.equal((await say(['state', '--project', id])).code, 0)
    stop.abort()
    assert.notEqual((await held).code, 0)
  }
  assert.equal((await say(['state', '--project', id])).output, state.output)
  assert.doesNotMatch((await say(['projects'])).output, /Other/)
})

test('only the desktop app has a function for commands, in the window too', () => {
  const kind = (address: string) => spawnSync(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', `
    Object.assign(globalThis, { location: new URL(${JSON.stringify(address)}), window: globalThis })
    // The editor itself does not load without a browser.
    process.on('unhandledRejection', () => {})
    await import('./src/start.ts')
    console.log(typeof window.mattcutCommand)
    process.exit()`], { cwd: fileURLToPath(new URL('..', import.meta.url)), encoding: 'utf8' }).stdout.trim()
  assert.deepEqual(['https://example.com/mattcut/', 'https://example.com/mattcut/?commands=1', 'mattcut://app/mattcut/', 'mattcut://app/mattcut/?commands=1'].map(kind), ['undefined', 'undefined', 'function', 'function'])
})
