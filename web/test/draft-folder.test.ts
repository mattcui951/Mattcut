import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { test, type TestContext } from 'node:test'
import { DraftQueue, saveDraftFolder, saveProblem, writeDraft, type DraftFolder } from '../src/draft-folder'
import { packageProject } from '../src/portable'
import { blank, type Project } from '../src/project'
import { dice } from './version-orders'

/** The settings in memory. `lose` names the end of a key that cannot be stored, as when MattCut is stopped before it. */
const settings = new Map<string, unknown>()
let lose = ''
const later = (act: () => void) => void setImmediate(act)
Object.assign(globalThis, {
  indexedDB: {
    open() {
      const transaction = () => {
        const own: { oncomplete?: () => void; onabort?: () => void; error?: Error } = {}
        const changes: [string, () => void][] = []
        /** All changes of a transaction are stored together, or none of them. */
        const change = (key: string, act: () => void) => {
          if (changes.push([key, act]) > 1) return
          later(() => {
            if (lose && changes.some(([key]) => key.endsWith(lose))) {
              own.error = Error('MattCut was stopped.')
              return own.onabort?.()
            }
            for (const [, act] of changes) act()
            own.oncomplete?.()
          })
        }
        const objectStore = () => ({
          get(key: string) {
            const request: { result?: unknown; onsuccess?: () => void } = {}
            later(() => {
              request.result = settings.get(key)
              request.onsuccess?.()
            })
            return request
          },
          put: (value: unknown, key: string) => change(key, () => settings.set(key, value)),
          delete: (key: string) => change(key, () => settings.delete(key)),
        })
        return Object.assign(own, { objectStore })
      }
      const request: { result: unknown; onsuccess?: () => void } = { result: { transaction } }
      later(() => request.onsuccess?.())
      return request
    },
  },
})

type Saved = { data: Blob; time: number }
const missing = () => new DOMException('Not there.', 'NotFoundError')
/** A folder in memory. `during` runs while a file is being written, and `made` right after a file was made. */
class MadeUpFolder {
  files = new Map<string, Saved>()
  gone = false
  during = () => {}
  made = (_name: string) => {}
  failing?: Error
  time = 1000
  put(name: string, data: Blob | string, time = ++this.time) {
    this.files.set(name, { data: new Blob([data]), time })
  }
  async text(name: string) {
    return this.files.get(name)!.data.text()
  }
  get names() {
    return [...this.files.keys()]
  }
  async getFileHandle(name: string, { create = false } = {}) {
    if (this.gone || (!create && !this.files.has(name))) throw missing()
    if (!this.files.has(name)) {
      this.put(name, '')
      this.made(name)
    }
    return {
      getFile: async () => {
        const file = this.files.get(name)
        if (!file) throw missing()
        return new File([file.data], name, { lastModified: file.time })
      },
      createWritable: async () => {
        let data: Blob
        return {
          write: async (next: Blob) => {
            this.during()
            if (this.failing) throw this.failing
            data = next
          },
          close: async () => this.put(name, data),
          abort: async () => {},
        }
      },
    }
  }
}

async function start(id: string) {
  settings.clear()
  lose = ''
  const made = new MadeUpFolder()
  const folder = { id: 'folder', directory: made } as unknown as DraftFolder
  await saveDraftFolder(folder)
  const project: Project = { ...blank(), id, name: 'One' }
  const { signal } = new AbortController()
  const save = (name = 'One', write = writeDraft) => write(folder, { ...project, name }, signal)
  const copy = async (name = 'One') => (await packageProject({ ...project, name })).text()
  return { made, save, copy, key: `folder/${id}` }
}

test('says why a copy could not be written', () => {
  const problem = (name: string) => saveProblem(new DOMException('From the browser.', name))
  assert.equal(problem('NotFoundError'), 'The folder is missing. Bring it back or choose another one.')
  assert.equal(problem('NoModificationAllowedError'), 'MattCut cannot write there. The folder may be read-only, or another program may be using the file.')
  assert.equal(problem('NotAllowedError'), 'MattCut cannot write there. The folder may be read-only, or another program may be using the file.')
  assert.equal(problem('QuotaExceededError'), 'There is not enough free space.')
  assert.equal(problem('InvalidStateError'), 'MattCut cannot write there. The folder may be read-only, or another program may be using the file.')
  assert.equal(problem('AbortError'), 'From the browser.')
  assert.equal(saveProblem(Error('Folder settings have changed.')), 'Folder settings have changed.')
  assert.equal(saveProblem(undefined), '')
})

