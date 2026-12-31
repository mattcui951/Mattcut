import assert from 'node:assert/strict'
import { before, test } from 'node:test'
import { World, cacheOf, day, filesOf, prefix, root } from './offline-world'

before(() => {
  Object.defineProperty(globalThis, 'document', { value: { querySelector: () => null }, configurable: true })
})

/** What came of it. By now it must have ended, and a test must not wait for ever for it. */
const ended = (work: Promise<string>) => Promise.race([work, new Promise<string>((ok) => setTimeout(ok, 100, 'still running'))])

/** A world with a finished copy, signed in where that is needed. */
async function installed(privateSite = true, setUp: (world: World) => void = () => {}) {
  const world = new World(privateSite)
  setUp(world)
  if (privateSite) world.signIn()
  world.open()
  await world.rest()
  assert.equal(world.active, 1)
  assert.equal(await world.offline(), 'editor')
  return world
}

for (const privateSite of [true, false])
  test(`the first installation gives a complete copy that opens offline, ${privateSite ? 'with' : 'without'} a password`, async () => {
    const world = await installed(privateSite)
    assert.equal(world.programFiles().length, filesOf(1).length)
    world.release = 2
    world.open()
    await world.rest()
    assert.deepEqual([...world.caches.keys()].filter((name) => name.startsWith(prefix)), [cacheOf(2)])
    assert.equal(await world.offline(), 'editor')
  })

// The names of the turns after which the installation is held.
const moments = [
  ['the first file', 1], ['a middle file', 3], ['the last file', filesOf(1).length - 1], ['the end, right before the activation', 0],
] as const
for (const [moment, count] of moments)
  for (const secondTab of [false, true])
    test(`a sign-out leaves nothing of an installation held after ${moment}${secondTab ? ', from a second tab' : ''}`, async () => {
      const world = new World(true, 5, false)
      world.signIn()
      const tab = world.open()
      if (secondTab) world.open()
      const stored = () => world.programFiles().length
      world.hold = (label) => (count ? label.startsWith('answer ') && /[/.]/.test(label) && !label.includes('offline.js') && stored() >= count : label === 'skip waiting')
      await world.drain()
      assert.equal(tab.shows, 'editor')
      assert.ok(stored() >= Math.max(1, count), 'the installation was held too early')
      const result = world.signOut()
      const held = world.hold
      world.hold = (label) => held(label) && label !== 'answer api/logout'
      await world.drain()
      assert.equal(await ended(result), 'signed out')
      world.hold = () => false
      await world.rest()
      assert.deepEqual(world.programFiles(), [])
      assert.notEqual(await world.offline(), 'editor')
    })

test('a sign-out at any moment soon after the editor is ready leaves nothing, on a form without lines', async () => {
  const left: number[] = []
  for (let round = 0; round < 20; round++) {
    const world = new World(true, 100 + round, false)
    world.signIn()
    world.open()
    for (let i = 0; i < 12 + round * 2; i++) await world.tick()
    const result = world.signOut()
    await world.rest()
    assert.equal(await ended(result), 'signed out')
    world.open()
    await world.rest()
    if (world.programFiles().length) left.push(round)
  }
  assert.deepEqual(left, [])
})

test('a sign-out removes a finished copy, and signing in brings it back', async () => {
  const world = await installed()
  world.lines = false
  const things = world.ownThings()
  void world.signOut()
  await world.rest()
  assert.deepEqual(world.programFiles(), [])
  assert.notEqual(await world.offline(), 'editor')
  world.signIn()
  world.open()
  await world.rest()
  assert.equal(await world.offline(), 'editor')
  assert.equal(world.ownThings(), things)
})

test('a refused sign-out keeps the copy open', async () => {
  const world = await installed()
  world.refuseSignOut = true
  const result = world.signOut()
  await world.rest()
  assert.equal(await ended(result), 'refused')
  assert.equal(await world.offline(), 'editor')
})

