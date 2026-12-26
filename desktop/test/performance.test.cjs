const assert = require('node:assert/strict')
const { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } = require('node:fs')
const { tmpdir } = require('node:os')
const { join } = require('node:path')
const test = require('node:test')
const { applyPerformance, performanceMenu, readPerformance } = require('../performance.cjs')

const both = { graphicsCard: true, videoDecoding: true }
/** Runs with a folder of its own and a menu whose question gets the given answers. */
function withMenu(t, ...answers) {
  const page = { saved: true }
  const folder = mkdtempSync(join(tmpdir(), 'mattcut-performance-')), asked = [], errors = []
  t.after(() => rmSync(folder, { recursive: true, force: true }))
  let restarts = 0
  const { submenu } = performanceMenu({
    folder, getWindow: () => undefined, isSaved: async () => page.saved,
    showMessageBox: async (_, options) => {
      asked.push(options)
      return { response: answers.shift() }
    },
    showErrorBox: (title) => errors.push(title),
    restart: () => restarts++,
  })
  const menu = { getMenuItemById: (id) => submenu.find((item) => item.id === id) }
  for (const item of submenu) item.menu = menu
  // As Electron does before it calls.
  const click = (item) => {
    item.checked = !item.checked
    return item.click(item)
  }
  return { page, folder, submenu, asked, errors, click, restarts: () => restarts }
}

test('a missing or damaged file turns both on', (t) => {
  const { folder } = withMenu(t)
  assert.deepEqual(readPerformance(folder), both)
  for (const text of ['', '{', 'null', '[]', '7', '{"graphicsCard":"no"}']) {
    writeFileSync(join(folder, 'performance.json'), text)
    assert.deepEqual(readPerformance(folder), both, text)
  }
  writeFileSync(join(folder, 'performance.json'), '{"graphicsCard":false}')
  assert.deepEqual(readPerformance(folder), { graphicsCard: false, videoDecoding: true })
})

test('what is off reaches Electron before it is ready', () => {
  const applied = (choice) => {
    const calls = []
    applyPerformance({ disableHardwareAcceleration: () => calls.push('card'), commandLine: { appendSwitch: (name) => calls.push(name) } }, choice)
    return calls
  }
  assert.deepEqual(applied(both), [])
  assert.deepEqual(applied({ graphicsCard: true, videoDecoding: false }), ['disable-accelerated-video-decode'])
  assert.deepEqual(applied({ graphicsCard: false, videoDecoding: true }), ['card', 'disable-accelerated-video-decode'])
})

test('Restart now saves and restarts, Later only saves, Cancel puts the check back', async (t) => {
  const { page, folder, submenu: [card, decoding], asked, click, restarts } = withMenu(t, 2, 1, 0, 2)
  assert.deepEqual([card.checked, decoding.checked, decoding.enabled], [true, true, true])
  await click(card)
  assert.deepEqual([card.checked, decoding.enabled, restarts()], [true, true, 0])
  assert.deepEqual(readdirSync(folder), [])
  await click(card)
  assert.deepEqual([card.checked, decoding.checked, decoding.enabled, restarts()], [false, true, false, 0])
  assert.deepEqual(JSON.parse(readFileSync(join(folder, 'performance.json'), 'utf8')), { graphicsCard: false, videoDecoding: true })
  await click(card)
  assert.deepEqual([card.checked, decoding.enabled, restarts()], [true, true, 1])
  assert.deepEqual(readPerformance(folder), both)
  for (const { message, detail, buttons } of asked) assert.deepEqual([message, detail, buttons], [
    'MattCut has to restart for this.', 'A running export or recording stops. Your project is saved.', ['Restart now', 'Later', 'Cancel'],
  ])
  page.saved = false
  await click(card)
  assert.equal(asked.at(-1).detail, 'A running export or recording stops.')
})

test('a choice that cannot be saved is reported and taken back', async (t) => {
  const { folder, submenu: [card], errors, click, restarts } = withMenu(t, 0)
  rmSync(folder, { recursive: true })
  await click(card)
  assert.deepEqual([card.checked, restarts(), errors.length], [true, 0, 1])
})
