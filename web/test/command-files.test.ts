import assert from 'node:assert/strict'
import { test } from 'node:test'
import { failure } from '../src/commands/cli'
import { CommandError } from '../src/commands/command'
import { converse, portOf, type Port } from '../src/commands/port'
import { Session } from '../src/session'
import { captions, madeUpFiles } from './made-up-files'
import { example } from './session-example'

const why = (work: Promise<unknown>) => work.then(() => assert.fail('It was carried out.'), (error: CommandError) => error)
const refusal = ({ code, message, hint }: CommandError) => [code, message, hint]
const empty = (name: string) => new File([], name)
function opened() {
  const saves: number[] = [], session = new Session(async (_, revision) => void saves.push(revision))
  session.open(example())
  return { session, saves }
}
const importing = (session: Session, files: string[], { port }: { port: Port }, values = {}) => session.run('import', { files, ...values }, 'command', undefined, { read: port.read, signal: port.signal })

test('files are imported by their paths, in one step', async () => {
  const { session } = opened(), files = madeUpFiles({ 'a b/中文.srt': captions('中文.srt'), 'C:/two.srt': captions('two.srt', 'Two') })
  const { changed, ids, problems } = await importing(session, ['a b/中文.srt', 'C:/two.srt'], files)
  assert.deepEqual([changed, ids.length, problems, files.log], [true, 2, [], ['read a b/中文.srt C:/two.srt']])
  assert.deepEqual(session.project.texts!.slice(2).map(({ text }) => text), ['One', 'Two'])
  await session.run('undo')
  assert.deepEqual([session.project.texts!.length, session.canUndo], [2, false])
})

test('when files cannot be read nothing is imported, and each of them is named in the order of the command', async () => {
  const { session, saves } = opened(), { project } = session
  const files = madeUpFiles({ 'good.srt': captions('good.srt'), 'bad.srt': new File(['x'], 'bad.srt'), 'song.mp3': empty('song.mp3'), 'clip.mp4': empty('clip.mp4'), folder: 'folder is a folder.' })
  const error = await why(importing(session, ['bad.srt', 'good.srt', 'song.mp3', 'none.mp4', 'folder', 'clip.mp4'], files))
  const problems = ['bad.srt is damaged or incomplete.', 'song.mp3 is empty.', 'none.mp4 does not exist.', 'folder is a folder.', 'clip.mp4 is empty.']
  assert.deepEqual([...refusal(error), error.problems], [5, problems.join(' '), undefined, problems])
  assert.deepEqual(JSON.parse(failure('import', error, true).text), { ok: false, command: 'import', code: 5, message: problems.join(' '), problems })
  await new Promise((done) => setImmediate(done))
  assert.deepEqual([session.project === project, session.revision, session.canUndo, saves], [true, 0, false, [0]])
})

test('several songs and project files are refused by their names, before anything is read', async () => {
  const { session } = opened(), files = madeUpFiles({ 'a.mp3': empty('a.mp3') }), one = 'Name one music file. A project has one soundtrack.', load = 'Use mattcut project load for a MattCut project file.'
  assert.deepEqual(refusal(await why(importing(session, ['a.mp3', 'none.WAV'], files))), [2, one, undefined])
  assert.deepEqual(refusal(await why(importing(session, ['none.mp4', 'trip.MattCut'], files))), [2, load, undefined])
  assert.deepEqual(refusal(await why(importing(session, ['none.srt'], files, { mediaOnly: true }))), [2, 'Only videos and pictures can be added with --media-only.', undefined])
  const steps = new File([JSON.stringify([{ command: 'import', files: ['a.mp3', 'b.mp3'] }])], 'steps.json')
  assert.deepEqual(refusal(await why(session.run('run', { file: steps }, 'command', undefined, files.port))), [2, 'Step 1 (import): ' + one, undefined])
})

test('the interface still imports what it can read, and says what was wrong with the rest', async () => {
  const { session } = opened()
  const { changed, problems } = await session.run('import', { files: [captions('good.srt'), empty('bad.srt')] })
  assert.deepEqual([changed, problems], [true, ['bad.srt is empty.']])
})

