import { strict as assert } from 'node:assert'
import { test } from 'node:test'
import { fullBrowsers, refuseWindow, trackedFiles } from '../../e2e/full-browser.cjs'

test('no tracked file starts a full browser', () => {
  const files = trackedFiles()
  assert.ok(files.some((file: { name: string }) => file.name === 'e2e/playwright.config.ts'))
  assert.deepEqual(fullBrowsers(files), [])
})

for (const line of [
  "channel: 'chromium',", 'channel : "chrome"', 'channel: `msedge`', "channel: 'chrome-beta'", '"channel": "msedge-dev"',
  'headless: false', '"headless" :false', "'--headless=new'", 'spawn(chromium.executablePath(), [])', 'chromium.executablePath ()',
  'executablePath: browser,', "executablePath: '/usr/bin/browser', args: ['electron']", '"executablePath": "browser"',
  'C:/browsers/chrome.exe', 'MSEDGE.EXE', '/Applications/Google Chrome.app', '// Comments count: headless: false',
])
  test(`finds ${line}`, () => {
    assert.deepEqual(fullBrowsers([{ name: 'a.ts', text: `first\n  ${line}\nlast` }]), ['a.ts:2: ' + line])
  })

test('finds a value on the next line, and names a line once', () => {
  assert.deepEqual(fullBrowsers([{ name: 'a.ts', text: "channel:\n  'chrome'\nheadless: false, channel: 'chrome'" }]),
    ['a.ts:1: channel:', "a.ts:3: headless: false, channel: 'chrome'"])
})

test('allows the headless shell, WebKit and Electron', () => {
  const text = [
    'await chromium.launch()', "await chromium.launch({ args: ['--mute-audio'] })", 'await webkit.launch()', 'headless: true',
    'executablePath: electronPath,', "executablePath: executable || require('electron'),",
    "executablePath: createRequire(join(root, 'desktop/package.json'))('electron'),",
    'chrome-headless-shell.exe', 'channel: VisualChannel', "const channel = 'left'",
  ].join('\n')
  assert.deepEqual(fullBrowsers([{ name: 'a.ts', text }]), [])
})

test('refuses the switches of Playwright that open a window', () => {
  const run = ['node', 'playwright', 'test']
  for (const flag of ['--headed', '--ui', '--ui-host', '--ui-host=127.0.0.1', '--ui-port', '--ui-port=0', '--debug', '--debug=inspector'])
    assert.throws(() => refuseWindow([...run, flag], {}), { message: new RegExp(`^${flag} is refused`) })
  for (const value of ['1', 'console']) assert.throws(() => refuseWindow(run, { PWDEBUG: value }), /^Error: PWDEBUG=/)
})

test('lets an ordinary run pass', () => {
  for (const env of [{}, { PWDEBUG: '' }, { PWDEBUG: '0' }])
    refuseWindow(['node', 'playwright', 'test', 'browser/ui.spec.ts', '--project', 'browser', '--update-snapshots'], env)
})