test('writes to the same file and notes its size, time and head under the name', async () => {
  const { made, save, copy, key } = await start('same')
  assert.equal(await save(), undefined)
  const [name] = made.names
  assert.match(name, /^One \([0-9a-f-]{36}\)\.mattcut$/)
  assert.equal(settings.get(key), name)
  assert.equal(await save('Two'), undefined)
  assert.deepEqual(made.names, [name])
  assert.equal(await made.text(name), await copy('Two'))
  const { data, time } = made.files.get(name)!
  const bytes = Buffer.from(await data.arrayBuffer())
  const digest = createHash('sha256').update(bytes.subarray(0, 12 + bytes.readUInt32BE(8))).digest('hex')
  assert.deepEqual(settings.get(key + '/written'), { size: data.size, lastModified: time, digest })
})

for (const [what, change] of [
  ['another size', async (made, name) => made.put(name, 'Changed elsewhere', made.files.get(name)!.time)],
  ['the same size and another scene', async (made, name, copy) => made.put(name, await copy('Eno'))],
] as [string, (made: MadeUpFolder, name: string, copy: (name: string) => Promise<string>) => Promise<void>][])
  test(`keeps a file with ${what} and goes on in a new one`, async () => {
    const { made, save, copy, key } = await start('foreign ' + what)
    await save()
    const [name] = made.names
    await change(made, name, copy)
    const before = await made.text(name)
    assert.equal(await save('Two'), 'changed')
    assert.equal(await made.text(name), before)
    assert.equal(made.names.length, 2)
    assert.equal(settings.get(key), made.names[1])
    assert.equal(await made.text(made.names[1]), await copy('Two'))
    assert.equal(await save('Three'), undefined)
    assert.equal(made.names.length, 2)
    assert.equal(await made.text(made.names[1]), await copy('Three'))
  })

test('goes on in the same file when only its time changes, ten times in a row', async () => {
  const { made, save, copy } = await start('time')
  await save('Save 0')
  const [name] = made.names
  for (let i = 1; i <= 10; i++) {
    made.put(name, made.files.get(name)!.data)
    // The time can also change while MattCut writes.
    made.during = () => made.put(name, made.files.get(name)!.data)
    assert.equal(await save('Save ' + i), undefined)
    assert.deepEqual(made.names, [name])
    assert.equal(await made.text(name), await copy('Save ' + i))
  }
})

test('goes on in a file with another time that already has these contents', async () => {
  const { made, save, copy } = await start('contents')
  await save()
  const [name] = made.names
  made.put(name, await copy('Two'))
  assert.equal(await save('Two'), undefined)
  assert.equal(await save('Three'), undefined)
  assert.deepEqual(made.names, [name])
})

test('finds a difference behind the first piece', async () => {
  const { made, save, key } = await start('pieces')
  // A name longer than a piece, so that only the bytes behind the first piece differ.
  const long = 'x'.repeat(5 * 1024 * 1024)
  await save(long + 'a')
  const [name] = made.names
  settings.delete(key + '/written')
  assert.equal(await save(long + 'a'), undefined)
  settings.delete(key + '/written')
  assert.equal(await save(long + 'b'), 'unknown')
  assert.equal(name, made.names[0])
  assert.equal(made.names.length, 2)
})

test('writes a file again that is gone', async () => {
  const { made, save, copy } = await start('gone')
  await save()
  const [name] = made.names
  made.files.clear()
  assert.equal(await save('Two'), undefined)
  assert.deepEqual(made.names, [name])
  assert.equal(await made.text(name), await copy('Two'))
})

test('keeps a file without a note', async () => {
  const { made, save, copy, key } = await start('no note')
  await save()
  const [name] = made.names
  settings.delete(key + '/written')
  assert.equal(await save('Two'), 'unknown')
  assert.equal(await made.text(name), await copy())
  assert.equal(made.names.length, 2)
})