for (const [kind, change] of [['the same', 0], ['an earlier', -day]] as const)
  test(`a new session with ${kind} end time opens its own copy and not the old one`, async () => {
    const world = new World()
    const until = Math.floor(world.now / 1000) * 1000 + 7 * day
    world.signIn(until)
    world.open()
    await world.rest()
    const old = new Map(world.caches.get(cacheOf(1)))
    void world.signOut()
    await world.rest()
    // Even files that came back by some other way do not open.
    world.caches.set(cacheOf(1), old)
    assert.notEqual(await world.offline(), 'editor')
    world.signIn(until + change)
    assert.notEqual(await world.offline(), 'editor')
    world.open()
    await world.rest()
    assert.equal(await world.offline(), 'editor')
  })

for (const skew of [day, -day])
  test(`a computer clock one day ${skew > 0 ? 'ahead' : 'behind'} changes nothing`, async () => {
    const world = new World()
    world.skew = skew
    world.signIn(world.now + day / 2)
    const tab = world.open()
    await world.rest()
    assert.equal(tab.shows, 'editor')
    assert.equal(await world.offline(), 'editor')
    world.now += day / 2 - 120_000
    assert.equal(await world.offline(), 'editor')
    world.now += 120_000
    assert.notEqual(await world.offline(), 'editor')
  })

test('without a readable Date the clock of the computer counts', async () => {
  const world = await installed(true, (w) => { w.dates = false })
  world.now += 7 * day
  assert.notEqual(await world.offline(), 'editor')
})

const silent = (label: string) => label === 'ask ' || label === 'answer '
test('a server that does not answer gives way to the copy after 4 seconds, and a late 401 still closes it', async () => {
  const world = await installed()
  world.lines = false
  world.changePassword()
  world.hold = silent
  const tab = world.open()
  await world.pass(3_900)
  assert.equal(tab.shows, 'nothing yet')
  await world.pass(200)
  assert.equal(tab.shows, 'editor')
  world.hold = () => false
  await world.rest()
  assert.deepEqual(world.programFiles(), [])
  assert.notEqual(await world.offline(), 'editor')
})

test('an answer within 4 seconds reaches the page, also a refusal', async () => {
  for (const refused of [false, true]) {
    const world = await installed()
    world.lines = false
    world.release = 2
    if (refused) world.changePassword()
    world.hold = silent
    const tab = world.open()
    await world.pass(3_000)
    world.hold = () => false
    await world.drain()
    assert.equal(tab.shows, refused ? 'form' : 'editor')
    if (!refused) assert.equal(tab.release, 2)
    else assert.deepEqual(world.programFiles(), [])
  }
})

const spoil: Record<string, (world: World) => void> = {
  'no copy': (world) => { world.caches.delete(cacheOf(1)) },
  'an incomplete copy': (world) => { world.caches.get(cacheOf(1))!.delete(root + 'mark.svg') },
  'an ended copy': (world) => { world.now += 8 * day },
  'a signed-out copy': (world) => {
    const store = world.caches.get('mattcut-session') ?? new Map()
    for (const reply of store.values()) reply.content = 'another number'
    const page = world.caches.get(cacheOf(1))!.get(root)!
    page.headers.set('X-MattCut-Sign-Out', 'an old number')
  },
}
for (const [kind, act] of Object.entries(spoil))
  test(`with ${kind} the page waits for the server`, async () => {
    const world = await installed()
    act(world)
    world.hold = silent
    const tab = world.open()
    await world.pass(60_000)
    assert.equal(tab.shows, 'nothing yet')
    assert.notEqual(await world.offline(), 'editor')
  })

test('without a password the page waits for the server as before, and a missing file is stored again', async () => {
  const world = await installed(false)
  world.hold = silent
  const tab = world.open()
  await world.pass(60_000)
  assert.equal(tab.shows, 'nothing yet')
  world.hold = () => false
  await world.rest()
  world.caches.get(cacheOf(1))!.delete(root + 'mark.svg')
  void world.load('mark.svg')
  await world.rest()
  assert.ok(world.caches.get(cacheOf(1))!.has(root + 'mark.svg'))
  assert.equal(world.caches.has('mattcut-session'), false)
})

