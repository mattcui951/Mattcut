import assert from 'node:assert/strict'
import { globSync, readFileSync } from 'node:fs'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { answer, failure } from '../src/commands/cli'
import { CommandError } from '../src/commands/command'
import { sentences } from '../src/commands/sentences'
import { updateItems } from '../src/selection'
import { Session } from '../src/session'
import { example } from './session-example'

const lock = 'Unlock it in the MattCut window and try again.'

test('every sentence of the table is still one of the editor', () => {
  const folder = fileURLToPath(new URL('../src/', import.meta.url))
  const code = globSync('**/*.{ts,tsx}', { cwd: folder }).filter((name) => !name.endsWith('sentences.ts')).map((name) => readFileSync(folder + name, 'utf8')).join('\n')
  for (const [editor] of sentences) for (const part of editor.split('*')) assert.ok(code.includes(part), editor)
})

test('the command line says every sentence in its own words, also in a step and in JSON', () => {
  for (const [editor, commands, hint] of sentences) {
    const said = editor.replace('*', 'a (1).mp4'), wanted = commands.replace('$1', 'a (1).mp4')
    assert.equal(failure('run', Error(said), false).text, `Error: ${wanted}${hint ? '\n' + hint : ''}`)
    const { message, hint: way } = JSON.parse(failure('run', new CommandError(1, `Step 2 (move): ${said}`), true).text)
    assert.deepEqual([message, way], [`Step 2 (move): ${wanted}`, hint])
    assert.ok(!sentences.some(([one]) => !one.includes('*') && wanted.includes(one)), wanted)
  }
  assert.equal(sentences.filter(([, , hint]) => hint === lock).length, 7)
})

test('notes, reasons and problems are said in the words of the command line too', () => {
  const problem = 'song.mp4 has no video. Add it as sound in Audio.', here = 'song.mp4 has no video. Import its sound as a WAV or MP3 file.'
  const failed = JSON.parse(failure('import', new CommandError(5, problem, undefined, [problem], problem), true).text)
  assert.deepEqual([failed.message, failed.problems, failed.cause], [here, [here], here])
  const text = (note: string) => answer({ command: 'import', project: { id: 'a', name: 'A' }, revision: 1, changed: true, ids: [], notes: [note], problems: [], removed: 0, moved: [] }, false)
  assert.equal(text('No beats found. Use M to mark beats.'), 'Done: import\nNo beats found.')
  assert.equal(text('No beats found.'), 'Done: import\nNo beats found.')
  assert.equal(text('Step 1 (import): Choose Cut to beat to sync footage.'), 'Done: import\nStep 1 (import): Beats were found in the music.')
})

test('the editor keeps its sentences, and a command that fails gives those of the command line', async () => {
  const session = new Session(async () => {})
  session.open(updateItems(example(), ['m2'], (item) => ({ ...item, locked: true })))
  const said = async (name: string, values: object, origin?: 'command') => session.run(name, values, origin).then(() => assert.fail(), (error: Error) => [error.message, failure(name, error, false).text])
  assert.deepEqual(await said('move', { item: 'm1', swap: 'next' }), ['Unlock both shots first.', 'Error: One of the two shots is locked.\n' + lock])
  assert.deepEqual(await said('delete', { item: 'm2' }, 'command'), ['Unlock the shot or video track first.', 'Error: The shot or the video track is locked.\n' + lock])
  assert.deepEqual(await said('trim', { item: 'm2', end: 3 }), ['Unlock this shot first.', 'Error: This shot is locked, or the shot that shows this compound clip is.\n' + lock])
  assert.deepEqual(await said('move', { item: 'm1', by: 1 }), ['Turn off the main track magnet to move shots freely.', 'Error: The main track magnet is on, so --by does not move shots of the main track. Use --to or --swap.'])
  assert.deepEqual(await said('split', { item: ['x', 'y'], at: 8 }), ['Nothing to split at the playhead.', 'Error: Nothing can be split at this time.'])
})
