import { readFileSync } from 'node:fs'
import { compileFunction } from 'node:vm'

/**
 * A made-up browser and password server for the offline copy. The real text of
 * offline-worker.js and the real signOut() run in it. Every store, lock and
 * request takes a turn of its own, and the seed decides whose turn comes next,
 * so the same seed always gives the same order.
 */
export const day = 86_400_000
export const prefix = 'mattcut-static-'
const site = 'https://site.example'
export const root = site + '/mattcut/'
/** The lines that the site puts on its password form. */
const formLines =
  "caches.keys().then((names) => { for (const name of names) if (name.startsWith('mattcut-static-')) caches.delete(name) })"

export class Reply {
  status: number
  headers: Headers
  content: string
  /** Gives back the place of its download, if that has one. */
  letGo = () => {}
  body = { cancel: async () => this.letGo() }
  constructor(content: string | ArrayBuffer | null = '', init: { status?: number; headers?: HeadersInit } = {}) {
    this.content = content instanceof ArrayBuffer ? Buffer.from(content).toString() : (content ?? '')
    this.status = init.status ?? 200
    this.headers = new Headers(init.headers)
  }
  get ok() { return this.status >= 200 && this.status < 300 }
  clone() { return new Reply(this.content, this) }
  async text() { this.letGo(); return this.content }
  async arrayBuffer() { this.letGo(); return new Uint8Array(Buffer.from(this.content)).buffer }
}

const parameters = [
  'self', 'caches', 'navigator', 'fetch', 'Response', 'Headers', 'URL', 'Date', 'setTimeout', 'clearTimeout', 'crypto',
]
const source = readFileSync(new URL('../scripts/offline-worker.js', import.meta.url), 'utf8')
const compiled = new Map<string, Function>()

export const filesOf = (release: number) => [
  'index.html', 'mark.svg', 'speech/recognize.js', `assets/index-${release}.js`, `assets/style-${release}.css`,
  `assets/panel-${release}.js`, 'demo/a.mp4',
]
export const cacheOf = (release: number) => prefix + 'b' + release
const urlOf = (file: string) => (file === 'index.html' ? root : root + file)

type Store = Map<string, Reply>
type Task = { label: string; run: () => void }
type Tab = { shows: string; release?: number }
type Worker = { release: number; send: (type: string, extra?: object) => { answer?: Promise<Reply>; done: Promise<void> } }
/** Chromium lets an installing worker have three downloads whose answers are not read, cancelled or stored. */
type Places = { free: number; waiting: (() => void)[] }
type Lock = { mode: string; run: () => void }

/** Everything that survives the end of the browser. */
export class World {
  caches = new Map<string, Store>()
  local = new Map<string, string>([['mattcut-setting', 'kept']])
  cookie = ''
  active = 0

  // The server.
  release = 1
  online = true
  sessions = new Map<string, number>()
  refuseSignOut = false
  loseFiles = 0
  /** Answers with this status instead, by path. */
  answers: Record<string, number> = {}
  dates = true
  /** The browser holds only a part of these files, and answers with it until it is told to load anew. */
  partly = new Set<string>()
  requests: string[] = []
  /** Turns whose label this returns true for have to wait. */
  hold: (label: string) => boolean = () => false

  // The computer.
  now = Date.UTC(2026, 11, 25, 12)
  skew = 0
  /** The disk is full: 'until files go' ends with the deletion of a copy, 'for good' does not. */
  full: '' | 'until files go' | 'for good' = ''
  /** The browser refuses the cache storage, as Firefox did in private windows. */
  denied = false
  /** The deletion of a cache fails. */
  stuck = false

  // The running browser.
  tasks: Task[] = []
  timers: { at: number; run: () => void }[] = []
  locks = new Map<string, { held: string[]; queue: Lock[] }>()
  generation = 0
  worker?: Worker
  updating?: Promise<string>
  tabs: Tab[] = []
  background: Promise<unknown>[] = []

  /** Signed out through MattCut or after a 401 whose handling has ended. */
  closed = false
  /** Counts what may rightly change an older copy: a sign-out, a refused editor page, the form. */
  closings = 0
  /** Of these, the ones that have not ended yet. */
  closing = new Set<object>()
  /** Openings whose event has not ended yet. */
  openings = new Set<object>()
  reloads = 0
  complaints: string[] = []
  random: () => number