test('a sign-out waits at most 10 seconds for the editor page of an installation', async () => {
  const world = new World()
  world.signIn()
  world.open()
  while (!world.programFiles().length && !world.lockHeld('mattcut-session').length) assert.ok(await world.tick())
  world.hold = (label) => silent(label)
  await world.pass(1_000)
  const result = world.signOut()
  await world.pass(8_000)
  assert.ok(world.valid(), 'the sign-out did not wait')
  await world.pass(2_000)
  assert.equal(world.valid(), false, 'the sign-out waited too long')
  assert.equal(await ended(result), 'signed out')
  assert.deepEqual(world.programFiles(), [])
})

test('a copy deleted under an active worker comes back after one opening, not by single files', async () => {
  const world = await installed()
  world.caches.delete(cacheOf(1))
  const file = world.load('mark.svg')
  await world.rest()
  assert.equal((await file).content, 'mark.svg of 1')
  assert.equal(world.caches.has(cacheOf(1)), false)
  world.open()
  await world.rest()
  assert.equal(await world.offline(), 'editor')
})

for (const privateSite of [true, false])
  test(`a failed file stops the installation, which waits for its downloads and cleans up, ${privateSite ? 'with' : 'without'} a password`, async () => {
    const world = await installed(privateSite)
    const older = world.text(cacheOf(1))
    world.release = 2
    world.requests = []
    let done = ''
    world.hold = (label) => label === 'ask mark.svg'
    void world.update().then((result) => { done = result })
    await world.drain()
    world.loseFiles = 1
    // The other three have ended by now, so only one download fails and none is new.
    world.hold = () => false
    await world.rest()
    assert.equal(done, 'failed')
    assert.equal(world.text(cacheOf(1)), older)
    assert.equal(world.caches.has(cacheOf(2)), false)
    world.release = 3
    world.requests = []
    world.loseFiles = 1
    done = ''
    let first = true
    world.hold = (label) => label.startsWith('answer ') && !label.includes('offline.js') && label !== 'answer ' && !first
    const answered = world.serve.bind(world)
    world.serve = (path, cookie) => {
      const reply = answered(path, cookie)
      if (reply.status === 500) world.hold = (label) => label.startsWith('answer ') && label !== 'answer ' + path
      return reply
    }
    void world.update().then((result) => { done = result })
    await world.drain()
    assert.equal(done, '', 'the installation ended before its downloads')
    const asked = world.requests.length
    world.hold = () => false
    await world.rest()
    assert.equal(done, 'failed')
    assert.equal(world.requests.length, asked, 'a download began after the failure')
    assert.equal(world.caches.has(cacheOf(3)), false)
    assert.equal(world.text(cacheOf(1)), older)
  })

test('a sign-out in the middle of an installation does not keep the next one from ending', async () => {
  for (let seed = 1; seed <= 20; seed++) {
    const world = new World(true, seed, false)
    world.signIn()
    world.open()
    while (!world.programFiles().length) assert.ok(await world.tick())
    // The downloads on their way reach the server only after the sign-out.
    world.hold = (label) => label.startsWith('ask ') && filesOf(1).includes(label.slice(4))
    const result = world.signOut()
    await world.drain()
    world.hold = () => false
    await world.rest()
    assert.equal(await ended(result), 'signed out')
    assert.equal(world.updating, undefined, 'the installation hangs')
    world.signIn()
    world.open()
    await world.rest()
    assert.equal(world.programFiles().length, filesOf(1).length)
    assert.equal(await world.offline(), 'editor')
  }
})

test('several refused files at once do not keep the next installation from ending, without a password', async () => {
  const world = new World(false)
  const refused = filesOf(1).filter((file) => file !== 'index.html')
  for (const file of refused) world.answers[file] = 404
  world.open()
  await world.rest()
  assert.equal(world.updating, undefined, 'the installation hangs')
  assert.deepEqual(world.programFiles(), [])
  world.answers = {}
  world.open()
  await world.rest()
  assert.equal(world.programFiles().length, filesOf(1).length)
  assert.equal(await world.offline(), 'editor')
})

