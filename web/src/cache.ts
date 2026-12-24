// Working copies of videos and rendered parts of timelines. The files lie in the browser's private storage, and a
// database of its own has one record per finished file. The preview reads them, and nothing else does.
import { useSyncExternalStore } from 'react'
import { cacheFolder } from './cache-names'
import type { CacheRequest } from './cache-worker'
import { directory, noSpace, removeFiles } from './export-file'
import { work } from './work'

export type Kind = 'copy' | 'render'
type Entry = { name: string; kind: Kind; size: number; used: number }
/** One file to make. */
export type Job = {
  name: string
  kind: Kind
  /** What is made, for the list of jobs. */
  label: string
  /** The size to expect. */
  bytes: number
  request: () => CacheRequest
  /** Whether the file is still wanted when its turn comes. */
  applies?: () => boolean | Promise<boolean>
  /** Gets the reason, which is empty when the source cannot be used. */
  failed: (message: string) => void
}
type Active = Job & { progress: number; control: AbortController; worker?: Worker }

export const cacheLimits = [2, 5, 10, 20, 50]
const defaultLimit = 10
const limitKey = 'mattcut-cache-limit'
const lockName = (name: string) => 'mattcut-cache:' + name
/** How long a file in use may take to be let go before it stays. */
const patience = 10_000

export type CacheState = {
  /** Unknown until the store has been opened. */
  supported?: boolean
  entries: ReadonlyMap<string, Entry>
  jobs: readonly Readonly<Active>[]
  /** The share of all jobs since the list was last empty. */
  share: number
  waiting: boolean
}
let state: CacheState = { entries: new Map(), jobs: [], share: 0, waiting: false }
const listeners = new Set<() => void>(), watchers = new Set<() => void>()
const listen = (to: Set<() => void>) => (listener: () => void) => {
  to.add(listener)
  return () => {
    to.delete(listener)
  }
}
/** Runs after every change of the store or its jobs. */
export const subscribeCache = listen(listeners)
/** Runs after a change of the files that the preview can show. */
export const watchFiles = listen(watchers)
export const cacheState = () => state
export const useCache = () => useSyncExternalStore(subscribeCache, cacheState)
function change(patch: Partial<CacheState> = {}) {
  state = { ...state, ...patch }
  settleHolds()
  for (const listener of listeners) listener()
  if (!('jobs' in patch) && !('waiting' in patch)) for (const watcher of watchers) watcher()
}

let opening: Promise<IDBDatabase> | undefined
const database = () =>
  (opening ??= new Promise((ok, bad) => {
    const request = indexedDB.open('mattcut-cache', 1)
    request.onupgradeneeded = () => request.result.createObjectStore('files', { keyPath: 'name' })
    request.onsuccess = () => ok(request.result)
    request.onerror = () => bad(request.error)
  }))
async function records<T>(mode: IDBTransactionMode, act: (store: IDBObjectStore) => IDBRequest<T>) {
  const transaction = (await database()).transaction('files', mode)
  const request = act(transaction.objectStore('files'))
  return new Promise<T>((ok, bad) => {
    transaction.oncomplete = () => ok(request.result)
    transaction.onabort = () => bad(transaction.error)
  })
}
const read = (name: string) => records<Entry | undefined>('readonly', (store) => store.get(name))

let channel: BroadcastChannel | undefined
/** Reads the records again, here and in other tabs. */
async function reload(tell = true) {
  const list = await records<Entry[]>('readonly', (store) => store.getAll())
  if (tell) channel?.postMessage('')
  change({ entries: new Map(list.map((entry) => [entry.name, entry])) })
}

let started: Promise<void> | undefined
/** Opens the store, and removes what a closed page left half made. */
export const openCache = () => (started ??= start())
async function start() {
  try {
    if (!navigator.locks) throw Error()
    const files = new Set<string>()
    for await (const name of (await directory(cacheFolder)).keys()) files.add(name)
    const list = await records<Entry[]>('readonly', (store) => store.getAll())
    for (const { name } of list) if (!files.has(name)) await records('readwrite', (store) => store.delete(name))
    channel = new BroadcastChannel('mattcut-cache')
    channel.onmessage = () => void reload(false)
    await reload(false)
    // Waits for a file that is being made. A page that just closed can still hold its lock for a moment.
    for (const name of files)
      if (!state.entries.has(name))
        void navigator.locks.request(lockName(name), async () => {
          if (!(await read(name))) await removeFiles(name, cacheFolder)
        })
    change({ supported: true })
  } catch {
    change({ supported: false })
  }
}

