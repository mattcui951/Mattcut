/** What a test did to its files: how much was read of each content, which contents cannot be read, and which files lost their original. A stored copy of those can be read. */
export const reading = { bytes: new Map<string, number>(), broken: new Set<string>(), gone: new Set<File>(), wait: async () => {} }
const tick = () => new Promise<void>((done) => setImmediate(done))

/** A file that notes how much of it is read. `content` names its bytes, and copies have the same one. */
export class MadeUpFile extends File {
  constructor(readonly source: Blob, readonly content: string, name: string, options: FilePropertyBag) {
    super([source], name, options)
  }
  private async read(blob: Blob) {
    await reading.wait()
    if (reading.broken.has(this.content) || reading.gone.has(this)) throw new DOMException('The file could not be read.', 'NotReadableError')
    reading.bytes.set(this.content, (reading.bytes.get(this.content) ?? 0) + blob.size)
    return Blob.prototype.arrayBuffer.call(blob) as Promise<ArrayBuffer>
  }
  override arrayBuffer() { return this.read(this.source) }
  override slice(from?: number, to?: number, type?: string) {
    const part = this.source.slice(from, to, type)
    part.arrayBuffer = () => this.read(this.source.slice(from, to))
    return part
  }
}
/** Files whose names differ only in the part behind the @ get the same key, and differ in a few bytes that the key does not read. */
export function madeUpFile(content: string, { name = content.split('@')[0] + '.mp4', type = 'video/mp4', lastModified = 1e12 } = {}) {
  const [same, own] = content.split('@')
  const parts = own === undefined ? [content] : [same.padEnd(66_000), own.padEnd(60), new Uint8Array(1_033_940)]
  return new MadeUpFile(new Blob(parts), content, name, { type, lastModified })
}
/** Names the bytes of a file, also after it got another name. */
export const contentOf = async (file: Blob) =>
  file instanceof MadeUpFile ? file.content : file.size < 66_000 ? file.text() : (await file.slice(0, 100).text()).trim() + '@' + (await file.slice(66_000, 66_060).text()).trim()

/** As the browser stores a value: files become new objects with the same bytes. */
function copy<T>(value: T, seen: (file: Blob) => void = () => {}): T {
  if (value instanceof Blob) {
    seen(value)
    const { type } = value, { name = '', lastModified = 0, content = undefined } = value as Partial<MadeUpFile>
    if (content === undefined) return new File([value], name, { type, lastModified }) as T
    return new MadeUpFile((value as unknown as MadeUpFile).source, content, name, { type, lastModified }) as T
  }
  if (typeof value === 'function') throw new DOMException('A function cannot be stored.', 'DataCloneError')
  if (typeof value !== 'object' || !value || value instanceof ArrayBuffer || ArrayBuffer.isView(value)) return value
  if (Array.isArray(value)) return value.map((one) => copy(one, seen)) as T
  return Object.fromEntries(Object.entries(value).map(([key, one]) => [key, copy(one, seen)])) as T
}
type Row = { value: unknown; bytes: number }
type Table = { path?: string; indexes: Map<string, string>; rows: Map<IDBValidKey, Row> }
type Database = { version: number; tables: Map<string, Table>; tail: Promise<void> }
type Event = { onsuccess?: () => void; onerror?: () => void; result?: unknown; error?: unknown }
const compare = (a: IDBValidKey, b: IDBValidKey) => (a < b ? -1 : a > b ? 1 : 0)