test('keeps a file that is changed while MattCut writes', async () => {
  const { made, save, copy } = await start('meanwhile')
  await save()
  const [name] = made.names
  made.during = () => {
    made.during = () => {}
    made.put(name, 'Changed elsewhere')
  }
  assert.equal(await save('Two'), 'changed')
  assert.equal(await made.text(name), 'Changed elsewhere')
  assert.equal(await made.text(made.names[1]), await copy('Two'))
})

test('keeps a file that somebody else makes at the same moment', async () => {
  const { made, save, copy } = await start('at once')
  made.made = (name) => {
    made.made = () => {}
    made.put(name, 'Made elsewhere')
  }
  assert.equal(await save(), 'unknown')
  assert.equal(await made.text(made.names[0]), 'Made elsewhere')
  assert.equal(await made.text(made.names[1]), await copy())
})

test('a failed write is repeated in the same file', async () => {
  const { made, save, copy } = await start('failed')
  made.failing = new DOMException('Full.', 'QuotaExceededError')
  await assert.rejects(save(), { name: 'QuotaExceededError' })
  made.failing = undefined
  assert.equal(await save(), undefined)
  assert.equal(made.names.length, 1)
  made.failing = Error('Full.')
  await assert.rejects(save('Two'))
  assert.equal(await made.text(made.names[0]), await copy())
  made.gone = true
  await assert.rejects(save('Two'), { name: 'NotFoundError' })
  made.gone = false
  made.failing = undefined
  assert.equal(await save('Two'), undefined)
  assert.equal(made.names.length, 1)
})

test('when MattCut is stopped before the note, nothing is lost and at most one more file is made', async () => {
  const { made, save, copy } = await start('stopped')
  await save()
  const [name] = made.names
  lose = '/written'
  await assert.rejects(save('Two'))
  lose = ''
  assert.equal(await made.text(name), await copy('Two'))
  // The same contents again go on in the file.
  assert.equal(await save('Two'), undefined)
  lose = '/written'
  await assert.rejects(save('Three'))
  lose = ''
  assert.equal(await save('Four'), 'changed')
  assert.equal(await made.text(name), await copy('Three'))
  assert.equal(await save('Five'), undefined)
  assert.equal(made.names.length, 2)
  assert.equal(await made.text(made.names[1]), await copy('Five'))
})

const inUse = () => new DOMException('In use.', 'InvalidStateError')
/** The module as a MattCut that was started again has it. */
let starts = 0
const restarted = async () => ((await import(`../src/draft-folder.ts?start=${++starts}`)) as typeof import('../src/draft-folder')).writeDraft

for (const [what, again] of [['', async () => writeDraft], [', also after a restart', restarted]] as const)
  test(`says once that a file was changed elsewhere when the first write after it fails${what}`, async () => {
    const { made, save, copy } = await start('told' + what)
    await save()
    const [name] = made.names
    made.put(name, 'Changed elsewhere')
    made.failing = inUse()
    await assert.rejects(save('Two'), { name: 'InvalidStateError' })
    await assert.rejects(save('Two'), { name: 'InvalidStateError' })
    made.failing = undefined
    const write = await again()
    assert.equal(await save('Two', write), 'changed')
    assert.equal(await save('Three', write), undefined)
    assert.equal(made.names.length, 2)
    assert.equal(await made.text(name), 'Changed elsewhere')
    assert.equal(await made.text(made.names[1]), await copy('Three'))
  })

test('after two moves without a copy in between, a change elsewhere is the reason that counts', async () => {
  const { made, save, key } = await start('twice')
  await save()
  made.put(made.names[0], 'Changed elsewhere')
  made.failing = inUse()
  await assert.rejects(save('Two'))
  settings.delete(key + '/written')
  made.put(made.names[1], 'Also changed elsewhere')
  await assert.rejects(save('Two'))
  made.failing = undefined
  assert.equal(made.names.length, 3)
  assert.equal(await save('Two'), 'changed')
  assert.equal(await save('Three'), undefined)
})