  constructor(public privateSite = true, public seed = 1, public lines = true) {
    let state = seed
    this.random = () => {
      state = (state + 0x6d2b79f5) | 0
      let t = Math.imul(state ^ (state >>> 15), 1 | state)
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296
    }
    this.caches.set('mattcut-speech-3.8.1-tiny-v1', new Map([[root + 'speech/tiny-v1/a.onnx', new Reply('speech model')]]))
    this.caches.set('mattcut-local-models-campplus1-silero5-opus1', new Map([[root + 'speakers/silero-v5.onnx', new Reply('voice model')]]))
    this.caches.set('other-mattcut-static-b1', new Map([[root + 'a', new Reply('of another program')]]))
  }

  // --- turns ---------------------------------------------------------------

  /** Does one thing in a turn of its own. In a browser that has ended it never comes. */
  turn<T>(label: string, act: () => T, generation = this.generation): Promise<T> {
    return new Promise((ok, fail) => {
      if (generation !== this.generation) return
      this.tasks.push({ label, run: () => { try { ok(act()) } catch (e) { fail(e) } } })
    })
  }
  async tick() {
    const ready = this.tasks.filter((task) => !this.hold(task.label))
    if (!ready.length) return false
    const task = ready[Math.floor(this.random() * ready.length)]
    this.tasks.splice(this.tasks.indexOf(task), 1)
    task.run()
    await new Promise(setImmediate)
    return true
  }
  /** Runs until nothing but held turns and timers is left. */
  async drain() {
    await new Promise(setImmediate)
    for (let i = 0; await this.tick(); i++) if (i > 20_000) throw Error('This never comes to rest.')
  }
  /** Lets made-up time pass, with every timer at its moment. */
  async pass(ms: number) {
    const end = this.now + ms
    for (;;) {
      await this.drain()
      const next = this.timers.filter((timer) => timer.at <= end).sort((a, b) => a.at - b.at)[0]
      if (!next) break
      this.timers.splice(this.timers.indexOf(next), 1)
      this.now = Math.max(this.now, next.at)
      next.run()
    }
    this.now = end
  }
  rest() { return this.pass(60_000) }

  // --- what a page and a worker see ------------------------------------------

