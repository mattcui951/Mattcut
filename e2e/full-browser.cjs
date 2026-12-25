// Full Chromium, Chrome and Edge try a blank Windows password in every new profile, and ten tries lock the account.
// So tests and scripts start only Playwright's headless shell, WebKit or Electron.
const { execFileSync } = require('node:child_process')
const { existsSync, readFileSync } = require('node:fs')
const { join } = require('node:path')

const root = join(__dirname, '..')
const own = ['e2e/full-browser.cjs', 'web/test/full-browser.test.ts']

const forbidden = [
  /\bchannel['"`]?\s*:\s*['"`]\s*(chromium|chrome|msedge)/gi,
  /\bheadless['"`]?\s*:\s*false\b/g,
  /--headless\s*=\s*new\b/g,
  /\bexecutablePath\s*(\?\.\s*)?\(/g,
  /\b(chrome|msedge)\.exe\b/gi,
  /\bGoogle\s+Chrome\b/gi,
]

/** The value that starts here, up to the comma, bracket or line that ends it. */
function value(text, start) {
  let depth = 0, end = start
  for (; end < text.length; end++) {
    if ('([{'.includes(text[end])) depth++
    else if (')]}'.includes(text[end]) && !depth--) break
    else if (!depth && ',;\n'.includes(text[end])) break
  }
  return text.slice(start, end)
}

/** Name and text of every tracked file that could start a browser. */
function trackedFiles() {
  return execFileSync('git', ['ls-files', '-z', 'web', 'desktop', 'e2e'], { cwd: root, encoding: 'utf8' }).split('\0')
    .filter((name) => /\.(ts|tsx|js|mjs|cjs|json)$/.test(name) && !own.includes(name) && existsSync(join(root, name)))
    .map((name) => ({ name, text: readFileSync(join(root, name), 'utf8') }))
}

/** Every line that would start a full browser, as "name:line: the line". */
function fullBrowsers(files) {
  return files.flatMap(({ name, text }) => {
    const found = forbidden.flatMap((form) => [...text.matchAll(form)])
    for (const path of text.matchAll(/\bexecutablePath['"`]?\s*:\s*/g))
      if (!/electron/i.test(value(text, path.index + path[0].length))) found.push(path)
    const lines = new Set(found.map((match) => text.slice(0, match.index).split('\n').length))
    return [...lines].sort((a, b) => a - b).map((line) => `${name}:${line}: ${text.split('\n')[line - 1].trim()}`)
  })
}

/** Stops the switches of Playwright that open a window, because they start full Chromium. */
function refuseWindow(argv, env) {
  const flag = argv.find((one) => /^--(headed|ui|ui-host|ui-port|debug)(=|$)/.test(one))
  const reason = flag ?? (env.PWDEBUG && env.PWDEBUG !== '0' ? 'PWDEBUG=' + env.PWDEBUG : undefined)
  if (reason) throw new Error(`${reason} is refused: it starts full Chromium, which tries a blank Windows password and can lock the account.`)
}

module.exports = { trackedFiles, fullBrowsers, refuseWindow }
