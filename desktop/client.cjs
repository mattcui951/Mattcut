// The command line: sends the words to the running MattCut, or starts one without a window, and prints the answer.
const { spawn } = require('node:child_process')
const fs = require('node:fs')
const { connect } = require('node:net')
const path = require('node:path')
const { createInterface } = require('node:readline')
const { setTimeout: delay } = require('node:timers/promises')
const { channelFile } = require('./commands.cjs')

const inputLimit = 20e6
const waits = { limit: 30_000, again: 2000, look: 100 }

/** Everything behind -- belongs to the command, so --cli there is only a word. */
function isClient(argv) {
  const end = argv.indexOf('--')
  return argv.slice(1, end < 0 ? undefined : end).includes('--cli')
}

/** The words of a Windows command line, as programs read them. */
function splitLine(line) {
  const words = [], part = /(\\*)"|[^]/y
  let word, quoted = false, found
  while ((found = part.exec(line))) {
    const [text, slashes] = found
    if (slashes === undefined) {
      if (quoted || !/[ \t]/.test(text)) word = (word ?? '') + text
      else if (word !== undefined) {
        words.push(word)
        word = undefined
      }
      continue
    }
    word = (word ?? '') + '\\'.repeat(slashes.length >> 1)
    if (slashes.length % 2) word += '"'
    else if (quoted && line[part.lastIndex] === '"') {
      word += '"'
      part.lastIndex++
    } else quoted = !quoted
  }
  return word === undefined ? words : [...words, word]
}

/** One word for a Windows command line. */
const quoteWord = (word) => `"${word.replace(/(\\*)"/g, '$1$1\\"').replace(/\\+$/, '$&$&')}"`

/** The words of the command. mattcut.cmd hands over the line it was started with, up to the quote that closes it. */
function wordsOf(argv, line) {
  if (line) return splitLine(line.slice(0, line.lastIndexOf('"')))
  return argv.includes('--') ? argv.slice(argv.indexOf('--') + 1) : []
}

/** The project folder has a profile of its own. A packaged app uses the one it always uses. */
function profileFor({ packaged, chosen, appData, usual }) {
  return packaged ? usual : chosen ? path.resolve(chosen) : path.join(appData, 'MattCut Dev')
}

/** Standard input in base64, or nothing when it is too large. Without any standard input it is empty. */
async function readInput(stream, limit = inputLimit) {
  const chunks = []
  let size = 0
  try {
    for await (const chunk of stream) {
      size += chunk.length
      if (size > limit) return undefined
      chunks.push(chunk)
    }
  } catch (error) {
    if (size) throw error
  }
  return Buffer.concat(chunks).toString('base64')
}

function wantsJSON(words) {
  const end = words.indexOf('--')
  return words.slice(0, end < 0 ? undefined : end).includes('--json')
}
const failed = (words, code, message, hint) => ({
  code,
  output: wantsJSON(words) ? JSON.stringify({ ok: false, code, message, ...(hint && { hint }) }) : '',
  error: `Error: ${message}${hint ? '\n' + hint : ''}`,
})

const notStarted = (words) => failed(words, 6, 'MattCut could not start.', 'Open MattCut yourself and try the command again.')

/** A connection to the MattCut that wrote the channel file, if it still runs. */
async function reach(profile) {
  let channel
  try {
    channel = JSON.parse(fs.readFileSync(channelFile(profile), 'utf8'))
    // After a crash the file stays. Another program could then wait under the old name.
    process.kill(channel.pid, 0)
  } catch {
    return undefined
  }
  const socket = connect(channel.name)
  return new Promise((done) => {
    socket.once('connect', () => done({ ...channel, socket })).on('error', () => done(undefined))
  })
}

/** Sends the command once and waits for its end. */
async function ask({ socket, key, version }, message, progress) {
  socket.write(JSON.stringify({ key, version, ...message }) + '\n')
  try {
    // Closing the connection ends the loop too.
    for await (const line of createInterface({ input: socket })) {
      const reply = JSON.parse(line)
      if (reply.progress === undefined) return reply
      progress(reply.progress)
    }
  } catch {
    // Half an answer is none.
  } finally {
    socket.destroy()
  }
  return undefined
}