  scope(places?: Places) {
    const world = this
    const generation = this.generation
    const turn = <T>(label: string, act: () => T) => world.turn(label, act, generation)
    const store = <T>(label: string, act: () => T) => turn(label, () => {
      if (world.denied) throw new DOMException('The operation is insecure.', 'SecurityError')
      if (world.full && label.startsWith('cache put')) throw new DOMException('Quota exceeded.', 'QuotaExceededError')
      return act()
    })
    const address = (request: string | { url: string }) =>
      new URL(typeof request === 'string' ? request : request.url, root).href
    const handle = (entries: Store) => ({
      match: (url: string) => store('cache match', () => entries.get(address(url))?.clone()),
      keys: () => store('cache keys', () => [...entries.keys()].map((url) => ({ url }))),
      put: (url: string, reply: Reply) => {
        const saved = reply.clone()
        return store('cache put ' + address(url).slice(root.length), () => { entries.set(address(url), saved) }).finally(reply.letGo)
      },
      delete: (url: string) => store('cache remove', () => entries.delete(address(url))),
    })
    const caches = {
      open: (name: string) => store('open ' + name, () => {
        if (!world.caches.has(name)) world.caches.set(name, new Map())
        return handle(world.caches.get(name)!)
      }),
      has: (name: string) => store('has', () => world.caches.has(name)),
      keys: () => store('names', () => [...world.caches.keys()]),
      delete: (name: string) => store('delete ' + name, () => {
        if (world.stuck) throw new DOMException('The deletion failed.', 'UnknownError')
        if (world.full === 'until files go' && world.caches.get(name)?.size) world.full = ''
        return world.caches.delete(name)
      }),
      match: (url: string, options?: { cacheName?: string }) => store('match', () => {
        for (const [name, entries] of world.caches)
          if (!options?.cacheName || options.cacheName === name) {
            const found = entries.get(address(url))
            if (found) return found.clone()
          }
      }),
    }
    const locks = {
      request: (name: string, a: any, b?: any) => {
        const options = b ? a : {}
        const act = b ?? a
        const mode: string = options.mode ?? 'exclusive'
        if (generation !== world.generation) return new Promise(() => {})
        const lock = world.locks.get(name) ?? { held: [] as string[], queue: [] as Lock[] }
        world.locks.set(name, lock)
        const free = () => !lock.held.length || (mode === 'shared' && lock.held.every((m) => m === 'shared'))
        const pump = () => {
          const next = lock.queue[0]
          if (!next || (lock.held.length && (next.mode !== 'shared' || lock.held.includes('exclusive')))) return
          lock.queue.shift()
          lock.held.push(next.mode)
          next.run()
          pump()
        }
        return new Promise((ok, fail) => {
          if (options.ifAvailable && (lock.queue.length || !free()))
            return void turn('no lock', () => {}).then(() => act(null)).then(ok, fail)
          lock.queue.push({ mode, run: () => void turn('lock ' + name, () => {}).then(() => act({ name, mode }))
            .finally(() => { lock.held.splice(lock.held.indexOf(mode), 1); pump() }).then(ok, fail) })
          pump()
        })
      },
    }
    const fetch = (request: any, init: any = {}) => new Promise<Reply>((ok, fail) => {
      const path = address(request).slice(root.length).split('?')[0]
      const signal: AbortSignal | undefined = init.signal
      const cookie = world.cookie
      if (signal?.aborted) return fail(signal.reason)
      let has = false
      const letGo = () => {
        if (!has || !places) return
        has = false
        places.free++
        places.waiting.shift()?.()
      }
      const ask = () => {
        if (places) { has = true; places.free-- }
        void turn('ask ' + path, () => {
          const reply = world.serve(path, cookie)
          if (init.cache === 'reload') world.partly.delete(path)
          return world.partly.has(path) ? new Reply('a part', { status: 206 }) : reply
        }).then(
          (reply) => turn('answer ' + path, () => {
            reply.letGo = letGo
            if (path === '' && reply.status === 401) {
              world.closings++
              for (const opening of world.openings) world.closing.add(opening)
            }
            return reply
          }).then(ok),
          (e) => turn('answer ' + path, letGo).then(() => fail(e)),
        )
      }
      signal?.addEventListener('abort', () => {
        if (places) places.waiting = places.waiting.filter((one) => one !== ask)
        letGo()
        fail(signal.reason)
      })
      if (places && !places.free) places.waiting.push(ask)
      else ask()
    })
    const setTimeout = (run: () => void, ms = 0) => {
      const timer = { at: world.now + ms, run }
      if (generation === world.generation) world.timers.push(timer)
      return timer
    }
    const clearTimeout = (timer: any) => { world.timers = world.timers.filter((t) => t !== timer) }
    const date = { now: () => world.now + world.skew, parse: Date.parse }
    return { caches, locks, fetch, setTimeout, clearTimeout, date, generation }
  }

  // --- the server --------------------------------------------------------------

  valid(cookie = this.cookie) { return (this.sessions.get(cookie) ?? 0) > this.now }
  serve(path: string, cookie: string) {
    if (!this.online) throw TypeError('Failed to fetch')
    this.requests.push(path)
    const n = this.release
    if (path === 'offline.js') return new Reply(String(n))
    if (path === 'api/logout') {
      if (this.refuseSignOut) return new Reply('', { status: 500 })
      this.sessions.delete(cookie)
      if (this.cookie === cookie) this.cookie = ''
      return new Reply('', { status: 204 })
    }
    const headers: Record<string, string> = this.dates ? { Date: new Date(this.now).toUTCString() } : {}
    if (this.answers[path]) return new Reply('', { status: this.answers[path], headers })
    if (this.privateSite && !this.valid(cookie)) return new Reply('FORM', { status: 401, headers })
    if (path === '') {
      if (this.privateSite) headers['X-MattCut-Session-Until'] = String(this.sessions.get(cookie))
      return new Reply('EDITOR ' + n, { headers })
    }
    if (!filesOf(n).includes(path)) return new Reply('', { status: 404, headers })
    if (this.loseFiles && path !== 'index.html') {
      this.loseFiles--
      return new Reply('', { status: 500, headers })
    }
    return new Reply(path + ' of ' + n, { headers })
  }
  signIn(until = this.now + 7 * day) {
    this.cookie = 'session ' + this.sessions.size + ' ' + this.random()
    this.sessions.set(this.cookie, until)
    this.closed = false
  }
  changePassword() { this.sessions.clear() }

  // --- the browser -------------------------------------------------------------