type Held = { url: string; users: number; free: () => void }
/** The files this page may show. Each has a shared lock, so that no tab removes it. */
const held = new Map<string, Held>()
const locking = new Set<string>()
const removing = new Set<string>()
/** Files that this page could not play. */
const broken = new Set<string>()
const wanted: Record<Kind, ReadonlySet<string>> = { copy: new Set(), render: new Set() }
const isWanted = (name: string) => (wanted.copy.has(name) || wanted.render.has(name)) && !removing.has(name) && !broken.has(name) && state.entries.has(name)

/** Tells which files of a kind the open project can use. */
export function wantFiles(kind: Kind, names: Iterable<string>) {
  const next = new Set(names)
  if (next.size === wanted[kind].size && [...next].every((name) => wanted[kind].has(name))) return
  wanted[kind] = next
  change()
}
function settleHolds() {
  for (const [name, one] of held)
    if (!one.users && !isWanted(name)) {
      held.delete(name)
      URL.revokeObjectURL(one.url)
      one.free()
    }
  for (const name of [...wanted.copy, ...wanted.render]) if (isWanted(name) && !held.has(name) && !locking.has(name)) void hold(name)
}
async function hold(name: string) {
  locking.add(name)
  // Another tab may be removing it. It then tells when that is done.
  await navigator.locks.request(lockName(name), { mode: 'shared', ifAvailable: true }, async (lock) => {
    const file = lock && (await read(name)) && (await (await directory(cacheFolder)).getFileHandle(name).then((handle) => handle.getFile(), () => undefined))
    if (!file) return
    const [first] = new Uint8Array(await file.slice(0, 1).arrayBuffer())
    const url = URL.createObjectURL(file.slice(0, file.size, first === 0x1a ? 'video/webm' : 'video/mp4'))
    void records('readwrite', (store) => store.put({ name, kind: state.entries.get(name)?.kind ?? 'copy', size: file.size, used: Date.now() } satisfies Entry))
    await new Promise<void>((free) => {
      held.set(name, { url, users: 0, free })
      locking.delete(name)
      change()
    })
  }).catch(() => undefined)
  locking.delete(name)
}
/** Whether the preview can show this file now. */
export const isHeld = (name: string) => held.has(name) && isWanted(name)
/** The address of a file for as long as something shows it. */
export function takeFile(name: string): { url: string; free: () => void } {
  const one = held.get(name)!
  one.users++
  return {
    url: one.url,
    free: () => {
      one.users--
      // Not within a drawing.
      queueMicrotask(() => change())
    },
  }
}

/** Removes one file unless someone uses it. The record goes first, because a file without one does not count. */
async function drop(name: string, wait = 0) {
  const act = async (lock: Lock | null) => {
    if (!lock) return false
    await records('readwrite', (store) => store.delete(name))
    await removeFiles(name, cacheFolder)
    return true
  }
  const options: LockOptions = wait ? { signal: AbortSignal.timeout(wait) } : { ifAvailable: true }
  return navigator.locks.request(lockName(name), options, act).catch(() => false)
}
/** Removes files, also ones that the open project uses. The preview changes over to the originals first. */
export async function removeCached(names: string[]) {
  for (const name of names) removing.add(name)
  change()
  await Promise.all(names.map((name) => drop(name, patience)))
  for (const name of names) removing.delete(name)
  await reload()
}
/** Removes a file that cannot be played. */
export function removeBroken(name: string) {
  if (broken.has(name)) return
  broken.add(name)
  void removeCached([name])
}
export const cachedNames = (kind: Kind) => [...state.entries.values()].filter((entry) => entry.kind === kind).map(({ name }) => name)