test('steps read their file and their imports by path, and one bad import leaves everything as it was', async () => {
  const { session } = opened(), { project } = session
  const step = (files: string[]) => [{ command: 'delete', item: 'x' }, { command: 'import', files, as: 'words' }, { command: 'delete', item: '$words' }]
  const files = madeUpFiles({ 'a.srt': captions('a.srt'), 'steps.json': new File([JSON.stringify(step(['a.srt']))], 'steps.json'), 'bad.json': new File([JSON.stringify(step(['a.srt', 'no.mp4', 'b.srt']))], 'bad.json'), 'b.srt': empty('b.srt') })
  const run = (file: string) => session.run('run', { file }, 'command', undefined, files.port)
  const error = await why(run('bad.json')), problems = ['no.mp4 does not exist.', 'b.srt is empty.']
  assert.deepEqual([...refusal(error), error.problems], [5, 'Step 2 (import): ' + problems.join(' '), undefined, problems])
  assert.deepEqual([session.project === project, session.canUndo], [true, false])
  assert.deepEqual(refusal(await why(run('none.json'))), [5, 'none.json does not exist.', undefined])
  await run('steps.json')
  assert.deepEqual([session.project.texts!.length, session.project.overlays!.length, session.revision], [2, 2, 1])
})

test('a command that is stopped while it reads changes nothing', async () => {
  const { session } = opened(), { project } = session, files = madeUpFiles({ 'a.srt': captions('a.srt') }), { read } = files.port
  files.port.read = async (paths) => {
    files.stop.abort()
    return read(paths)
  }
  assert.equal((await why(importing(session, ['a.srt'], files))).name, 'AbortError')
  assert.equal(session.project, project)
})

/** The page of a command as the main process sees it. */
function page(work: (port: Port) => Promise<unknown>) {
  const job = crypto.randomUUID()
  return {
    begin: () => converse({ job, words: ['x'] }, ({ words }, port) => (assert.deepEqual(words, ['x']), work(port))),
    reply: (answer: unknown) => converse({ job, answer }, assert.fail),
    stop: () => converse({ job, stop: true }, assert.fail),
  }
}

test('a command asks one question after another, and the progress arrives before the end', async () => {
  const { begin, reply } = page(async (port) => {
    port.progress('Export 10 %')
    port.progress('Export 20 %')
    const path = await port.target('a.mp4', true)
    port.progress('Export 30 %')
    return { code: 0, output: path }
  })
  assert.deepEqual(await begin(), { asks: 'progress', text: 'Export 10 %' })
  assert.deepEqual(await reply({}), { asks: 'progress', text: 'Export 20 %' })
  assert.deepEqual(await reply({}), { asks: 'target', out: 'a.mp4', overwrite: true })
  assert.deepEqual(await reply({ path: 'C:/a.mp4' }), { asks: 'progress', text: 'Export 30 %' })
  assert.deepEqual(await reply({}), { code: 0, output: 'C:/a.mp4' })
})

test('a stop reaches a command that waits for an answer, and the late answer finds its end', async () => {
  const left: string[] = [], { begin, reply, stop } = page(async (port) => {
    await port.target('a.mp4').catch(({ name }: Error) => left.push(name))
    port.progress('late')
    return { code: 4 }
  })
  await begin()
  stop()
  assert.deepEqual([await reply({ path: 'C:/a.mp4' }), left], [{ code: 4 }, ['AbortError']])
  assert.equal(((await reply({})) as { code: number }).code, 4)
  assert.equal(stop(), undefined)
})

test('two commands do not hear the answers of each other', async () => {
  const work = async (port: Port) => port.target('a'), one = page(work), two = page(work)
  await Promise.all([one.begin(), two.begin()])
  assert.deepEqual(await Promise.all([two.reply({ path: '2' }), one.reply({ path: '1' })]), ['2', '1'])
})

test('every reason why a file cannot be written has its sentence', async () => {
  const about = async (answer: object) => refusal(await why(portOf((async () => answer) as never, new AbortController().signal).target('sub/a.mp4')))
  assert.deepEqual(await about({ problem: 'exists' }), [5, 'sub/a.mp4 exists already.', 'Add --overwrite to replace it.'])
  assert.deepEqual(await about({ problem: 'folder' }), [5, 'sub/a.mp4 is a folder.', undefined])
  assert.deepEqual(await about({ problem: 'no folder', folder: 'sub' }), [5, 'The folder sub does not exist.', undefined])
  assert.deepEqual(await about({ problem: 'unwritten', free: 2.5e9 }), [5, 'sub/a.mp4 could not be written.', '2.5 GB are free on this disk.'])
  assert.deepEqual(await about({ problem: 'unwritten' }), [5, 'sub/a.mp4 could not be written.', undefined])
})