/** The storage of a profile. All its pages use it, also after a restart. */
export class MadeUpDisk {
  readonly databases = new Map<string, Database>()
  /** The bytes of files that it takes. */
  room = Infinity
  /** Comes before each transaction, which begins when this is done. Those of other pages go on. */
  between?: (page: MadeUpPage) => Promise<void> | undefined
  /** Every put and delete that was stored, as `put files <key>`. */
  readonly writes: string[] = []
  get used() {
    return [...this.databases.values()].flatMap(({ tables }) => [...tables.values()]).flatMap(({ rows }) => [...rows.values()]).reduce((sum, { bytes }) => sum + bytes, 0)
  }
  rows(database: string, table: string) {
    return [...(this.databases.get(database)?.tables.get(table)?.rows ?? [])].map(([, { value }]) => value as Record<string, any>)
  }
  /** What a test compares byte for byte. */
  async content() {
    const found: unknown[] = []
    for (const [name, { tables }] of this.databases) for (const [table, { rows }] of tables) for (const [key, { value }] of rows) {
      const files: string[] = [], text = JSON.stringify(value, (_, one) => {
        if (!(one instanceof Blob)) return one
        files.push(`${one.size} ${(one as File).lastModified} ${(one as File).name}`)
        return (one as MadeUpFile).content
      })
      found.push([name, table, key, text, files])
    }
    return found
  }
  /** IndexedDB as one page sees it. */
  page() { return new MadeUpPage(this) }
}
export class MadeUpPage {
  /** How many transactions the page began. */
  count = 0
  /** The page is gone before the transaction with this number, as when its process is killed. */
  killedAt = Infinity
  /** Fails a transaction of this database that writes, with this error. */
  failing?: { database: string; error: DOMException }
  /** The browser stores no files, as in some profiles. */
  refusesFiles = false
  /** Every record that is asked for fails with this. */
  unreadable?: Error
  constructor(readonly disk: MadeUpDisk) {}
  /** For each database the last transaction that waits for its turn. */
  readonly turns = new Map<string, Promise<void>>()
  get dead() { return this.count >= this.killedAt }
  open(name: string, version: number) {
    const request: Event & { onupgradeneeded?: () => void } = {}
    void tick().then(() => {
      let found = this.disk.databases.get(name)
      if (!found) this.disk.databases.set(name, (found = { version: 0, tables: new Map(), tail: Promise.resolve() }))
      const base = found
      request.result = {
        createObjectStore(table: string, { keyPath }: { keyPath?: string } = {}) {
          const made: Table = { path: keyPath, indexes: new Map(), rows: new Map() }
          base.tables.set(table, made)
          return { createIndex: (index: string, path: string) => made.indexes.set(index, path) }
        },
        transaction: (names: string | string[], mode = 'readonly') => new Transaction(this, name, base, [names].flat(), mode === 'readwrite'),
      }
      if (base.version < version) {
        base.version = version
        request.onupgradeneeded?.()
      }
      request.onsuccess?.()
    })
    return request
  }
}
class Transaction {
  oncomplete?: () => void
  onabort?: () => void
  error: unknown = null
  private state: 'open' | 'done' = 'open'
  private readonly waiting: { request: Event; act: () => unknown }[] = []
  private readonly rows = new Map<string, Map<IDBValidKey, Row>>()
  private readonly done: string[] = []
  constructor(private readonly page: MadeUpPage, private readonly name: string, private readonly base: Database, private readonly names: string[], private readonly writes: boolean) {
    const begin = () => { base.tail = base.tail.then(() => this.run()) }
    // The transactions of one page keep their order.
    if (page.disk.between) page.turns.set(name, (page.turns.get(name) ?? Promise.resolve()).then(() => page.disk.between?.(page)).then(begin))
    else begin()
  }
  private async run() {
    await tick()
    if (this.page.dead || ++this.page.count >= this.page.killedAt) return
    for (const name of this.names) this.rows.set(name, new Map(this.base.tables.get(name)!.rows))
    for (let next = this.waiting.shift(); next && this.state === 'open'; next = this.waiting.shift()) {
      const { request, act } = next
      try {
        request.result = act()
        request.onsuccess?.()
      } catch (error) {
        request.error = error
        request.onerror?.()
        this.stop(error)
      }
      await tick()
    }
    if (this.state !== 'open') return
    const { failing } = this.page
    if (this.writes && failing?.database === this.name) return this.stop(failing.error)
    this.state = 'done'
    if (this.writes) for (const [name, rows] of this.rows) this.base.tables.get(name)!.rows = rows
    this.page.disk.writes.push(...this.done)
    this.oncomplete?.()
  }
  private stop(error: unknown) {
    if (this.state === 'done') return
    this.state = 'done'
    this.error = error
    for (const { request } of this.waiting.splice(0)) {
      request.error = new DOMException('Aborted.', 'AbortError')
      request.onerror?.()
    }
    setImmediate(() => this.onabort?.())
  }
  abort() {
    if (this.state === 'done') throw new DOMException('It has ended.', 'InvalidStateError')
    this.stop(null)
  }
  private ask(act: () => unknown) {
    if (this.state === 'done') throw new DOMException('The transaction is not active.', 'TransactionInactiveError')
    const request: Event = {}
    this.waiting.push({ request, act })
    return request
  }
  objectStore(name: string) {
    const { path, indexes } = this.base.tables.get(name)!
    const rows = () => [...this.rows.get(name)!].sort(([a], [b]) => compare(a, b))
    const cursor = (list: () => [IDBValidKey, Row][]) => {
      let at = 0, all: [IDBValidKey, Row][] | undefined
      const step = () => {
        all ??= list()
        const found = all[at++]
        return found ? { key: found[0], value: copy(found[1].value), continue: () => { this.waiting.push({ request, act: step }) } } : null
      }
      const request = this.ask(step)
      return request
    }
    const readable = (value: unknown) => copy(value)
    return {
      get: (key: IDBValidKey) => this.ask(() => { if (this.page.unreadable) throw this.page.unreadable; return readable(this.rows.get(name)!.get(key)?.value) }),
      getAll: () => this.ask(() => rows().map(([, { value }]) => readable(value))),
      openCursor: () => cursor(rows),
      index: (index: string) => {
        const by = ({ value }: Row) => (value as Record<string, IDBValidKey>)[indexes.get(index)!]
        return {
          getAll: (key: IDBValidKey) => this.ask(() => rows().filter(([, row]) => by(row) === key).map(([, { value }]) => readable(value))),
          openCursor: (_: null, way: 'prev') => cursor(() => rows().sort(([, a], [, b]) => compare(by(a), by(b)) * (way === 'prev' ? -1 : 1))),
        }
      },
      put: (value: unknown, key?: IDBValidKey) => {
        if (!this.writes) throw new DOMException('Read only.', 'ReadOnlyError')
        // As in the browser the value is copied at once.
        let bytes = 0, broken = false
        const stored = copy(value, (file) => {
          bytes += file.size
          broken ||= reading.broken.has((file as Partial<MadeUpFile>).content ?? '') || reading.gone.has(file as File)
        })
        return this.ask(() => {
          if (bytes && this.page.refusesFiles) throw new DOMException('No files here.', 'DataCloneError')
          if (broken) throw new DOMException('The file could not be read.', 'DataError')
          const at = key ?? (stored as Record<string, IDBValidKey>)[path!], mine = this.rows.get(name)!
          const before = [...this.rows].reduce((sum, [table, now]) => sum + [...now.values()].reduce((all, row) => all + row.bytes, 0) - [...this.base.tables.get(table)!.rows.values()].reduce((all, row) => all + row.bytes, 0), this.page.disk.used)
          if (bytes && before - (mine.get(at)?.bytes ?? 0) + bytes > this.page.disk.room) throw new DOMException('There is no space.', 'QuotaExceededError')
          mine.set(at, { value: stored, bytes })
          this.done.push(`put ${name} ${at}`)
          return at
        })
      },
      delete: (key: IDBValidKey) => this.ask(() => {
        if (this.rows.get(name)!.delete(key)) this.done.push(`delete ${name} ${key}`)
      }),
    }
  }
}