  start(release: number, places?: Places): Worker {
    const { caches, locks, fetch, setTimeout, clearTimeout, date } = this.scope(places)
    const listeners: Record<string, (event: any) => void> = {}
    const self = {
      registration: { scope: root },
      addEventListener: (type: string, act: (event: any) => void) => { listeners[type] = act },
      skipWaiting: () => this.turn('skip waiting', () => {}),
      clients: { claim: () => this.turn('claim', () => {}) },
    }
    const key = release + ' ' + this.privateSite
    if (!compiled.has(key)) {
      const manifest = {
        entry: `/mattcut/assets/index-${release}.js`, files: filesOf(release), build: 'b' + release,
        html: 'EDITOR ' + release, ...(this.privateSite && { privateSite: true }),
      }
      compiled.set(key, compileFunction('const manifest=' + JSON.stringify(manifest) + '\n' + source, parameters))
    }
    compiled.get(key)!(self, caches, { locks }, fetch, Reply, Headers, URL, date, setTimeout, clearTimeout, crypto)
    return {
      release,
      send: (type, extra = {}) => {
        let pending = 1
        let failed: unknown
        let answer: Promise<Reply> | undefined
        let finish!: () => void
        const done = new Promise<void>((ok, fail) => { finish = () => (failed ? fail(failed) : ok()) })
        done.catch(() => {})
        const less = () => { if (!--pending) finish() }
        const waitUntil = (work: Promise<unknown>) => {
          if (!pending) throw Error('InvalidStateError: the event has ended')
          pending++
          Promise.resolve(work).then(less, (e) => { failed ??= e; less() })
        }
        const respondWith = (work: Promise<Reply>) => { answer = Promise.resolve(work); waitUntil(answer.catch(() => {})) }
        listeners[type]?.({ ...extra, waitUntil, respondWith })
        less()
        return { answer, done }
      },
    }
  }
  current() {
    if (!this.active) return
    if (this.worker?.release !== this.active) this.worker = this.start(this.active)
    return this.worker
  }
  counts(name: string) {
    const store = this.caches.get(name)
    const page = store?.get(root)
    const number = this.caches.get('mattcut-session')?.values().next().value?.content ?? ''
    const every = filesOf(Number(name.slice(cacheOf(0).length - 1))).every((file) => store?.has(urlOf(file)))
    return !!page && every && (!this.privateSite ||
      ((page.headers.get('X-MattCut-Sign-Out') ?? '') === number && Number(page.headers.get('X-MattCut-Session-Until')) > this.now))
  }
  text(name: string) {
    return JSON.stringify([...(this.caches.get(name) ?? [])].map(([url, r]) => [url, r.content, [...r.headers]]))
  }
  /** Registers the worker, or looks for a new one, as the editor does. */
  update() {
    return (this.updating ??= (async () => {
      const release = Number((await this.scope().fetch('offline.js')).content)
      if (release === this.active) return 'same'
      // Without a password a page that loads index.html adds that one entry, also while an installation runs.
      const copy = (name: string) => JSON.stringify([...(this.caches.get(name) ?? [])]
        .filter(([url]) => url !== root + 'index.html').map(([url, r]) => [url, r.content, [...r.headers]]))
      const older = [...this.caches.keys()]
        .filter((name) => name.startsWith(prefix) && name !== cacheOf(release) && this.counts(name))
        .map((name) => [name, copy(name)])
      const closings = this.closing.size ? -1 : this.closings
      const places: Places = { free: 3, waiting: [] }
      const worker = this.start(release, places)
      try {
        await worker.send('install').done
        // The limit ends with the installation.
        places.free = Infinity
      } catch {
        if (closings === this.closings)
          for (const [name, text] of older)
            if (copy(name) !== text) this.complaints.push('a failed installation changed ' + name)
        return 'failed'
      }
      this.active = release
      this.worker = worker
      await worker.send('activate').done
      return 'active'
    })().catch(() => 'failed').finally(() => { this.updating = undefined }))
  }
  /** The browser loses the registration of the worker and keeps the caches. The next look installs the release again. */
  loseRegistration() {
    if (this.updating) return
    this.active = 0
    this.worker = undefined
  }
  /** One request of a page for a program file. */
  load(path: string) {
    const url = root + path
    const { answer } = this.current()?.send('fetch', { request: { url, method: 'GET', mode: 'no-cors', headers: new Headers() } }) ?? {}
    return answer ?? this.scope().fetch(url)
  }
  /** Opens MattCut in a new tab. */
  open() {
    const tab: Tab = { shows: 'nothing yet' }
    this.tabs.push(tab)
    const request = { url: root, method: 'GET', mode: 'navigate', headers: new Headers() }
    const { answer, done } = this.current()?.send('fetch', { request }) ?? { answer: undefined, done: undefined }
    const asked = answer ?? this.scope().fetch(root)
    if (done) {
      const end = () => { this.openings.delete(tab); this.closing.delete(tab) }
      this.openings.add(tab)
      void done.then(end, end)
    }
    const shown = asked.then((reply) => {
      if (reply.content.startsWith('EDITOR')) {
        tab.shows = 'editor'
        tab.release = Number(reply.content.slice(7))
        void this.load(`assets/index-${tab.release}.js`).catch(() => {})
        void this.load('mark.svg').catch(() => {})
        void this.update()
      } else if (reply.status === 401) {
        tab.shows = 'form'
        if (this.lines) this.closings++
        if (this.lines) {
          // The lines do not wait for the deletions. A failure there only reaches the console.
          const { caches } = this.scope()
          const work = {}
          const deletions: Promise<unknown>[] = []
          this.closing.add(work)
          compileFunction(formLines, ['caches'])({
            keys: () => {
              const names = caches.keys()
              void names.then(() => {}).then(() => Promise.all(deletions)).then(() => { this.closing.delete(work) }, () => {})
              return names
            },
            delete: (name: string) => {
              const deletion = caches.delete(name).catch(() => false)
              deletions.push(deletion)
              return deletion
            },
          })
        }
      } else tab.shows = 'text ' + reply.status
      void done?.catch(() => {}).then(() => {
        if (reply.status === 401 && !this.valid()) this.closed = true
      })
    }, () => { tab.shows = 'browser error' })
    this.background.push(shown)
    return tab
  }
  /** The menu entry "Log out" in one tab. The other tabs reload with it, as the storage event makes them. */
  async signOut() {
    const work = {}
    this.closings++
    this.closing.add(work)
    const { signOut } = await import('../src/updates')
    const reloads = this.reloads
    const { caches, locks, fetch, generation } = this.scope()
    const give = (name: string, value: unknown) => Object.defineProperty(globalThis, name, { value, configurable: true, writable: true })
    give('caches', caches)
    give('fetch', fetch)
    give('Response', Reply)
    give('navigator', { locks, platform: 'Win32' })
    give('localStorage', { setItem: (key: string, value: string) => { this.local.set(key, value) } })
    give('location', { href: root, replace: () => { this.reloads++ } })
    return signOut().then(() => {
      if (generation !== this.generation) return 'ended'
      this.closing.delete(work)
      if (!this.valid()) this.closed = true
      if (this.reloads === reloads) this.complaints.push('no reload after the sign-out')
      this.tabs = []
      return 'signed out'
    }, () => { this.closing.delete(work); return 'refused' })
  }
  /** The browser ends at this moment, and is started again. */
  end() {
    this.generation++
    this.tasks = []
    this.timers = []
    this.locks.clear()
    this.worker = undefined
    this.updating = undefined
    this.tabs = []
    this.closing.clear()
    this.openings.clear()
  }

  // --- what must hold ------------------------------------------------------------

  programFiles() {
    return [...this.caches].flatMap(([name, store]) => (name.startsWith(prefix) ? [...store.keys()].map((url) => name + ' ' + url) : []))
  }
  /** What an opening without a connection would show now. Leaves this world as it is. */
  async offline() {
    const copy = new World(this.privateSite, 7, this.lines)
    copy.caches = new Map([...this.caches].map(([name, store]) => [name, new Map(store)]))
    Object.assign(copy, { active: this.active, now: this.now, skew: this.skew, cookie: this.cookie, online: false })
    const tab = copy.open()
    await copy.drain()
    return tab.shows
  }
  ownThings() {
    return JSON.stringify([
      this.local.get('mattcut-setting'),
      ...[...this.caches.keys()].filter((name) => !name.startsWith(prefix) && name !== 'mattcut-session').sort().map((name) => [name, this.text(name)]),
    ])
  }
  lockHeld(name: string) { return this.locks.get(name)?.held ?? [] }
}
export { urlOf }
