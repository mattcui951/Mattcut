import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Answer } from '../src/commands/answering'
import { carryOut } from '../src/commands/page'
import { Sessions } from '../src/commands/sessions'
import type { ExportReply, ExportRequest } from '../src/export-worker'
import { exportAlone, watchExports } from '../src/command-exports'
import { defaultVideoBitrate, frameAt, videoBitrate } from '../src/model'
import { Owner } from '../src/owner'
import { blank } from '../src/project'
import { madeUpFiles } from './made-up-files'
import { browser } from './made-up-locks'
import { madeUpStore } from './made-up-store'
import { clip, example } from './session-example'

const a = 'a'.repeat(8), b = 'b'.repeat(8)
type Request = Extract<ExportRequest, { type: 'picture' | 'start' }>
/** The worker of an export. `work` says what it replies to a request. */
const worker = { asked: [] as Request[], ended: 0, work: (_: Request, reply: (message: ExportReply) => void) => reply({ type: 'done', blob: new Blob(['picture']) }) }
Object.assign(globalThis, {
  window: globalThis,
  document: { baseURI: 'mattcut://app/mattcut/' },
  Worker: class {
    onmessage?: (event: { data: ExportReply }) => void
    postMessage(request: ExportRequest) {
      if (request.type === 'cancel') return
      worker.asked.push(request as Request)
      setImmediate(() => worker.work(request as Request, (data) => this.onmessage?.({ data })))
    }
    terminate() { worker.ended++ }
  },
})

function mattcut() {
  const store = madeUpStore(), pages = browser(), files = madeUpFiles()
  store.put({ ...example(), id: a, name: 'Project a' }, { revision: 5 })
  store.put({ ...blank(), id: b, name: 'Project b' })
  const sessions = new Sessions(store, (asked) => new Owner(asked, pages.channel(), pages.locks), async () => false)
  Object.assign(worker, { asked: [], ended: 0 })
  return {
    store, files,
    project: store.records.get(a)!.project,
    async run(...words: string[]) {
      const answer = await carryOut({ words: [...words, '--json'], window: false, busy: false }, files.port, sessions) as Answer
      return { code: answer.code, error: answer.error, ...JSON.parse(answer.output) }
    },
    say: async (...words: string[]) => (await carryOut({ words, window: false, busy: false }, files.port, sessions) as Answer).output,
  }
}

test('a time belongs to the frame that is shown then, also when it was rounded', () => {
  for (const fps of [24, 25, 30, 60] as const)
    for (let frame = 0; frame < fps * 10; frame++) {
      const time = Math.round((frame / fps) * 1000) / 1000
      assert.equal(frameAt({ fps, duration: 10 }, time), frame, `${fps} ${time}`)
      assert.equal(frameAt({ fps, duration: 10 }, (frame + 0.9) / fps), frame)
    }
  assert.equal(frameAt({ fps: 30, duration: 10 }, 9.9999), 299)
})

test('frame draws the time in the size of the project or another one, as PNG or JPEG', async () => {
  const { run, say, files, project } = mattcut(), words = ['frame', '--project', a, '--at', '0:03.5', '--out', '中文 a.PNG']
  const answer = await run(...words)
  assert.deepEqual([answer.code, answer.revision, answer.result], [0, 5, { path: 'C:/x/中文 a.PNG', time: 3.5, width: 1280, height: 720 }])
  assert.equal(await files.written.get('中文 a.PNG')!.text(), 'picture')
  project.resolution = 1080
  project.ratio = '9:16'
  assert.equal(await say('frame', '--project', a, '--at', '1', '--out', 'a.jpg'), 'Saved C:/x/a.jpg')
  await run('frame', '--project', a, '--at', '1', '--out', 'b.jpg', '--resolution', '480')
  const asked = worker.asked.flatMap((one) => (one.type === 'picture' ? [[one.time, one.height, one.picture]] : []))
  assert.deepEqual([asked, worker.ended], [[[3.5, 720, 'image/png'], [1, 1080, 'image/jpeg'], [1, 480, 'image/jpeg']], 3])
})

