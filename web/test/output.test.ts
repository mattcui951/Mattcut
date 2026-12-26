import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Answer } from '../src/commands/answering'
import { carryOut } from '../src/commands/page'
import { Sessions } from '../src/commands/sessions'
import type { ExportReply, ExportRequest } from '../src/export-worker'
import { frameAt } from '../src/model'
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