test('a copy counts as saved when its reason cannot be removed, which then comes once more', async () => {
  const { made, save, copy } = await start('kept reason')
  await save()
  made.put(made.names[0], 'Changed elsewhere')
  made.failing = inUse()
  await assert.rejects(save('Two'))
  made.failing = undefined
  lose = '/moved'
  assert.equal(await save('Two'), 'changed')
  assert.equal(await made.text(made.names[1]), await copy('Two'))
  lose = ''
  assert.equal(await save('Three'), 'changed')
  assert.equal(await save('Four'), undefined)
  assert.equal(made.names.length, 2)
})

test('random orders of changes elsewhere, failed writes and restarts lose no file, and each move is said exactly once', async () => {
  const seen = { moves: 0, told: 0, late: 0, during: 0, failures: 0 }
  let write = writeDraft
  for (let seed = 0; seed < 500; seed++) {
    if (seed % 50 === 0) write = await restarted()
    const roll = dice(seed), { made, save, copy, key } = await start('random ' + seed), foreign = new Map<string, string>()
    const change = (name: string, text: string) => {
      if (foreign.has(name)) return false
      foreign.set(name, text)
      made.put(name, text)
      return true
    }
    /** The reason that the next success has to return. Either one is right when MattCut had no note before the move. */
    let owed: 'changed' | 'either' | undefined
    for (let step = 0; step < 8; step++) {
      const label = `seed ${seed}, step ${step}`, what = roll(7), { names } = made, name = names[roll(names.length || 1)], last = names.at(-1)!
      let during = false
      if (what === 0 && name) {
        // Another size, or the same size with another first byte.
        const now = await made.text(name)
        change(name, roll(2) || !now ? 'Elsewhere ' + label : '#' + now.slice(1))
      } else if (what === 1 && last) made.put(last, made.files.get(last)!.data)
      else if (what === 2)
        made.during = () => {
          made.during = () => {}
          if (change(made.names.at(-1)!, 'Meanwhile ' + label)) during = !!++seen.during
        }
      else if (what === 3) lose = '/written'
      if (roll(4) === 0) made.failing = inUse()
      if (roll(8) === 0) write = await restarted()
      const before = settings.get(key), noted = settings.has(key + '/written'), text = ['One', 'Two', 'Six', 'Ten'][roll(4)]
      const result = await save(text, write).then((moved) => ({ moved }), (error: Error) => ({ error }))
      made.failing = undefined
      made.during = () => {}
      lose = ''
      const now = settings.get(key) as string, late = !!owed
      if (before ? now !== before : during && 'moved' in result) {
        seen.moves++
        owed = noted ? 'changed' : (owed ?? 'either')
      }
      if ('error' in result) seen.failures++
      else {
        if (owed === 'either') assert.ok(result.moved, label)
        else assert.equal(result.moved, owed, label)
        assert.equal(await made.text(now), await copy(text), label)
        if (owed) seen.told++
        if (late) seen.late++
        owed = undefined
      }
      for (const [name, text] of foreign) assert.equal(await made.text(name), text, label)
    }
  }
  assert.ok(seen.late > 50 && seen.told > 300 && seen.during > 200 && seen.failures > 900, JSON.stringify(seen))
})

test('a second window writes the same project to the same file', async () => {
  const { made, save } = await start('windows')
  const second = (await import('../src/draft-folder' + '.ts?second')) as typeof import('../src/draft-folder')
  assert.notEqual(second.writeDraft, writeDraft)
  const results = await Promise.all([save('One'), save('Two', second.writeDraft), save('Three'), save('Four', second.writeDraft)])
  assert.deepEqual(results, [undefined, undefined, undefined, undefined])
  assert.equal(made.names.length, 1)
})

/** A queue with a made-up clock. `fails` names the error of the next writes of a project. */
function queued(t: TestContext) {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const log: string[] = []
  const fails = new Map<string, string>()
  const queue = new DraftQueue(
    () => log.push('saved'),
    (error) => log.push('failed ' + (error as Error).name),
    async (_folder, { id, name }) => {
      log.push(`${id} ${name}`)
      if (fails.has(id)) throw new DOMException('From the browser.', fails.get(id))
      return undefined
    },
  )
  queue.start({ id: 'folder' } as DraftFolder)
  return {
    queue,
    fails,
    add: (id: string, name: string, now = false) => queue.add({ ...blank(), id, name }, now),
    /** What happens in this time. */
    async pass(time: number) {
      t.mock.timers.tick(time)
      await new Promise((done) => setImmediate(done))
      return log.splice(0)
    },
  }
}

