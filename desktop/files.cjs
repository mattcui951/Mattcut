// The files of commands. A page never sees more than the files themselves: it gets them in a file input, and writes them as a download.
const { randomInt, randomUUID } = require('node:crypto')
const fs = require('node:fs/promises')
const path = require('node:path')
const { setTimeout: delay } = require('node:timers/promises')

const partFile = /^[^]+\.[a-z]{8}\.mattcut-part$/
const partAge = 24 * 60 * 60 * 1000
const letters = () => Array.from({ length: 8 }, () => String.fromCharCode(97 + randomInt(26))).join('')

/** What is at a path: file, folder, missing or unreadable. */
async function kindOf(file) {
  try {
    return (await fs.stat(file)).isDirectory() ? 'folder' : 'file'
  } catch ({ code }) {
    return code === 'ENOENT' || code === 'ENOTDIR' ? 'missing' : 'unreadable'
  }
}
/** As above. A file counts only when it opens. */
async function readable(file) {
  const kind = await kindOf(file)
  if (kind !== 'file') return kind
  try {
    await (await fs.open(file)).close()
    return kind
  } catch {
    return 'unreadable'
  }
}

/** Removes what a MattCut that was killed left in a folder, and nothing that another command can still be writing. */
async function removeOldParts(folder) {
  for (const name of await fs.readdir(folder).catch(() => [])) {
    if (!partFile.test(name)) continue
    const file = path.join(folder, name)
    try {
      const { mtimeMs } = await fs.lstat(file)
      if (Date.now() - mtimeMs > partAge) await fs.unlink(file)
    } catch {
      // Another command was faster, or it is not a file.
    }
  }
}
/** Says why nothing can be written to a path, or gives nothing. */
async function checkTarget(file, overwrite) {
  const folder = path.dirname(file)
  if (await kindOf(folder) !== 'folder') return 'no folder'
  await removeOldParts(folder)
  const kind = await kindOf(file)
  return kind === 'folder' ? 'folder' : kind !== 'missing' && !overwrite ? 'exists' : undefined
}

/** On Windows another program, such as a virus scanner, can hold a new file for a moment. */
async function patiently(work) {
  for (let attempt = 1; ; attempt++) {
    try {
      return await work()
    } catch (error) {
      if (attempt === 40 || !['EPERM', 'EACCES', 'EBUSY'].includes(error.code)) throw error
      await delay(50)
    }
  }
}
const removePart = (part) => patiently(() => fs.rm(part, { force: true })).catch(() => {})
/** Gives a finished part file its name. Says `exists` when there is a file that must not be replaced. */
async function place(part, file, overwrite, link = fs.link) {
  if (!overwrite) {
    try {
      // Unlike renaming, this never replaces a file, also when that one has just been made.
      await link(part, file)
      await removePart(part)
      return undefined
    } catch (error) {
      // Some disks know no links.
      if (error.code === 'EEXIST' || await kindOf(file) !== 'missing') return 'exists'
    }
  }
  await patiently(() => fs.rename(part, file))
  return undefined
}
async function freeSpace(folder) {
  try {
    const { bavail, bsize } = await fs.statfs(folder)
    return bavail * bsize
  } catch {
    return undefined
  }
}

const turns = new WeakMap()
/** Does something with the developer tools of a page. Gives false when they do not let it. */
function withTools(contents, act) {
  const work = async () => {
    const tools = contents.debugger
    if (contents.isDevToolsOpened() || tools.isAttached()) return false
    try {
      tools.attach('1.3')
    } catch {
      return false
    }
    try {
      await act(tools)
      return true
    } catch (error) {
      // Opening the developer tools ends the session.
      if (!contents.isDestroyed() && !tools.isAttached()) return false
      throw error
    } finally {
      if (!contents.isDestroyed() && tools.isAttached()) tools.detach()
    }
  }
  // One after another, because a page has only one session.
  const job = (turns.get(contents) ?? Promise.resolve()).then(work)
  turns.set(contents, job.catch(() => {}))
  return job
}
/** Puts files into a file input of a page. */
const handOver = (contents, input, files) => withTools(contents, async (tools) => {
  const { root } = await tools.sendCommand('DOM.getDocument', { depth: 0 })
  const { nodeId } = await tools.sendCommand('DOM.querySelector', { nodeId: root.nodeId, selector: '#' + input })
  await tools.sendCommand('DOM.setFileInputFiles', { nodeId, files })
})
/** Lets a page forget the files it read. Chromium keeps an old copy of a project on the disk as long as the page still has one of its files. */
const letGo = (contents) => withTools(contents, (tools) => tools.sendCommand('HeapProfiler.collectGarbage')).catch(() => {})