test('frame refuses what it cannot draw, and writes nothing', async () => {
  const { run, files, project } = mattcut(), frame = async (id: string, at: string, out = 'a.png') => {
    const { code, message, hint } = await run('frame', '--project', id, '--at', at, '--out', out)
    return [code, message, hint]
  }
  assert.deepEqual(await frame(a, '9'), [1, 'The project ends at 9 s.', undefined])
  assert.deepEqual(await frame(b, '0'), [1, 'The project is empty.', 'Import a file first.'])
  assert.deepEqual((await frame(a, '1', 'a.gif')), [2, '--out needs a file that ends in .png or .jpg.', undefined])
  assert.equal((await frame(a, '1', 'png'))[0], 2)
  assert.equal(worker.asked.length, 0)
  worker.work = (_, reply) => reply({ type: 'error', message: 'No.' })
  assert.deepEqual(await frame(a, '1'), [5, 'No.', undefined])
  project.clips = [clip('video', 'video', 4, { offline: true }), clip('photo', 'image', 5, { offline: true })]
  assert.deepEqual(await frame(a, '1'), [5, 'These sources are missing: video.mp4.', 'Open the project in MattCut and relink them in Media.'])
  assert.equal(files.written.size, 0)
})

test('a frame that is stopped ends its worker and writes nothing', async () => {
  const { run, files } = mattcut()
  worker.work = () => files.stop.abort()
  await run('frame', '--project', a, '--at', '1', '--out', 'a.png')
  assert.deepEqual([worker.ended, files.written.size], [1, 0])
})

const done = (_: Request, reply: (message: ExportReply) => void) => {
  for (const value of [0, 0.05, 0.1, 0.35, 0.97, 1]) reply({ type: 'progress', value })
  reply({ type: 'done', blob: new Blob(['video']) })
}
const lostSounds = ['Could not read audio from s1.wav.', 'Could not read audio from s2.wav.']

test('export writes the video in the format of the ending, tells each ten percent, and answers with its numbers', async () => {
  const { run, say, files, project } = mattcut(), to = ['export', '--project', a, '--out']
  worker.work = done
  const answer = await run(...to, 'sub/中文 a.MOV')
  assert.deepEqual([answer.code, answer.revision, answer.notes, answer.result], [0, 5, lostSounds, { path: 'C:/x/sub/中文 a.MOV', duration: 9, width: 1280, height: 720, fps: 30, bytes: 5 }])
  assert.deepEqual(files.log, ['target sub/中文 a.MOV', ...[1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((n) => `Export ${n}0 %`), 'save sub/中文 a.MOV'])
  project.fps = 25
  assert.equal(await say(...to, 'a.webm', '--resolution', '1080', '--quality', 'high', '--encoder', 'processor'), ['Saved C:/x/a.webm', '9 s, 1920 x 1080, 25 fps, 1 MB', ...lostSounds].join('\n'))
  await run(...to, 'a.mp4', '--bitrate', '100', '--encoder', 'graphics-card')
  await run(...to, 'b.mp4', '--quality', 'small')
  const asked = worker.asked.flatMap((one) => (one.type === 'start' ? [[one.height, one.options.format, one.options.bitrate, one.options.encoder]] : []))
  assert.deepEqual(asked, [
    [720, 'mov', 4_000_000, 'no-preference'], [1080, 'webm', 12_000_000, 'prefer-software'], [720, 'mp4', 100_000, 'prefer-hardware'], [720, 'mp4', 2_000_000, 'no-preference'],
  ])
  assert.deepEqual((['auto', 'small', 'high'] as const).map((quality) => videoBitrate(quality, 720) / defaultVideoBitrate(720)), [1, 0.5, 1.5])
})

test('without --encoder the one that was chosen in Export is used', async (t) => {
  t.after(() => Reflect.deleteProperty(globalThis, 'localStorage'))
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: { getItem: (key: string) => (key === 'mattcut-encoder' ? 'prefer-hardware' : null) } })
  const { run } = mattcut()
  await run('export', '--project', a, '--out', 'a.mp4')
  const [request] = worker.asked
  assert.equal(request.type === 'start' && request.options.encoder, 'prefer-hardware')
})