export function cacheLimit() {
  try {
    const saved = Number(localStorage.getItem(limitKey))
    if (cacheLimits.includes(saved)) return saved
  } catch {
    // Storage can be blocked.
  }
  return defaultLimit
}
export async function setCacheLimit(gigabytes: number) {
  try {
    localStorage.setItem(limitKey, String(gigabytes))
  } catch {
    // As above.
  }
  change()
  await makeRoom(0)
}
/** Removes the files used longest ago until so many bytes fit into the limit and the browser's storage. */
async function makeRoom(bytes: number) {
  await reload(false)
  const { quota, usage = 0 } = await navigator.storage.estimate()
  const list = [...state.entries.values()].sort((a, b) => a.used - b.used)
  const sum = (some: Entry[]) => some.reduce((total, { size }) => total + size, 0)
  let over = Math.max(sum(list) + bytes - cacheLimit() * 1e9, quota === undefined ? 0 : usage + bytes - quota)
  if (over <= 0) return
  const { held: locks = [] } = await navigator.locks.query()
  const used = new Set(locks.map(({ name }) => name)), idle = list.filter(({ name }) => !used.has(lockName(name)))
  if (bytes && sum(idle) < over) throw noSpace(bytes)
  for (const { name, size } of idle) {
    if (over <= 0) break
    if (await drop(name)) over -= size
  }
  await reload()
  if (bytes && over > 0) throw noSpace(bytes)
}

const pauses = new Set<string>()
let resume: (() => void) | undefined
/** Holds all jobs back while something needs the computer for itself, also the one that is running. */
export function pauseJobs(reason: string, on: boolean) {
  if (on === pauses.has(reason)) return
  if (on) pauses.add(reason)
  else pauses.delete(reason)
  for (const { worker } of state.jobs) worker?.postMessage({ type: pauses.size ? 'pause' : 'resume' } satisfies CacheRequest)
  if (!pauses.size) resume?.()
  if (state.waiting !== !!pauses.size) change({ waiting: !!pauses.size })
}

let queue: Active[] = []
let finished = 0
let running = false
function showJobs() {
  const all = finished + queue.length
  change({ jobs: [...queue], share: all ? (finished + queue.reduce((sum, { progress }) => sum + progress, 0)) / all : 0 })
}
export function addJobs(jobs: Job[]) {
  const known = new Set(queue.map(({ name }) => name))
  queue = [...queue, ...jobs.filter(({ name }) => !known.has(name) && !state.entries.has(name)).map((job) => ({ ...job, progress: 0, control: new AbortController() }))]
  showJobs()
  void run()
}
/** Cancels some jobs, or all of them. */
export function cancelJobs(names?: string[]) {
  const gone = queue.filter(({ name }) => !names || names.includes(name))
  queue = queue.filter((job) => !gone.includes(job))
  for (const { control } of gone) control.abort()
  showJobs()
}
async function run() {
  if (running) return
  running = true
  while (queue.length) {
    if (pauses.size) {
      await new Promise<void>((go) => {
        resume = go
      })
      continue
    }
    const job = queue[0]
    try {
      if (!job.applies || (await job.applies())) await make(job)
    } catch (error) {
      if (!job.control.signal.aborted) job.failed(error instanceof Error ? error.message : '')
    }
    if (queue.includes(job)) {
      queue = queue.filter((other) => other !== job)
      finished++
    }
    if (!queue.length) finished = 0
    showJobs()
  }
  running = false
}
/** Makes one file. The lock keeps other tabs from making it too, and from taking it for a leftover. */
async function make(job: Active) {
  const { name, kind, bytes, control: { signal } } = job
  try {
    await navigator.locks.request(lockName(name), { signal }, async () => {
      if (await read(name)) return
      await makeRoom(bytes)
      signal.throwIfAborted()
      try {
        job.worker = new Worker(new URL('./cache-worker.ts', import.meta.url), { type: 'module' })
        const done = work<number>(job.worker, job.request(), (share) => {
          job.progress = share
          if (!signal.aborted) showJobs()
        }, signal)
        if (pauses.size) job.worker.postMessage({ type: 'pause' } satisfies CacheRequest)
        const size = await done
        broken.delete(name)
        await records('readwrite', (store) => store.put({ name, kind, size, used: Date.now() } satisfies Entry))
      } catch (error) {
        await removeFiles(name, cacheFolder)
        throw error
      } finally {
        job.worker = undefined
      }
    })
  } finally {
    await reload()
  }
  await makeRoom(0)
}
