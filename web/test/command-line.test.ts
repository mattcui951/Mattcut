import assert from 'node:assert/strict'
import { test } from 'node:test'
import { commands, find } from '../src/commands'
import { answer, failure, helpFor, parse } from '../src/commands/cli'
import { check, CommandError, keyFor, resolve, type Values } from '../src/commands/command'
import { Session } from '../src/session'
import { example, shot } from './session-example'
import { sameAsSaved } from './saved-text'

/** The words of a command line, with quotes as a shell reads them. */
const words = (line: string) => [...line.matchAll(/"([^"]*)"|(\S+)/g)].map(([, quoted, plain]) => quoted ?? plain)
const read = (line: string) => parse(words(line))
const refused = (line: string, code: number, message: RegExp, hint?: RegExp) =>
  assert.throws(() => read(line), (error: CommandError) => {
    assert.ok(error instanceof CommandError, String(error))
    assert.equal(error.code, code)
    assert.match(error.message, message)
    if (hint) assert.match(error.hint ?? '', hint)
    return true
  }, line)

test('every command says what it does, how it is typed and what each parameter is', () => {
  for (const { name, about, details = [], examples, parameters, changes, apply, history, read: reads } of commands) {
    for (const text of [about, ...details.filter((line) => !line.startsWith('Example')), ...parameters.map((one) => one.about)]) assert.match(text, /^[A-Z"-].*[.:]$/, `${name}: ${text}`)
    assert.ok(examples.length, name)
    for (const example of examples) {
      const [program, ...rest] = words(example)
      assert.equal(program, 'mattcut')
      assert.equal(parse(rest).command, name, example)
    }
    assert.ok(parameters.filter(({ positional }) => positional).length < 2, name)
    assert.equal(new Set(parameters.map((one) => one.name)).size, parameters.length)
    assert.ok(changes ? apply || history : reads, name)
    assert.ok(parameters.every((one) => one.type !== 'choice' || one.choices?.length), name)
  }
})

test('words become the command and its values', () => {
  assert.deepEqual(read('split --item a1b2,c3d4 --item=e5f6 --at 1:02.5 --project current --json --if-revision 4'), {
    command: 'split', values: { item: ['a1b2', 'c3d4', 'e5f6'], at: 62.5 }, project: 'current', json: true, ifRevision: 4, files: [],
  })
  assert.deepEqual(read('move --item a1b2 --by -0.5 --project current').values, { item: ['a1b2'], by: -0.5 })
  assert.deepEqual(read('media remove --media a1b2 --project x').command, 'media remove')
  assert.deepEqual(read('import a.mp4 --media-only b,c.png --project x'), { command: 'import', values: { files: ['a.mp4', 'b,c.png'], mediaOnly: true }, project: 'x', json: false, files: ['files'] })
  assert.deepEqual(read('import --project x -- --odd.mp4 --media-only').values, { files: ['--odd.mp4', '--media-only'] })
  assert.deepEqual(read('run - --project x'), { command: 'run', values: { file: '-' }, project: 'x', json: false, files: ['file'] })
  assert.deepEqual(read('project rename --project=x "a = b"').values, { name: 'a = b' })
  assert.deepEqual(read('move --item a1b2 --track "Overlay 2" --to 1:00:01 --project x').values, { item: ['a1b2'], track: 'Overlay 2', to: 3601 })
  assert.equal(parse([]).command, 'help')
  assert.deepEqual(read('help media remove').values, { command: 'media remove' })
  for (const command of ['move', 'media remove'])
    for (const line of ['--json ' + command, command + ' --json', command.replace(' ', ' --json ')])
      if (line.includes('--json')) assert.deepEqual([read('help ' + line).values, read('help ' + line).json], [{ command }, true], line)
  assert.deepEqual([read('help --json').values, read('help --json').json], [{}, true])
})

test('wrong words are refused with a code, a sentence and the nearest right word', () => {
  refused('spilt --at 1', 2, /no command "spilt"/, /"split"/)
  refused('media remvoe', 2, /no command/, /"media remove"/)
  refused('project', 2, /no command "project"/, /project/)
  refused('qqqqqqqqqqqq', 2, /no command/, /mattcut help/)
  refused('split --itme a1b2 --at 1 --project x', 2, /no parameter "--itme"/, /"--item"/)
  refused('split --item a1b2 --at --project', 2, /--at needs a time/)
  refused('split --item a1b2 --project x --at', 2, /--at needs a value/)
  refused('split --all=yes --at 1 --project x', 2, /takes no value/)
  refused('split --all --at 1 --at 2 --project x', 2, /only once/)
  refused('split --all --at 1:75 --project x', 2, /a time such as/)
  refused('split --all --at 1', 2, /needs --project/, /--project current/)
  refused('split a1b2 --at 1 --project x', 2, /does not take "a1b2"/)
  refused('split --item , --at 1 --project x', 2, /needs --item/)
  refused('project rename Summer trip --project x', 2, /only once/, /quotes/)
  refused('undo --project x --if-revision 1.5', 2, /whole number/)
  refused('project set --fps 31 --project x', 2, /one of these: .*30/)
  refused('help spilt', 2, /no command "spilt"/, /"split"/)
  refused('help media remove more', 2, /only once/)
})

test('ids can be shortened while only one fits, and a track goes by its name', () => {
  const p = { ...example(), overlays: [shot('abcd1111', 0, 1, { track: 'o1' }), shot('abcd2222', 2, 3, { track: 'o1' })] }
  const found = (values: Values, name = 'move') => resolve(p, find(name), check(find(name), values))
  assert.deepEqual(found({ item: ['abcd1', 'abcd1111'], by: 1 }).item, ['abcd1111'])
  assert.throws(() => found({ item: 'abcd', by: 1 }), (error: CommandError) => error.code === 2 && /abcd1111, abcd2222/.test(error.hint!))
  assert.throws(() => found({ item: 'abc', by: 1 }), (error: CommandError) => error.code === 3)
  assert.equal(found({ media: 'vide' }, 'add').media, 'video')
  assert.equal(found({ item: 'abcd1', track: 'overlay 2' }).track, 'o2')
  assert.equal(found({ item: 'abcd1', track: 'up' }).track, 'up')
})

test('answers are one object, or a line with the ids and then the notes', async () => {
  const session = new Session(() => Promise.resolve())
  session.open(example())
  const moved = await session.run('trim', { item: 'x', end: 5 }, 'command')
  assert.deepEqual(JSON.parse(answer(moved, true)), {
    ok: true, command: 'trim', project: { id: 'project-1', name: 'Example' }, revision: 1, result: { changed: true, ids: ['x'] },
    notes: ['The end stops at 4 s, because there is no more room or no more sound or picture.'],
  })
  assert.equal(answer(moved, false), 'Done: trim  x\nThe end stops at 4 s, because there is no more room or no more sound or picture.')
  assert.equal(answer(await session.run('project rename', { name: 'Example' }), false), 'Nothing changed.')
  const state = await session.run('state')
  assert.equal(JSON.parse(answer(state, true)).result.revision, 1)
  assert.match(answer(state, false), /^Example {2}project- {2}revision 1\n/)
  const error = new CommandError(3, 'There is no item.', 'Read state.')
  assert.deepEqual(failure('split', error, false), { code: 3, text: 'Error: There is no item.\nRead state.' })
  assert.deepEqual(JSON.parse(failure('split', error, true).text), { ok: false, command: 'split', code: 3, message: 'There is no item.', hint: 'Read state.' })
  for (const nothing of [null, undefined]) assert.deepEqual(failure('split', nothing, false), { code: 1, text: 'Error: ' + nothing })
  assert.deepEqual(failure('split', Error('Unlock this item first.'), false), { code: 1, text: 'Error: This item is locked.\nUnlock it in the MattCut window and try again.' })
})

test('no help shows a limit that is not there', () => {
  const all = [['help'], ['commands', '--json'], ...JSON.parse(helpFor(read('commands --json'))).result.commands.map(({ name }: { name: string }) => ['help', ...name.split(' ')])]
  assert.ok(all.length > commands.length + 10)
  for (const line of all) for (const text of [helpFor(parse(line)), helpFor(parse([...new Set([...line, '--json'])]))]) assert.doesNotMatch(text, /undefined|Infinity/, line.join(' '))
  assert.match(helpFor(read('help project restore')), /first characters of the id\. \(needed\)\n/)
  refused('project restore --project a --version ""', 2, /^--version needs at least 1 character\.$/)
  refused('project new ""', 2, /^name needs 1 to \d+ characters\.$/)
  const four = { ...find('split'), parameters: [{ name: 'word', type: 'text' as const, min: 4, about: 'A word.' }], valid: undefined }
  assert.throws(() => check(four, { word: 'abc' }), { message: '--word needs at least 4 characters.' })
})

test('the help comes from the entries and is the same as the saved texts', () => {
  const help = (...line: string[]) => helpFor(parse(line)) + '\n', overview = help('help')
  sameAsSaved('help.txt', overview)
  sameAsSaved('help-commands.txt', commands.map(({ name }) => help('help', ...name.split(' '))).join('\n---\n\n'))
  sameAsSaved('commands.json', JSON.stringify(JSON.parse(help('commands', '--json')), null, 2) + '\n')
  assert.ok(overview.split('\n').findIndex((line) => line === 'Commands') <= 12)
  for (const { name, parameters } of commands) {
    assert.ok(overview.includes(`\n  ${name} `), name)
    for (const one of parameters) assert.ok(help('help', name).includes(one.about), `${name}: ${keyFor(one.name)}`)
  }
  assert.match(help('help', 'run'), /"as".*\n[^]*\[\{ "command": "split"/)
})