/** Carries out a command and gives the code, the output and the text of an error. `start` starts MattCut without a window, and calls the function it gets when that failed. */
async function carryOut({ words, folder, input, profile, version, start, progress, wait = waits }) {
  // With any other words the page says what is wrong with them.
  const onlyQuit = words[0] === 'quit' && (words.length === 1 || (words.length === 2 && words[1] === '--json')), began = Date.now()
  let started = -Infinity, broken = false, channel
  for (;;) {
    // One that somebody else has just opened still answers, so the connection is tried once more after a failed start.
    const giveUp = broken
    if ((channel = await reach(profile))) break
    if (onlyQuit) return { code: 0, output: wantsJSON(words) ? JSON.stringify({ ok: true, command: 'quit', closed: false }) : 'MattCut was not running.', error: '' }
    const now = Date.now()
    if (giveUp || now - began >= wait.limit) return notStarted(words)
    // One that is still closing sends the new one away, so another one follows.
    if (now - started >= wait.again) {
      started = now
      start(() => { broken = true })
    }
    await delay(wait.look)
  }
  if (channel.version !== version) {
    channel.socket.destroy()
    return failed(words, 6, `MattCut ${channel.version} is running, but this command belongs to ${version}.`, 'Close MattCut and try again.')
  }
  return await ask(channel, { words, folder, input }, progress) ??
    failed(words, 4, 'MattCut closed before it answered.', 'Read state to see whether the change was made.')
}

/** What `spawn` gets to start a program that goes on after the client. */
function startOf(program, words, env, windows = process.platform === 'win32') {
  // Without holding on to the working folder.
  const options = { stdio: 'ignore', env, cwd: path.dirname(program) }
  return windows
    // Electron leaves the pipes of the caller open for a child, so a program that reads the output would wait until MattCut ends.
    ? [path.join(process.env.SystemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe'),
      ['-NoProfile', '-NonInteractive', '-Command', '[void][Diagnostics.Process]::Start($env:MATTCUT_START, $env:MATTCUT_START_WORDS)'],
      { ...options, windowsHide: true, env: { ...env, MATTCUT_START: program, MATTCUT_START_WORDS: words.map(quoteWord).join(' ') } }]
    // Without the console of the terminal, which would end it too.
    : [program, words, { ...options, detached: true }]
}
/** Starts a program, and calls `broken` when that failed. */
function launch(program, words, env, broken) {
  spawn(...startOf(program, words, env)).on('error', broken)
    // On Windows this is the end of PowerShell, elsewhere that of the program itself.
    .on('exit', (code) => { if (process.platform === 'win32' && code !== 0) broken() }).unref()
}
function startHidden(profile, app, broken) {
  launch(process.execPath, [...(app.isPackaged ? [] : [app.getAppPath()]), '--user-data-dir=' + profile, '--hidden'], { ...process.env, ELECTRON_NO_ATTACH_CONSOLE: '1' }, broken)
}

/** Writes texts to a stream. `written` waits until all of them are out. */
function printer(stream) {
  const writes = []
  // A reader such as head can close before everything is written.
  stream.on('error', () => {})
  return {
    print(text) {
      if (text) writes.push(new Promise((done) => stream.write(text + '\n', done)))
    },
    written: () => Promise.all(writes),
  }
}

async function runClient(app) {
  const words = wordsOf(process.argv, process.env.MATTCUT_LINE)
  delete process.env.MATTCUT_LINE
  const profile = profileFor({
    packaged: app.isPackaged, chosen: process.env.MATTCUT_PROFILE, appData: app.getPath('appData'), usual: app.getPath('userData'),
  })
  // Two programs must not write into one profile, so what Chromium stores for the client gets a folder of its own.
  app.setPath('userData', path.join(profile, 'client'))
  app.dock?.hide()
  const out = printer(process.stdout), errors = printer(process.stderr)
  let answer
  try {
    // On Windows Electron gives a process.stdin that has already ended.
    const input = words.includes('-') ? await readInput(process.platform === 'win32' ? fs.createReadStream('', { fd: 0 }) : process.stdin) : ''
    answer = input === undefined ? failed(words, 2, 'The text on standard input is larger than 20 MB.') : await carryOut({
      words, folder: process.cwd(), input, profile, version: app.getVersion(),
      start: (broken) => startHidden(profile, app, broken), progress: errors.print,
    })
  } catch {
    answer = notStarted(words)
  }
  out.print(answer.output)
  errors.print(answer.error)
  await Promise.all([out.written(), errors.written()])
  app.exit(answer.code)
}

module.exports = { isClient, splitLine, quoteWord, wordsOf, profileFor, readInput, printer, startOf, launch, carryOut, runClient }