for (const privateSite of [true, false])
  test(`the same release can be installed again after index.html was loaded, ${privateSite ? 'with' : 'without'} a password`, async () => {
    const world = await installed(privateSite)
    void world.load('index.html')
    await world.rest()
    assert.equal(world.programFiles().length, filesOf(1).length + (privateSite ? 0 : 1))
    world.loseRegistration()
    const result = world.update()
    await world.rest()
    assert.equal(await ended(result), 'active')
    assert.equal(await world.offline(), 'editor')
  })

test('a browser that ended in an installation does not open signed out, and the form removes the rest', async () => {
  for (let ticks = 20; ticks < 80; ticks += 3) {
    const world = new World(true, ticks)
    world.signIn()
    world.open()
    for (let i = 0; i < ticks; i++) await world.tick()
    world.end()
    world.changePassword()
    if (!world.active) assert.notEqual(await world.offline(), 'editor')
    const tab = world.open()
    await world.rest()
    assert.equal(tab.shows, 'form')
    assert.deepEqual(world.programFiles(), [])
    assert.notEqual(await world.offline(), 'editor')
  }
})

for (const full of ['until files go', 'for good'] as const)
  for (const running of [false, true])
    test(`a sign-out on a disk that is full ${full} removes the copy${running ? ' and the installation that runs' : ''}`, async () => {
      const world = await installed()
      world.lines = false
      let update: Promise<string> | undefined
      if (running) {
        world.release = 2
        world.hold = (label) => label === 'answer assets/panel-2.js'
        update = world.update()
        await world.drain()
        assert.ok(world.caches.get(cacheOf(2))!.size)
      }
      world.full = full
      const result = world.signOut()
      await world.drain()
      assert.equal(await ended(result), 'signed out')
      // Room comes back, so that the held file could be stored again.
      world.full = ''
      world.hold = () => false
      await world.rest()
      assert.deepEqual(world.programFiles(), [])
      assert.notEqual(await world.offline(), 'editor')
      assert.equal((update && (await ended(update))) ?? 'failed', 'failed')
      assert.equal(!!world.caches.get('mattcut-session')?.size, full === 'until files go')
      world.signIn()
      world.open()
      await world.rest()
      assert.equal(await world.offline(), 'editor')
    })

test('a refused sign-out on a full disk deletes nothing', async () => {
  const world = await installed()
  const copy = world.text(cacheOf(1))
  world.full = 'for good'
  world.refuseSignOut = true
  const result = world.signOut()
  await world.rest()
  assert.equal(await ended(result), 'refused')
  assert.equal(world.text(cacheOf(1)), copy)
  assert.equal(await world.offline(), 'editor')
})

for (const running of [false, true])
  test(`a browser that denies the cache storage can sign out${running ? ' while an installation runs' : ''}`, async () => {
    const world = new World(true, 3, false)
    world.signIn()
    if (!running) world.denied = true
    world.hold = (label) => label === 'answer mark.svg'
    world.open()
    await world.drain()
    world.denied = true
    const result = world.signOut()
    await world.drain()
    assert.equal(await ended(result), 'signed out')
    world.hold = () => false
    await world.rest()
    assert.equal(world.active, 0)
    assert.notEqual(await world.offline(), 'editor')
  })

for (const full of ['', 'until files go', 'for good'] as const)
  test(`a 401 at an opening closes the copy${full && ' on a disk that is full ' + full}`, async () => {
    const world = await installed()
    world.lines = false
    world.changePassword()
    world.full = full
    const tab = world.open()
    await world.rest()
    assert.equal(tab.shows, 'form')
    assert.deepEqual(world.programFiles(), [])
    assert.notEqual(await world.offline(), 'editor')
    assert.equal(!!world.caches.get('mattcut-session')?.size, full !== 'for good')
  })

