import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { test, type TestContext } from 'node:test'
import { DraftQueue, LinkedFileError, missingCopies, saveDraftFolder, saveProblem, writeDraft, type DraftFolder } from '../src/draft-folder'
import { packageProject } from '../src/portable'
import { blank, type Media, type Project } from '../src/project'
import { dice } from './version-orders'

/** The settings in memory. `lose` names the end of a key that cannot be stored, as when MattCut is stopped before it. */
const settings = new Map<string, unknown>()
let lose = ''
const later = (act: () => void) => void setImmediate(act)
Object.assign(globalThis, {
  IDBKeyRange: { bound: (from: string, to: string) => ({ from, to }) },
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
          getAll({ from, to }: { from: string; to: string }) {
            const request: { result?: unknown; onsuccess?: () => void } = {}
            later(() => {
              request.result = [...settings].filter(([key]) => key >= from && key <= to).map(([, value]) => value)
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
  media: File[] = []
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
  async *keys() {
    if (this.gone) throw missing()
    yield* this.names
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
            // Media that cannot be read are noticed only here.
            for (const file of this.media) await firstByte(file)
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
  return { made, save, copy, key: `folder/${id}`, folder, project, signal }
}

const firstByte = (file: File) => file.slice(0, 1).arrayBuffer()
/** A linked file. Once it is moved away, its bytes cannot be read, and without access there is no File at all. */
function linked(name: string, access = true) {
  const file = new File([name], name), slice = file.slice.bind(file)
  const handle = { name, isSameEntry: async (other: unknown) => other === handle } as unknown as FileSystemFileHandle
  const clip: Media = { id: name, name: 'Clip of ' + name, kind: 'video', url: '', thumb: 'data:image/jpeg;base64,', duration: 1, width: 1, height: 1, file: access ? file : undefined, linked: handle, offline: !access }
  const away = (on: boolean) =>
    (file.slice = on ? () => Object.assign(new Blob(), { arrayBuffer: () => Promise.reject(missing()) }) : slice)
  return { clip, file, away }
}
const folderIsMissing = 'The folder is missing. Bring it back or choose another one.'
const reasonOf = (write: Promise<unknown>) => write.then(() => 'saved', saveProblem)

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

test('a copy with a file that is gone says which one, and the folder is not blamed', async () => {
  const { made, save } = await start('gone'), file = new File(['x'], 'holiday.mp4')
  file.slice = () => Object.assign(new Blob(), { arrayBuffer: () => Promise.reject(missing()) })
  const audio = [{ id: 's', name: 'Sound', file, start: 0, end: 1, offset: 0, track: 'a1' }]
  // Also when a linked file is missing too.
  for (const clips of [[], [linked('a.mp4', false).clip]])
    assert.equal(await reasonOf(save('One', (folder, project, signal) => writeDraft(folder, { ...project, audio, clips }, signal))),
      '“holiday.mp4” cannot be found. Put the file back, or remove it from the project.')
  assert.deepEqual(made.names, [])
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

test('when MattCut is stopped right after it made a file, the next write goes into that file', async () => {
  const { made, save, copy } = await start('made')
  // Not earlier, because the name is stored together with the removed note.
  const stopped = async (name: string) => {
    made.made = () => (lose = '/written')
    await assert.rejects(save(name), { message: 'MattCut was stopped.' })
    made.made = () => {}
    lose = ''
    assert.equal(await made.text(made.names.at(-1)!), '')
  }
  await stopped('One')
  assert.equal(await save(), undefined)
  assert.equal(made.names.length, 1)
  assert.equal(await made.text(made.names[0]), await copy())
  // Also when it is a new file beside one that was changed elsewhere, whose note must not count for the new one.
  made.put(made.names[0], 'Changed elsewhere')
  await stopped('Two')
  assert.equal(await save('Two'), 'changed')
  assert.equal(made.names.length, 2)
  assert.equal(await made.text(made.names[0]), 'Changed elsewhere')
  assert.equal(await made.text(made.names[1]), await copy('Two'))
})

for (const [what, content, noted, reason] of [
  ['with content and without a note', 'Whose is it?', false, 'unknown'],
  ['that was emptied after a real copy', '', true, 'changed'],
] as const)
  test(`a file ${what} stays untouched`, async () => {
    const { made, save, copy, key } = await start(what)
    await save()
    const [name] = made.names
    made.put(name, content)
    if (!noted) settings.delete(key + '/written')
    const before = made.files.get(name)
    assert.equal(await save('Two'), reason)
    assert.equal(made.files.get(name), before)
    assert.equal(made.names.length, 2)
    assert.equal(await made.text(made.names[1]), await copy('Two'))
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

type Marks = NonNullable<ConstructorParameters<typeof DraftQueue>[4]>
type Mark = Parameters<Marks['put']>[0]
/** The marks in memory, which a MattCut that was started again finds. `broken` ones cannot be stored. */
function madeUpMarks() {
  const kept = new Map<string, Mark>(), waits = new Set<string>(), broken = { on: false }
  const change = async (act: () => void) => {
    if (broken.on) throw Error('No space.')
    act()
  }
  const marks: Marks = {
    all: async () => [...kept.values()],
    put: (mark, stays) => change(() => (kept.set(mark.id, mark), stays || waits.delete(mark.id))),
    remove: (id) => change(() => kept.delete(id)),
    waiting: async () => {
      if (broken.on) throw Error('Not readable.')
      return [...waits]
    },
    wait: (id) => change(() => waits.add(id)),
    arrived: (...ids) => change(() => ids.forEach((id) => waits.delete(id))),
  }
  return { kept, waits, broken, marks }
}

/**
 * A queue with a made-up clock. `fails` names the error of the next writes of a project, and `states` has the names
 * of the projects as they are stored. With `earlier` it is a MattCut that was started again after that one.
 */
function queued(t: TestContext, earlier?: { store: ReturnType<typeof madeUpMarks>; states: Map<string, string> }) {
  if (!earlier) t.mock.timers.enable({ apis: ['setTimeout'] })
  /** Which projects were reported as saved or failed. */
  const reported: string[] = []
  const log: string[] = []
  const fails = new Map<string, string>(), errors = new Map<string, Error>()
  const store = earlier?.store ?? madeUpMarks(), states = earlier?.states ?? new Map<string, string>()
  /** Runs during each write, and holds it back until its promise is done. */
  const during = { write: (): unknown => undefined }
  const library = { list: async () => [...store.kept.keys(), ...store.waits].map((id) => ({ id, deleted: false })) }
  const queue = new DraftQueue(
    (_moved, id) => (log.push('saved'), reported.push(id)),
    (error, _denied, id) => (log.push('failed ' + (error as Error).name), reported.push(id)),
    async (_folder, { id, name }) => {
      log.push(`${id} ${name}`)
      await during.write()
      if (errors.has(id)) throw errors.get(id)
      if (fails.has(id)) throw new DOMException('From the browser.', fails.get(id))
      return undefined
    },
    async (id) => (states.has(id) ? { ...blank(), id, name: states.get(id)! } : undefined),
    store.marks,
    () => library.list(),
  )
  queue.start({ id: 'folder' } as DraftFolder)
  return {
    queue,
    fails,
    errors,
    reported,
    store,
    states,
    during,
    library,
    missing: () => queue.missing.map(({ id, name }) => `${id} ${name}`),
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

test('names a linked file that was moved away while MattCut is open, until it is back', async () => {
  const { made, folder, project, signal } = await start('moved')
  const { clip, file, away } = linked('holiday.mp4')
  const save = () => reasonOf(writeDraft(folder, { ...project, clips: [clip] }, signal))
  made.media = [file]
  assert.equal(await save(), 'saved')
  const [name] = made.names, before = await made.text(name)
  away(true)
  assert.equal(await save(), 'A linked file is missing: “holiday.mp4”. Use Restore access or Relink folder in Media.')
  assert.equal(await made.text(name), before)
  away(false)
  assert.equal(await save(), 'saved')
  assert.deepEqual(made.names, [name])
})

test('names every linked file that cannot be read or has no access, each once and in the order of the project', async () => {
  const { made, folder, project, signal } = await start('several')
  const a = linked('a.mp4'), b = linked('b.mp4', false), c = linked('c.mp4'), d = linked('d.mp4', false), there = linked('there.mp4')
  const reason = (...clips: Media[]) => reasonOf(writeDraft(folder, { ...project, clips }, signal))
  made.media = [a.file, c.file]
  a.away(true)
  c.away(true)
  const end = 'Use Restore access or Relink folder in Media.'
  assert.equal(await reason(b.clip), `A linked file is missing: “b.mp4”. ${end}`)
  assert.equal(await reason(there.clip, a.clip, { ...a.clip, id: 'again' }), `A linked file is missing: “a.mp4”. ${end}`)
  assert.equal(await reason(there.clip, a.clip, b.clip), `Linked files are missing: “a.mp4” and “b.mp4”. ${end}`)
  assert.equal(await reason(c.clip, a.clip, there.clip, b.clip, c.clip), `Linked files are missing: “c.mp4”, “a.mp4” and “b.mp4”. ${end}`)
  assert.equal(await reason(a.clip, b.clip, c.clip, d.clip), `Linked files are missing: “a.mp4”, “b.mp4” and 2 more files. ${end}`)
  // Another file with the same name counts by itself. A link without a name takes the one of the clip.
  assert.equal(await reason(a.clip, linked('a.mp4', false).clip), `Linked files are missing: “a.mp4” and “a.mp4”. ${end}`)
  assert.equal(await reason({ ...linked('', false).clip, name: 'Beach' }), `A linked file is missing: “Beach”. ${end}`)
  // By hand the message stays.
  await assert.rejects(packageProject({ ...project, clips: [b.clip] }), { message: 'Reconnect missing files before saving a portable project.' })
})

test('gives the ids of all clips whose files cannot be read, also when they use the same file', async () => {
  const { made, folder, project, signal } = await start('ids')
  const a = linked('a.mp4'), b = linked('b.mp4', false), there = linked('there.mp4')
  made.media = [a.file]
  a.away(true)
  const clips = [there.clip, a.clip, b.clip, { ...a.clip, id: 'again' }]
  await assert.rejects(writeDraft(folder, { ...project, clips }, signal), (error) => {
    assert.ok(error instanceof LinkedFileError)
    assert.deepEqual(error.clips, ['a.mp4', 'b.mp4', 'again'])
    return true
  })
})

test('says that the folder is missing only when it is, also when a linked file is missing too', async () => {
  const { made, folder, project, signal } = await start('both')
  const moved = linked('moved.mp4'), closed = linked('closed.mp4', false)
  const reason = (...clips: Media[]) => reasonOf(writeDraft(folder, { ...project, clips }, signal))
  made.media = [moved.file]
  moved.away(true)
  made.gone = true
  assert.equal(await reason(), folderIsMissing)
  assert.equal(await reason(moved.clip), folderIsMissing)
  assert.equal(await reason(closed.clip), folderIsMissing)
  made.gone = false
  // A file that is not linked was moved away, before the copy began or while it is written. The folder is there.
  assert.equal(await reason({ ...moved.clip, linked: undefined }), '“moved.mp4” cannot be found. Put the file back, or remove it from the project.')
  assert.equal(await reason(), 'Not there.')
  // Other reasons stay.
  made.media = []
  made.failing = new DOMException('From the browser.', 'QuotaExceededError')
  assert.equal(await reason(), 'There is not enough free space.')
})

test('a write that is stopped names no linked file', async () => {
  const { made, folder, project } = await start('stopped')
  const { clip, file, away } = linked('holiday.mp4')
  made.media = [file]
  away(true)
  for (const when of ['during', 'keys'] as const) {
    const stop = new AbortController()
    made.during = () => when === 'during' && stop.abort()
    made.keys = async function* () {
      stop.abort()
    }
    await assert.rejects(writeDraft(folder, { ...project, clips: [clip] }, stop.signal), (error: Error) => error.name !== 'LinkedFileError')
    assert.ok(stop.signal.aborted)
  }
})

test('a missing linked file is reported at once, not tried again, and named the same after a restart', async (t) => {
  const { folder, project, signal } = await start('mark')
  const clips = [linked('a.mp4', false).clip, linked('b.mp4', false).clip]
  const error = await writeDraft(folder, { ...project, clips }, signal).catch((error: Error) => error)
  const before = queued(t)
  before.errors.set('a', error as Error)
  before.add('a', 'One', true)
  assert.deepEqual(await before.pass(0), ['a One', 'failed LinkedFileError'])
  assert.deepEqual(await before.pass(60_000), [])
  const text = 'Folder save failed for “One”. Linked files are missing: “a.mp4” and “b.mp4”. Use Restore access or Relink folder in Media.'
  assert.equal(missingCopies(before.queue.missing), text)
  assert.deepEqual(before.reported, ['a'])
  // Opening a project finds its missing files by itself, so the mark has no ids.
  assert.deepEqual(before.queue.missing[0].error, { name: 'LinkedFileError', message: (error as Error).message })
  before.queue.stop()

  const { add, pass, queue, reported } = queued(t, before)
  await queue.load()
  assert.equal(missingCopies(queue.missing), text)
  add('a', 'One', true)
  assert.deepEqual(await pass(0), ['a One', 'saved'])
  assert.deepEqual(reported, ['a'])
  assert.deepEqual(queue.missing, [])
})

test('names the projects whose copies are missing, with the reason of the latest failure', () => {
  const text = (...names: string[]) => missingCopies(names.map((name, i) => ({ name, last: i, error: new DOMException('', i === names.length - 1 ? 'NotFoundError' : 'QuotaExceededError') })))
  const reason = 'The folder is missing. Bring it back or choose another one.'
  assert.equal(text('Harbor Walk'), `Folder save failed for “Harbor Walk”. ${reason}`)
  assert.equal(text('Harbor Walk', 'Teton Sunrise'), `Folder save failed for “Harbor Walk” and “Teton Sunrise”. ${reason}`)
  assert.equal(text('A', 'B', 'C'), `Folder save failed for “A”, “B” and “C”. ${reason}`)
  assert.equal(text('A', 'B', 'C', 'D'), `Folder save failed for “A”, “B” and 2 more projects. ${reason}`)
  assert.equal(text('A', 'B', 'C', 'D', 'E'), `Folder save failed for “A”, “B” and 3 more projects. ${reason}`)
  assert.equal(text(''), `Folder save failed for “Untitled edit”. ${reason}`)
  assert.equal(missingCopies([{ name: 'A', last: 2, error: { name: 'QuotaExceededError' } }, { name: 'B', last: 1, error: undefined }]), 'Folder save failed for “A” and “B”. There is not enough free space.')
  assert.equal(missingCopies([{ name: 'A', last: 1, error: undefined }]), 'Folder save failed for “A”.')
})

test('a copy is missing until that project is saved, whatever else is saved', async (t) => {
  const { add, fails, missing, pass, store } = queued(t)
  fails.set('a', 'InvalidStateError')
  add('a', 'One', true)
  await pass(0)
  // Not shown during the tries, but already stored.
  assert.deepEqual([missing(), [...store.kept.keys()]], [[], ['a']])
  await pass(2000)
  assert.deepEqual(missing(), [])
  await pass(10_000)
  assert.deepEqual(missing(), ['a One'])
  add('b', 'Other', true)
  assert.deepEqual(await pass(0), ['b Other', 'saved'])
  assert.deepEqual(missing(), ['a One'])
  fails.clear()
  add('a', 'Two', true)
  assert.deepEqual(await pass(0), ['a Two', 'saved'])
  assert.deepEqual([missing(), store.kept.size], [[], 0])
})

test('keeps the order of the first failures, and the name and error of the last one', async (t) => {
  const { add, fails, missing, pass, queue, store } = queued(t)
  fails.set('a', 'NotFoundError').set('b', 'QuotaExceededError')
  add('a', 'One', true)
  add('b', 'Other', true)
  await pass(0)
  assert.deepEqual(missing(), ['a One', 'b Other'])
  assert.match(missingCopies(queue.missing), /for “One” and “Other”. There is not enough free space.$/)
  fails.set('a', 'NoModificationAllowedError')
  add('a', 'Renamed', true)
  // It is missing already, so another reason is told at once, also while it is tried again.
  assert.deepEqual(await pass(0), ['a Renamed', 'failed NoModificationAllowedError'])
  assert.deepEqual(missing(), ['a Renamed', 'b Other'])
  assert.match(missingCopies(queue.missing), /for “Renamed” and “Other”. MattCut cannot write there./)
  assert.deepEqual([...store.kept.values()], queue.missing)
})

test('Retry save writes the open project and every one whose copy is missing, as it is stored now', async (t) => {
  const { add, fails, missing, pass, queue, states } = queued(t)
  fails.set('a', 'NotFoundError').set('b', 'NotFoundError').set('gone', 'NotFoundError')
  add('a', 'One', true)
  add('gone', 'Gone', true)
  add('b', 'Other', true)
  await pass(0)
  states.set('a', 'One by command')
  fails.clear()
  fails.set('b', 'QuotaExceededError')
  const open = { ...blank(), id: 'c', name: 'Open' }
  queue.retry(open)
  // The one that is not stored any more is not written, and nothing is missing of it.
  assert.deepEqual(await pass(0), ['a One by command', 'saved', 'c Open', 'saved'])
  assert.deepEqual(missing(), [])

  add('b', 'Other', true)
  await pass(0)
  assert.deepEqual(missing(), ['b Other'])
  queue.retry({ ...open, id: 'b', name: 'Other again' })
  assert.deepEqual(await pass(0), ['b Other again', 'failed QuotaExceededError'])
  assert.deepEqual(missing(), ['b Other again'])
  assert.deepEqual(await pass(60_000), [])
})

test('a restart between the failure and Retry save forgets nothing, with the project not open', async (t) => {
  const before = queued(t)
  before.fails.set('a', 'NotFoundError').set('b', 'QuotaExceededError')
  before.add('a', 'One', true)
  before.add('b', 'Other', true)
  await before.pass(0)
  const text = missingCopies(before.queue.missing)
  before.queue.stop()

  const { add, missing, pass, queue, states, store } = queued(t, before)
  states.set('a', 'One').set('b', 'Other')
  await queue.load()
  assert.deepEqual(missing(), ['a One', 'b Other'])
  assert.equal(missingCopies(queue.missing), text)
  // The open project is written as always, and nothing else by itself.
  add('b', 'Other', true)
  assert.deepEqual(await pass(60_000), ['b Other', 'saved'])
  assert.deepEqual(missing(), ['a One'])
  queue.retry({ ...blank(), id: 'b', name: 'Other' })
  assert.deepEqual((await pass(0)).sort(), ['a One', 'b Other', 'saved', 'saved'])
  assert.deepEqual([missing(), store.kept.size], [[], 0])
})

test('a restart during the tries does not lose the failure', async (t) => {
  const before = queued(t)
  before.fails.set('a', 'InvalidStateError')
  before.add('a', 'One', true)
  assert.deepEqual(await before.pass(0), ['a One'])
  before.queue.stop()
  const { missing, pass, queue } = queued(t, before)
  await queue.load()
  assert.deepEqual(missing(), ['a One'])
  assert.deepEqual(await pass(60_000), [])
})

test('a start drops the marks of projects that are deleted or gone, and keeps those of stored ones', async (t) => {
  const before = queued(t)
  before.fails.set('a', 'NotFoundError').set('b', 'NotFoundError').set('c', 'NotFoundError')
  for (const [id, name] of [['a', 'Deleted'], ['b', 'Gone'], ['c', 'Stored']]) before.add(id, name, true)
  await before.pass(0)
  before.queue.stop()

  // Nothing is dropped when it is not known what is stored.
  const unread = queued(t, before)
  unread.library.list = async () => { throw Error('Not readable.') }
  await unread.queue.load()
  assert.deepEqual(unread.missing(), ['a Deleted', 'b Gone', 'c Stored'])
  assert.deepEqual([...unread.store.kept.keys()], ['a', 'b', 'c'])

  const { library, missing, queue, store } = queued(t, before)
  library.list = async () => [{ id: 'a', deleted: true }, { id: 'c', deleted: false }, { id: 'other', deleted: false }]
  await queue.load()
  assert.deepEqual(missing(), ['c Stored'])
  assert.deepEqual([...store.kept.keys()], ['c'])
})

test('another folder gets the missing copies by itself, and stopping keeps them', async (t) => {
  const { add, fails, missing, pass, queue, states, store } = queued(t)
  fails.set('a', 'NotFoundError')
  add('a', 'One', true)
  await pass(0)
  states.set('a', 'One')
  queue.stop()
  assert.deepEqual([missing(), store.kept.size], [['a One'], 1])
  fails.clear()
  queue.justChosen = true
  queue.start({ id: 'other' } as DraftFolder)
  add('b', 'Open')
  assert.deepEqual(missing(), ['a One'])
  assert.deepEqual(await pass(650), ['a One', 'saved', 'b Open', 'saved'])
  assert.deepEqual([missing(), store.kept.size], [[], 0])
})

test('no copy is missing of a deleted project, also when a write of it still runs', async (t) => {
  const { add, during, fails, missing, pass, queue, store } = queued(t)
  fails.set('a', 'NotFoundError').set('b', 'InvalidStateError')
  add('a', 'One', true)
  await pass(0)
  queue.forget('a')
  assert.deepEqual([missing(), store.kept.size], [[], 0])
  // One that waits for its next try is not tried again.
  add('b', 'Other', true)
  await pass(0)
  queue.forget('b')
  assert.deepEqual([await pass(60_000), store.kept.size], [[], 0])
  during.write = () => queue.forget('a')
  add('a', 'One', true)
  assert.deepEqual(await pass(60_000), ['a One'])
  assert.deepEqual([missing(), store.kept.size], [[], 0])
  // After Restore it counts again.
  during.write = () => {}
  add('a', 'One', true)
  assert.deepEqual(await pass(0), ['a One', 'failed NotFoundError'])
  assert.deepEqual(missing(), ['a One'])
})

test('when marks cannot be stored, this session is still right', async (t) => {
  const { add, fails, missing, pass, store } = queued(t)
  store.broken.on = true
  fails.set('a', 'NotFoundError')
  add('a', 'One', true)
  assert.deepEqual(await pass(0), ['a One', 'failed NotFoundError'])
  assert.deepEqual(missing(), ['a One'])
  fails.clear()
  add('a', 'One', true)
  await pass(0)
  assert.deepEqual(missing(), [])
})

test('when the access to the folder ends, no missing copy is forgotten', async (t) => {
  const { add, fails, missing, pass, queue } = queued(t)
  const folder = { id: 'folder', directory: { queryPermission: async () => 'prompt' } } as unknown as DraftFolder
  queue.start(folder)
  fails.set('a', 'InvalidStateError').set('b', 'NotAllowedError')
  add('a', 'One', true)
  assert.deepEqual(await pass(0), ['a One'])
  add('b', 'Other', true)
  add('c', 'Waits', true)
  assert.deepEqual(await pass(0), ['b Other', 'failed NotAllowedError'])
  assert.deepEqual(missing(), ['a One', 'b Other', 'c Waits'])
  assert.deepEqual(await pass(60_000), [])
})

test('the marks are stored beside the folder, one for each project', async (t) => {
  settings.clear()
  lose = ''
  await saveDraftFolder({ id: 'folder' } as DraftFolder)
  settings.set('folder/a/moved', 'changed')
  const make = () => new DraftQueue(() => {}, () => {}, async () => { throw new DOMException('Full.', 'QuotaExceededError') }, async () => undefined)
  const queue = make(), rest = () => new Promise((done) => setTimeout(done, 20))
  queue.start({ id: 'folder' } as DraftFolder)
  queue.add({ ...blank(), id: 'a', name: 'One' }, true)
  queue.add({ ...blank(), id: 'b', name: 'Other' }, true)
  await rest()
  const next = make()
  await next.load()
  assert.deepEqual(next.missing, queue.missing)
  assert.deepEqual(next.missing.map(({ id, name, error }) => [id, name, error]), [
    ['a', 'One', { name: 'QuotaExceededError', message: 'Full.' }], ['b', 'Other', { name: 'QuotaExceededError', message: 'Full.' }],
  ])
  next.forget('a')
  await rest()
  assert.deepEqual([...settings.keys()], ['folder', 'folder/a/moved', 'failed/b'])
})

/** Every word that the panel shows from now on, each once in a row. */
function words(queue: DraftQueue) {
  const seen: string[] = []
  queue.changed = () => void (seen.at(-1) !== queue.word && seen.push(queue.word))
  return () => seen.splice(0)
}

test('says Saving… while every missing copy is queued or written, and Not saving between the tries', async (t) => {
  const { add, during, fails, pass, queue } = queued(t), seen = words(queue)
  add('a', 'One')
  await pass(650)
  assert.deepEqual(seen(), ['Saving…', 'Connected'])
  queue.justChosen = true
  fails.set('a', 'InvalidStateError')
  add('a', 'Two', true)
  await pass(0)
  // It waits for the timer of its next try now.
  assert.deepEqual(seen(), ['Saving…', 'Not saving'])
  during.write = () => assert.equal(queue.word, 'Saving…')
  await pass(2000)
  assert.deepEqual(seen(), ['Saving…', 'Not saving'])
  add('a', 'Edited')
  assert.equal(queue.word, 'Saving…')
  await pass(650)
  assert.deepEqual(seen(), ['Saving…', 'Not saving'])
  fails.clear()
  add('a', 'Edited again', true)
  await pass(0)
  assert.deepEqual(seen(), ['Saving…', 'Connected'])
})

test('says Saving… from an edit until the copy with the last edit is complete', async (t) => {
  const { add, during, pass, queue } = queued(t), seen = words(queue), finish: (() => void)[] = []
  during.write = () => new Promise<void>((done) => finish.push(done))
  assert.equal(queue.word, 'Connected')
  add('a', 'One')
  assert.equal(queue.word, 'Saving…')
  assert.deepEqual(await pass(650), ['a One'])
  assert.equal(queue.word, 'Saving…')
  add('a', 'Two')
  finish[0]()
  assert.deepEqual(await pass(0), ['saved', 'a Two'])
  assert.equal(queue.word, 'Saving…')
  // Also not for a moment between the two copies.
  assert.deepEqual(seen(), ['Saving…'])
  finish[1]()
  assert.deepEqual(await pass(0), ['saved'])
  assert.deepEqual([queue.word, seen()], ['Connected', ['Connected']])
})

test('says Saving… during the tries that are not shown, until the copy is complete', async (t) => {
  const { add, fails, missing, pass, queue } = queued(t), seen = words(queue)
  fails.set('a', 'InvalidStateError')
  add('a', 'One', true)
  for (const time of [0, 1999, 1, 9999]) {
    await pass(time)
    assert.deepEqual([queue.word, missing()], ['Saving…', []])
  }
  fails.clear()
  assert.deepEqual(await pass(1), ['a One', 'saved'])
  assert.deepEqual(seen(), ['Saving…', 'Connected'])
})

for (const [what, now, error, word] of [
  ['before a write', false, '', 'Connected'],
  ['during a write', true, '', 'Connected'],
  ['between the tries', true, 'InvalidStateError', 'Not saving'],
] as const)
  test(`stopping ${what} does not leave Saving…`, async (t) => {
    const { add, during, fails, pass, queue } = queued(t), seen = words(queue)
    let finish = () => {}
    if (error) fails.set('a', error)
    else during.write = () => new Promise<void>((done) => (finish = done))
    add('a', 'One', now)
    await pass(0)
    assert.equal(queue.word, 'Saving…')
    queue.stop()
    // The panel hears of it at once, not only when the write has ended.
    assert.deepEqual([queue.word, seen()], [word, ['Saving…', word]])
    finish()
    await pass(60_000)
    assert.equal(queue.word, word)
    assert.ok(!seen().includes('Saving…'))
  })

test('says Not saving as soon as one missing copy is neither queued nor written', async (t) => {
  const { add, fails, pass, queue, states } = queued(t), seen = words(queue)
  fails.set('a', 'NotFoundError').set('b', 'NotFoundError')
  add('a', 'One', true)
  add('b', 'Other', true)
  await pass(0)
  seen()
  states.set('a', 'One').set('b', 'Other')
  add('b', 'Other', true)
  await pass(0)
  assert.deepEqual(seen(), ['Not saving'])
  // Both are queued, and the first one fails again.
  fails.delete('b')
  queue.retry({ ...blank(), id: 'b', name: 'Other' })
  await pass(0)
  assert.deepEqual(seen(), ['Not saving', 'Saving…', 'Not saving'])
  fails.clear()
  queue.retry({ ...blank(), id: 'b', name: 'Other' })
  await pass(0)
  assert.deepEqual(seen(), ['Saving…', 'Connected'])
})

for (const [what, begin, word, writes] of [
  ['a restart with the open project missing', () => {}, 'Saving…', ['a One', 'saved']],
  ['a restart with another project missing', () => {}, 'Not saving', ['b Open', 'saved']],
  ['Change folder', (queue) => { queue.justChosen = true }, 'Saving…', ['a One', 'saved', 'b Open', 'saved']],
  ['Reconnect', (queue) => { queue.reconnected = true }, 'Saving…', ['a One', 'saved', 'b Open', 'saved']],
] as [string, (queue: DraftQueue) => void, string, string[]][])
  test(`says ${word} after ${what}`, async (t) => {
    const before = queued(t)
    before.fails.set('a', 'NotFoundError')
    before.add('a', 'One', true)
    await before.pass(0)
    before.queue.stop()
    const { add, pass, queue, states } = queued(t, before), open = writes.length === 2 ? writes[0] : 'b Open'
    states.set('a', 'One')
    await queue.load()
    begin(queue)
    queue.start({ id: 'other' } as DraftFolder)
    add(...(open.split(' ') as [string, string]), true)
    assert.equal(queue.word, word)
    assert.deepEqual(await pass(60_000), writes)
    assert.equal(queue.word, word === 'Saving…' ? 'Connected' : 'Not saving')
  })

test('a marked project that is gone loses its mark, and nothing is said to be saved', async (t) => {
  const { add, fails, pass, queue, store } = queued(t)
  fails.set('a', 'NotFoundError')
  add('a', 'One', true)
  await pass(0)
  queue.reconnected = true
  queue.start({ id: 'other' } as DraftFolder)
  add('b', 'Open')
  fails.set('b', 'NotFoundError')
  assert.deepEqual(await pass(650), ['b Open', 'failed NotFoundError'])
  assert.deepEqual([...store.kept.keys()], ['b'])
})

test('an edit during a copy keeps the note until its own copy has arrived', async (t) => {
  const { add, during, pass, store } = queued(t), notes: string[][] = []
  during.write = () => {
    notes.push([...store.waits])
    if (notes.length === 1) add('a', 'Two')
  }
  add('a', 'One')
  assert.deepEqual([...store.waits], ['a'])
  assert.deepEqual(await pass(650), ['a One', 'saved', 'a Two', 'saved'])
  assert.deepEqual([notes, [...store.waits]], [[['a'], ['a']], []])
})

/** A MattCut that was closed before it wrote the copies of these projects, and the next one. */
async function closedEarly(t: TestContext, ...names: string[]) {
  const before = queued(t)
  for (const name of names) {
    before.states.set(name, name)
    before.add(name, name)
  }
  before.queue.stop()
  const next = queued(t, before)
  next.queue.stop()
  return next
}

test('the next start writes the copies that waited, and says Saving… and never Not saving', async (t) => {
  const { add, missing, pass, queue, store } = await closedEarly(t, 'a', 'b'), seen = words(queue)
  await queue.load()
  assert.deepEqual([missing(), queue.word], [[], 'Connected'])
  queue.start({ id: 'folder' } as DraftFolder)
  assert.deepEqual(await pass(0), [])
  // The open project waited too, and is written once and as it is in the window.
  add('b', 'Open', true)
  assert.deepEqual(await pass(60_000), ['a a', 'saved', 'b Open', 'saved'])
  assert.deepEqual([seen(), missing(), store.waits.size], [['Saving…', 'Connected'], [], 0])
  // An edit alone changes the word too, because its copy is still to come.
  add('b', 'Edited')
  assert.equal(queue.word, 'Saving…')
})

test('a copy that waited and fails counts as missing from then on, and is not written by the next start', async (t) => {
  const { add, fails, missing, pass, queue, store } = await closedEarly(t, 'a')
  fails.set('a', 'NotFoundError')
  await queue.load()
  queue.start({ id: 'folder' } as DraftFolder)
  add('b', 'Open')
  assert.deepEqual(await pass(650), ['a a', 'failed NotFoundError', 'b Open', 'saved'])
  assert.deepEqual([missing(), queue.word, [...store.kept.keys()], store.waits.size], [['a a'], 'Not saving', ['a'], 0])
})

test('a deleted project loses its note, also when it was deleted before the start', async (t) => {
  const { library, pass, queue, store } = await closedEarly(t, 'a', 'b', 'c', 'd'), { list } = library
  library.list = async () => { throw Error('Not readable.') }
  await queue.load()
  assert.deepEqual([...store.waits], ['a', 'b', 'c', 'd'])
  library.list = async () => (await list()).filter(({ id }) => id !== 'b').map(({ id }) => ({ id, deleted: id === 'a' }))
  await queue.load()
  await pass(0)
  assert.deepEqual([...store.waits], ['c', 'd'])
  queue.forget('c')
  assert.deepEqual([...store.waits], ['d'])
})

test('Stop folder saves removes the notes', async (t) => {
  const { add, queue, store } = queued(t)
  add('a', 'One')
  queue.stop()
  assert.deepEqual([...store.waits], ['a'])
  await queue.forgetWaiting()
  assert.equal(store.waits.size, 0)
})

test('another folder gets the projects that waited, also the one that was being written', async (t) => {
  const { add, during, pass, queue, states, store } = queued(t)
  states.set('a', 'One').set('b', 'Other')
  during.write = () => {
    during.write = () => {}
    queue.stop()
    queue.justChosen = true
    queue.start({ id: 'other' } as DraftFolder)
    add('c', 'Open')
  }
  add('a', 'One')
  add('b', 'Other')
  assert.deepEqual(await pass(650), ['a One', 'a One', 'saved', 'b Other', 'saved', 'c Open', 'saved'])
  assert.equal(store.waits.size, 0)
})

test('without notes the copies are written as always', async (t) => {
  const { add, pass, queue, store } = await closedEarly(t, 'a')
  store.broken.on = true
  await queue.load()
  queue.start({ id: 'folder' } as DraftFolder)
  add('b', 'Open')
  assert.deepEqual(await pass(650), ['b Open', 'saved'])
  await queue.forgetWaiting()
})

test('the notes are stored beside the folder until the copies have arrived or failed', async () => {
  settings.clear()
  lose = ''
  const failing = new Set(['b']), rest = () => new Promise((done) => setTimeout(done, 20))
  const queue = new DraftQueue(() => {}, () => {}, async (_folder, { id }) => {
    if (failing.has(id)) throw new DOMException('Full.', 'QuotaExceededError')
    return undefined
  })
  queue.start({ id: 'folder' } as DraftFolder)
  queue.add({ ...blank(), id: 'a', name: 'One' }, false)
  queue.add({ ...blank(), id: 'b', name: 'Other' }, false)
  await rest()
  assert.deepEqual([...settings], [['waiting/a', 'a'], ['waiting/b', 'b']])
  queue.add({ ...blank(), id: 'b', name: 'Other' }, true)
  await rest()
  assert.deepEqual([...settings.keys()], ['failed/b'])
  queue.stop()
})