test('export refuses what does not go together, and projects without a picture or a source', async () => {
  const { run, files, project } = mattcut(), refused = async (id: string, ...words: string[]) => {
    const { code, message, hint, cause } = await run('export', '--project', id, '--out', ...words)
    return [code, message, hint ?? cause]
  }
  for (const [name, value] of [['resolution', '720'], ['quality', 'auto'], ['bitrate', '500'], ['encoder', 'automatic']])
    assert.deepEqual(await refused(a, 'a.wav', '--' + name, value), [2, `A sound file takes no --${name}.`, undefined])
  assert.deepEqual(await refused(a, 'a.mp4', '--quality', 'high', '--bitrate', '500'), [2, 'Use --quality or --bitrate, not both.', undefined])
  assert.deepEqual(await refused(a, 'a.avi'), [2, '--out needs a file that ends in .mp4, .mov, .webm or .wav.', undefined])
  for (const wrong of ['99', '100001', '500.5']) assert.equal((await refused(a, 'a.mp4', '--bitrate', wrong))[0], 2)
  for (const out of ['b.mp4', 'b.wav']) assert.deepEqual(await refused(b, out), [1, 'The project is empty.', 'Import a file first.'])
  assert.deepEqual(await refused(a, 'a.wav'), [1, 'No audible tracks to export.', lostSounds.join(' ')])
  project.clips = [clip('video', 'video', 4, { offline: true }), clip('photo', 'image', 5)]
  assert.deepEqual(await refused(a, 'a.mp4'), [5, 'These sources are missing: video.mp4.', 'Open the project in MattCut and relink them in Media.'])
  assert.deepEqual((await refused(a, 'a.wav'))[2], [...lostSounds, 'Could not read audio from video.mp4.'].join(' '))
  assert.deepEqual([files.written.size, worker.asked.length], [0, 0])
})

test('an export that is stopped or fails writes nothing, and the next one can begin', async () => {
  const { run, files } = mattcut()
  worker.work = (_, reply) => reply({ type: 'error', message: 'No encoder.' })
  const { code, message } = await run('export', '--project', a, '--out', 'a.mp4')
  assert.deepEqual([code, message], [5, 'No encoder.'])
  worker.work = (_, reply) => {
    files.stop.abort()
    reply({ type: 'done', blob: new Blob(['video']) })
  }
  await run('export', '--project', a, '--out', 'a.mp4')
  assert.equal(files.written.size, 0)
  const next = mattcut()
  worker.work = done
  assert.equal((await next.run('export', '--project', a, '--out', 'a.mp4')).code, 0)
})

test('a second export waits 5 seconds, and the window pauses its jobs until the last one ends', async (t) => {
  const { signal } = new AbortController(), locks = navigator.locks, paused: boolean[] = [], tick = () => new Promise((next) => setImmediate(next))
  const heard: { onmessage: ((event: MessageEvent) => void) | null } = { onmessage: null }
  const channel = { postMessage: () => heard.onmessage?.({} as MessageEvent), onmessage: null, close() {} }
  await watchExports((on) => paused.push(on), heard as never, locks)
  let end = () => {}
  const until = async (done: () => boolean) => { while (!done()) await tick() }
  const first = exportAlone(() => new Promise<void>((done) => { end = done }), signal, channel, locks)
  await until(() => paused.length === 1)
  const late: boolean[] = []
  // A window that opens now hears of it too.
  await watchExports((on) => late.push(on), { ...heard } as never, locks)
  assert.deepEqual(late, [true])
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const second = exportAlone(async () => assert.fail(), signal, channel, locks)
  t.mock.timers.tick(4999)
  await tick()
  t.mock.timers.tick(1)
  await assert.rejects(second, { code: 4, message: 'Another export is running.' })
  const third = exportAlone(async () => 'third', signal, channel, locks), gone = new AbortController(), fourth = exportAlone(async () => assert.fail(), gone.signal, channel, locks)
  gone.abort()
  await assert.rejects(fourth, { name: 'AbortError' })
  assert.deepEqual(paused, [true])
  end()
  await first
  assert.equal(await third, 'third')
  await until(() => paused.at(-1) === false && late.at(-1) === false)
  assert.deepEqual([paused.at(-1), (await locks.query()).held], [false, []])
})
