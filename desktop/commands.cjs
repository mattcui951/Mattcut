// The channel over which the command line reaches a running MattCut, and the commands that run at the moment.
const { randomBytes, timingSafeEqual } = require('node:crypto')
const fs = require('node:fs')
const { createServer } = require('node:net')
const os = require('node:os')
const path = require('node:path')

const messageLimit = 30e6
const lineTime = 30_000
const idleTime = 10 * 60 * 1000
const channelFile = (profile) => path.join(profile, 'command-channel.json')

/** Reads the first line of a connection. One that is too long or takes too long ends the connection. */
function readLine(socket, limit, done) {
  const chunks = []
  const timer = setTimeout(() => socket.destroy(), lineTime)
  let size = 0
  const read = (chunk) => {
    const end = chunk.indexOf(10)
    size += end < 0 ? chunk.length : end
    if (size > limit) return void socket.destroy()
    chunks.push(end < 0 ? chunk : chunk.subarray(0, end))
    if (end < 0) return
    clearTimeout(timer)
    socket.off('data', read)
    // Goes on reading, because only then a closed connection is noticed.
    socket.resume()
    done(Buffer.concat(chunks).toString())
  }
  socket.on('data', read).once('close', () => clearTimeout(timer))
}

/** The message without its key, or nothing when the key or the message is wrong. */
function openMessage(line, key) {
  try {
    const { key: given, version, ...message } = JSON.parse(line)
    const bytes = Buffer.from(given)
    return bytes.length === key.length && timingSafeEqual(bytes, key) ? message : undefined
  } catch {
    return undefined
  }
}

/**
 * Opens the channel and writes its name and key into the profile.
 * `runPage` carries out a command in the hidden page and reports its progress. It throws only when that page is gone or could not load,
 * because the page answers every other error itself. `closePage` closes the page if there is one, and `tidyPage` lets it forget files after a save. `tidyWindow` does so in the window.
 * Both get the folder of the command and a signal, which stops a command whose client has left.
 * `runWindow` does the same in the window, and `showWindow` shows the window. A new one opens with the project of the id.
 * `stays` says whether MattCut goes on without a window, as an app on macOS does after its window was closed.
 */
async function openChannel({ profile, version, runPage, closePage, tidyPage, runWindow, tidyWindow, showWindow, hasWindow, stays, quit }) {
  const file = channelFile(profile), id = randomBytes(16).toString('hex'), key = Buffer.from(randomBytes(32).toString('hex'))
  const name = process.platform === 'win32' ? `\\\\.\\pipe\\mattcut-${id}` : path.join(os.tmpdir(), `mattcut-${id}.sock`)
  let running = 0, ending = false, quitting = false, idle, tidying

  function close() {
    server.close()
    clearTimeout(idle)
    fs.rmSync(file, { force: true })
  }
  /** Nothing runs any more. */
  function rest() {
    if (quitting) return quit()
    if (!server.listening) return
    if (ending && !hasWindow()) return closePage()
    ending = false
    clearTimeout(idle)
    idle = setTimeout(() => {
      closePage()
      if (!hasWindow() && !stays()) quit()
    }, idleTime)
  }
  /** After a command that saved. The answer does not wait for it, but the next command does. */
  function tidied(reply, inWindow) {
    if (!reply?.saved) return reply
    const { saved, ...rest } = reply
    tidying = Promise.all([tidyPage(), inWindow && tidyWindow()])
    return rest
  }
  async function inPage(message, progress, more) {
    await tidying
    try {
      return tidied(await runPage(message, progress, more))
    } catch (error) {
      closePage()
      throw error
    }
  }
  async function carryOut(message, progress, signal) {
    const more = { folder: message.folder, signal }, inWindow = async (request) => tidied(await runWindow(request, progress, more), true)
    let open, last = false
    for (;;) {
      const { quit: asked, ask, inWindow: project, show, ...answer } = await inPage({ ...message, window: hasWindow(), busy: running > 1, ...(open && { open }) }, progress, more)
      if (ask) {
        // A window that closes at this moment has no project.
        open = await inWindow({ ask, ...answer }).catch(() => ({}))
        continue
      }
      if (show) {
        await showWindow(show)
        return inWindow({ words: message.words, show, notes: answer.notes })
      }
      if (project !== undefined) {
        const done = hasWindow() && await inWindow({ words: message.words, input: message.input, project, last })
        if (done) return done
        // The window has another project by now, so the command looks for its own once more.
        last = true
        open = undefined
        continue
      }
      if (!asked) return answer
      // A window can have opened, or a command can have come, while the page read the words.
      if (hasWindow() || running > 1) continue
      quitting = true
      close()
      return answer
    }
  }

  const server = createServer((socket) => {
    socket.on('error', () => {})
    readLine(socket, messageLimit, async (line) => {
      const message = openMessage(line, key)
      if (!message || quitting) return void socket.destroy()
      running++
      clearTimeout(idle)
      const left = new AbortController()
      socket.once('close', () => left.abort())
      try {
        const answer = await carryOut(message, (text) => socket.write(JSON.stringify({ progress: text }) + '\n'), left.signal)
        await new Promise((sent) => {
          socket.once('close', sent)
          if (socket.destroyed) sent()
          else socket.end(JSON.stringify(answer) + '\n', sent)
        })
      } catch {
        // The page or the window is gone. Whether the command did its work is not known, so nothing is answered.
        socket.destroy()
      } finally {
        if (!--running) rest()
      }
    })
  })
  await new Promise((listening, failed) => server.once('error', failed).listen(name, listening))
  try {
    // In two steps, so that no client reads half of it.
    fs.writeFileSync(file + '.new', JSON.stringify({ name, key: key.toString(), pid: process.pid, version }), { mode: 0o600 })
    fs.renameSync(file + '.new', file)
  } catch (error) {
    server.close()
    throw error
  }
  rest()

  return {
    close,
    /** Without a window MattCut goes on only until the commands that run are done. */
    windowClosed() {
      if (running) ending = true
      else closePage()
    },
  }
}

module.exports = { openChannel, channelFile, messageLimit, lineTime, idleTime }