for (const name of ['InvalidStateError', 'NoModificationAllowedError'])
  test(`tries again after 2 and after 10 seconds, and then reports ${name}`, async (t) => {
    const { add, fails, pass } = queued(t)
    fails.set('a', name)
    add('a', 'One')
    assert.deepEqual(await pass(649), [])
    assert.deepEqual(await pass(1), ['a One'])
    assert.deepEqual(await pass(1999), [])
    assert.deepEqual(await pass(1), ['a One'])
    assert.deepEqual(await pass(9999), [])
    assert.deepEqual(await pass(1), ['a One', 'failed ' + name])
    assert.deepEqual(await pass(60_000), [])
    // Retry save tries at once. The count begins again only after a copy was saved.
    add('a', 'One', true)
    assert.deepEqual(await pass(0), ['a One', 'failed ' + name])
    fails.clear()
    add('a', 'One', true)
    assert.deepEqual(await pass(0), ['a One', 'saved'])
    fails.set('a', name)
    add('a', 'Two', true)
    assert.deepEqual(await pass(0), ['a Two'])
    fails.clear()
    assert.deepEqual(await pass(2000), ['a Two', 'saved'])
    assert.deepEqual(await pass(60_000), [])
  })

test('reports at once for a folder that was just chosen, until its first copy', async (t) => {
  const { add, fails, pass, queue } = queued(t)
  queue.justChosen = true
  fails.set('a', 'NoModificationAllowedError')
  add('a', 'One', true)
  assert.deepEqual(await pass(0), ['a One', 'failed NoModificationAllowedError'])
  fails.clear()
  assert.deepEqual(await pass(1999), [])
  assert.deepEqual(await pass(1), ['a One', 'saved'])
  fails.set('a', 'NoModificationAllowedError')
  add('a', 'Two', true)
  assert.deepEqual(await pass(0), ['a Two'])
})

test('ends the tries after three failures for a folder that was just chosen', async (t) => {
  const { add, fails, pass, queue } = queued(t)
  queue.justChosen = true
  fails.set('a', 'InvalidStateError')
  add('a', 'One', true)
  const failure = ['a One', 'failed InvalidStateError']
  assert.deepEqual(await pass(0), failure)
  assert.deepEqual(await pass(2000), failure)
  assert.deepEqual(await pass(10_000), failure)
  assert.deepEqual(await pass(60_000), [])
})

test('writes an edit in its usual time while a project waits, and counts it as a try', async (t) => {
  const { add, fails, pass } = queued(t)
  fails.set('a', 'InvalidStateError')
  add('a', 'One', true)
  assert.deepEqual(await pass(1900), ['a One'])
  add('a', 'Two')
  assert.deepEqual(await pass(649), [])
  assert.deepEqual(await pass(1), ['a Two'])
  assert.deepEqual(await pass(9999), [])
  assert.deepEqual(await pass(1), ['a Two', 'failed InvalidStateError'])
})

test('a project that waits does not hold back another one', async (t) => {
  const { add, fails, pass } = queued(t)
  fails.set('a', 'InvalidStateError')
  add('a', 'One', true)
  assert.deepEqual(await pass(0), ['a One'])
  add('b', 'Other', true)
  assert.deepEqual(await pass(0), ['b Other', 'saved'])
  fails.clear()
  assert.deepEqual(await pass(2000), ['a One', 'saved'])
})

test('stopping ends the waiting, and other errors are reported at once', async (t) => {
  const { add, fails, pass, queue } = queued(t)
  fails.set('a', 'InvalidStateError')
  add('a', 'One', true)
  assert.deepEqual(await pass(0), ['a One'])
  queue.stop()
  queue.start({ id: 'other' } as DraftFolder)
  assert.deepEqual(await pass(60_000), [])
  fails.set('a', 'NotFoundError')
  add('a', 'One', true)
  assert.deepEqual(await pass(0), ['a One', 'failed NotFoundError'])
  assert.deepEqual(await pass(60_000), [])
})