test('a copy that a sign-out could not delete stays closed, and an installation that ran removes its own', async () => {
  const world = await installed()
  world.lines = false
  world.release = 2
  world.hold = (label) => label === 'answer assets/panel-2.js'
  const update = world.update()
  await world.drain()
  world.stuck = true
  const result = world.signOut()
  await world.drain()
  assert.equal(await ended(result), 'signed out')
  world.stuck = false
  world.hold = () => false
  await world.rest()
  assert.equal(await ended(update), 'failed')
  assert.equal(world.caches.has(cacheOf(2)), false)
  assert.ok(world.caches.has(cacheOf(1)))
  assert.notEqual(await world.offline(), 'editor')
})

test('a refused sign-out does not open a copy again that a 401 has closed meanwhile', async () => {
  const world = await installed()
  world.lines = false
  world.stuck = true
  world.refuseSignOut = true
  world.hold = (label) => label === 'answer api/logout'
  const result = world.signOut()
  await world.drain()
  world.changePassword()
  world.open()
  await world.drain()
  world.hold = () => false
  await world.rest()
  assert.equal(await ended(result), 'refused')
  assert.notEqual(await world.offline(), 'editor')
})

test('a filling that begins in the middle of a sign-out waits for its end', async () => {
  const world = await installed()
  world.lines = false
  world.stuck = true
  world.hold = (label) => label === 'ask api/logout'
  const result = world.signOut()
  await world.drain()
  world.release = 2
  const update = world.update()
  await world.pass(1_000)
  world.hold = () => false
  await world.rest()
  assert.equal(await ended(result), 'signed out')
  assert.equal(await ended(update), 'failed')
  assert.notEqual(await world.offline(), 'editor')
})

test('an installation that is refused the editor page after a changed password closes the older copy', async () => {
  const world = await installed()
  world.changePassword()
  world.release = 2
  const result = world.update()
  await world.rest()
  assert.equal(await ended(result), 'failed')
  assert.deepEqual(world.programFiles(), [])
  assert.notEqual(await world.offline(), 'editor')
})

for (const [path, status] of [['', 403], ['', 500], ['', 0], ['mark.svg', 401], ['mark.svg', 500]] as const)
  test(`an installation with ${status || 'no answer'} for ${path || 'the editor page'} leaves the older copy as it is`, async () => {
    const world = await installed()
    const copy = world.text(cacheOf(1))
    world.release = 2
    if (status) world.answers[path] = status
    else world.hold = (label) => label === 'answer '
    const result = world.update()
    await world.rest()
    assert.equal(await ended(result), 'failed')
    assert.equal(world.text(cacheOf(1)), copy)
    assert.equal(world.caches.has(cacheOf(2)), false)
    assert.equal(await world.offline(), 'editor')
  })

for (const privateSite of [true, false])
  test(`a file of which the browser holds a part is loaded whole for a new release, ${privateSite ? 'with' : 'without'} a password`, async () => {
    const world = await installed(privateSite)
    world.partly.add('demo/a.mp4')
    world.release = 2
    world.requests = []
    const result = world.update()
    await world.rest()
    assert.equal(await ended(result), 'active')
    assert.equal(world.caches.get(cacheOf(2))!.get(root + 'demo/a.mp4')!.content, 'demo/a.mp4 of 2')
    assert.equal(world.requests.filter((path) => path === 'demo/a.mp4').length, 2)
    assert.equal(world.requests.filter((path) => path === 'mark.svg').length, 1)
  })

test('a file that stays a part is asked for twice, and the installation fails', async () => {
  const world = await installed()
  world.answers['demo/a.mp4'] = 206
  world.release = 2
  world.requests = []
  const result = world.update()
  await world.rest()
  assert.equal(await ended(result), 'failed')
  assert.equal(world.requests.filter((path) => path === 'demo/a.mp4').length, 2)
  assert.equal(world.caches.has(cacheOf(2)), false)
})