/** The downloads that commands have announced, by their address. */
class Downloads {
  #waiting = new Map()
  expect(url, begin) {
    this.#waiting.set(url, begin)
  }
  forget(url) {
    this.#waiting.delete(url)
  }
  /** For will-download. Any other download would ask a person where to save it. */
  begin(event, item) {
    const begin = this.#waiting.get(item.getURL())
    this.forget(item.getURL())
    if (begin) begin(item)
    else event.preventDefault()
  }
}

/**
 * Lets a page carry out a command, and does for it what a page cannot do. `call` sends the page a message and gives what it returns:
 * a question, which gets its answer with the next message, or the end of the command.
 * When `signal` stops the command, the page hears of it, and no file gets its name any more.
 */
async function converse({ call, contents, downloads, message, folder = '', signal, progress = () => {} }) {
  const job = randomUUID(), at = (file) => path.resolve(folder, file)
  let saving
  /** Ends the download. The part file is free once it says so itself. */
  const cancel = () => (saving?.item ? saving.item.cancel() : saving?.ended())
  const stop = () => {
    cancel()
    call({ job, stop: true }).catch(() => {})
  }
  const discard = async () => {
    if (!saving) return
    const { url, part, end } = saving
    downloads.forget(url)
    cancel()
    await end
    await removePart(part)
    saving = undefined
  }
  const answers = {
    async progress({ text }) {
      progress(text)
      return {}
    },
    async read({ paths, input }) {
      const files = paths.map(at), found = await Promise.all(files.map(readable)), good = files.filter((_, i) => found[i] === 'file')
      return !good.length || await handOver(contents, input, good) ? { found } : { tools: true }
    },
    async target({ out, overwrite }) {
      const file = at(out), problem = await checkTarget(file, overwrite)
      return { path: file, problem, folder: path.dirname(out) }
    },
    /** Comes before the page starts the download. */
    async expect({ url, size, out, overwrite }) {
      const file = at(out), part = `${file}.${letters()}.mattcut-part`
      let ended
      const end = new Promise((done) => { ended = done })
      saving = { url, size, file, part, overwrite, end, ended }
      const mine = saving
      downloads.expect(url, (item) => {
        mine.item = item
        item.setSavePath(part)
        item.once('done', (_, state) => ended(state))
        if (signal?.aborted) item.cancel()
      })
      if (signal?.aborted) ended()
      return {}
    },
    async saved() {
      const { file, part, size, overwrite, end } = saving
      let problem = 'unwritten'
      try {
        if (await end === 'completed' && !signal?.aborted && (await fs.stat(part)).size === size) problem = await place(part, file, overwrite)
      } catch {
        // The disk is full, the file is in use, or the folder is gone.
      }
      if (problem) await discard()
      saving = undefined
      return { problem, free: problem === 'unwritten' ? await freeSpace(path.dirname(file)) : undefined }
    },
  }
  let ended = false
  try {
    const first = call({ ...message, job })
    if (signal?.aborted) stop()
    else signal?.addEventListener('abort', stop, { once: true })
    let step = await first
    while (step?.asks) step = await call({ job, answer: await answers[step.asks](step) })
    ended = true
    return step
  } finally {
    signal?.removeEventListener('abort', stop)
    if (!ended) call({ job, stop: true }).catch(() => {})
    await discard()
  }
}

module.exports = { Downloads, checkTarget, converse, handOver, letGo, partAge, place, readable }
