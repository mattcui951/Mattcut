// Runs a launcher from the shells people use, for the tests here and in e2e.
const { execFileSync, spawn } = require('node:child_process')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

const windows = process.platform === 'win32'
/** Words that a shell or cmd could read as its own signs. */
const awkward = [
  'two words', 'say "hello"', '100%', '%PATH%', '!PATH!', 'cut&echo', 'cut & echo', 'a^&b', 'one\ntwo', '{"text":"a b","n":[1,2]}',
  '中文 字幕', '中文', 'C:\\clips\\', 'C:\\my clips\\', 'back\\"slash',
]

/** A folder name that a shell could read as code. */
const strangeName = "a b'中$(exit 9)`&;c"

const forSh = (word) => `'${word.replaceAll("'", "'\\''")}'`
const inPowerShell = (text) => `'${text.replaceAll("'", "''")}'`
/** Windows PowerShell passes quotes on as they are, to every program. It puts quotes around a word with spaces after an even number of them.
 *  So a caller doubles the quotes in a word with spaces, and marks them with a backslash in other words. */
function forPowerShell(word) {
  const marked = /\s/.test(word) ? word.replaceAll('"', '""').replace(/\\+$/, '$&$&') : word.replace(/(\\*)"/g, '$1$1\\"')
  return inPowerShell(marked)
}

const shells = {
  sh: {
    script: (launcher, words) => `${[launcher.replaceAll('\\', '/'), ...words].map(forSh).join(' ')}\n`,
    start: (file) => [windows ? path.join(execFileSync('git', ['--exec-path'], { encoding: 'utf8' }).trim(), '../../../bin/bash.exe') : 'sh', [file.replaceAll('\\', '/')]],
  },
  ...(windows && {
    ps1: {
      script: (launcher, words) => `\ufeff[Console]::OutputEncoding = [Text.Encoding]::UTF8\n& ${inPowerShell(launcher + '.cmd')} ${words.map(forPowerShell).join(' ')}\nexit $LASTEXITCODE\n`,
      start: (file) => ['powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', file]],
    },
  }),
}

/** Gives the code and both outputs of the launcher. The words go through a script file, so that only the launcher itself is tested.
 *  With `limit` it fails when an output is still open that many milliseconds after the shell has ended. */
async function runIn(shell, launcher, words, { env = process.env, input = '', cwd = os.tmpdir(), limit = 0 } = {}) {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'mattcut-shell-')), file = path.join(folder, 'say.' + shell)
  try {
    fs.writeFileSync(file, shells[shell].script(launcher, words))
    const [program, args] = shells[shell].start(file), child = spawn(program, args, { cwd, env })
    let stdout = '', stderr = ''
    child.stdout.setEncoding('utf8').on('data', (text) => { stdout += text })
    child.stderr.setEncoding('utf8').on('data', (text) => { stderr += text })
    child.stdin.on('error', () => {}).end(input)
    const code = await new Promise((done, failed) => {
      child.once('error', failed).once('close', done)
      if (limit) child.once('exit', () => setTimeout(() => {
        failed(Error('The output stayed open.'))
        child.stdout.destroy()
        child.stderr.destroy()
      }, limit).unref())
    })
    return { code, stdout, stderr }
  } finally {
    fs.rmSync(folder, { recursive: true, force: true, maxRetries: 5 })
  }
}

module.exports = { awkward, strangeName, runIn, shells: Object.keys(shells) }