const orders = Number(process.env.OFFLINE_ORDERS ?? 2000)
const firstSeed = Number(process.env.OFFLINE_SEED ?? 20261225)
for (const privateSite of [true, false])
  test(`${orders} random orders keep every promise, ${privateSite ? 'with' : 'without'} a password`, async () => {
    for (let seed = firstSeed; seed < firstSeed + orders; seed++) {
      const world = new World(privateSite, seed)
      const signedIn = () => !privateSite || world.valid()
      const steps: string[] = []
      const things = world.ownThings()
      const check = async () => {
        assert.deepEqual(world.complaints, [])
        assert.equal(world.ownThings(), things)
        if (world.closed) assert.notEqual(await world.offline(), 'editor', 'signed out, and the editor opened')
      }
      const actions: Record<string, () => unknown> = {
        open: () => { world.open() },
        'open again': () => { world.open() },
        'sign in': () => { if (!signedIn()) world.signIn(world.random() < 0.5 ? undefined : Math.ceil(world.now / day) * day + 5 * day) },
        'sign out': () => { if (privateSite && world.tabs.some((tab) => tab.shows === 'editor')) void world.signOut() },
        'refuse or allow signing out': () => { world.refuseSignOut = !world.refuseSignOut },
        'new release': () => { world.release++ },
        'look for a release': () => { if (world.tabs.some((tab) => tab.shows === 'editor')) void world.update() },
        'load index.html': () => { if (world.tabs.some((tab) => tab.shows === 'editor')) void world.load('index.html').catch(() => {}) },
        'install the same release again': () => {
          world.loseRegistration()
          if (world.tabs.some((tab) => tab.shows === 'editor')) void world.update()
        },
        'lose a file': () => { world.loseFiles = 1 },
        'let deletions fail or work': () => { world.stuck = !world.stuck && !world.full },
        'fill or free the disk': () => { world.stuck = false; world.full = world.full ? '' : world.random() < 0.5 ? 'for good' : 'until files go' },
        'end the browser': () => { world.end() },
        'change the password': () => { world.changePassword() },
        // A refusal of a request from before a new sign-in may close the new copy too. The next opening fills it.
        'sign in while a refusal is on its way': async () => {
          if (!privateSite) return
          world.changePassword()
          world.hold = (label) => label === 'answer '
          world.open()
          await world.drain()
          world.signIn()
          world.open()
          world.hold = () => false
        },
        'go offline or online': () => { world.online = !world.online },
        'a day passes': () => world.pass(day),
        rest: () => world.rest(),
        'show the form at rest': async () => {
          if (signedIn()) return
          world.online = true
          world.stuck = false
          await world.rest()
          const tab = world.open()
          await world.rest()
          assert.equal(tab.shows, 'form')
          assert.deepEqual(world.programFiles(), [], 'files stayed after the form')
        },
        'signed in, all finished': async () => {
          if (!signedIn()) return
          world.online = true
          world.loseFiles = 0
          world.full = ''
          world.stuck = false
          await world.rest()
          if (!signedIn()) return
          for (let i = 0; i < 2; i++) { world.open(); await world.rest() }
          assert.equal(await world.offline(), 'editor', 'signed in, and the editor did not open offline')
        },
      }
      const names = Object.keys(actions)
      try {
        for (const name of ['sign in', 'open']) { steps.push(name); await actions[name]() }
        for (let i = 0; i < 14; i++) {
          const name = names[Math.floor(world.random() * names.length)]
          steps.push(name)
          await actions[name]()
          await check()
          for (let ticks = Math.floor(world.random() * 25); ticks > 0; ticks--) await world.tick()
          await check()
        }
        for (const name of ['rest', 'show the form at rest', 'signed in, all finished', 'sign in', 'signed in, all finished']) {
          steps.push(name)
          await actions[name]()
          await check()
        }
      } catch (e) {
        throw Error(`seed ${seed}: ${steps.join(', ')}\n${(e as Error).message}`, { cause: e })
      }
    }
  })
