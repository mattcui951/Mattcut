const { chromium } = require('playwright')
const assert = require('node:assert/strict')
const { resolve } = require('node:path')
const fs = require('node:fs')
const file = (name) => resolve(__dirname, '../../.audit', name)
const url = process.argv[2] || 'http://127.0.0.1:5174/mattcut/'
async function test() {
  const b = await chromium.launch({ channel: 'chrome' })
  const p = await b.newPage({ viewport: { width: 1390, height: 880 }, acceptDownloads: true })
  p.setDefaultTimeout(16000)
  const errors = [],
    unexpected = []
  p.on('pageerror', (e) => errors.push(e.message))
  p.on('console', (m) => {
    if (m.type() === 'error') console.log(m.text().slice(0, 205))
  })
  p.context().on('request', (r) => {
    if (/^https?:/.test(r.url()) && (r.method() !== 'GET' || new URL(r.url()).origin !== new URL(url).origin))
      unexpected.push([r.method(), r.url().slice(0, 110)])
  })
  p.context().on('response', (r) => {
    if (r.status() >= 400) console.log(r.status(), r.url().slice(0, 100))
  })
  const click = (name) => p.getByRole('button', { name, exact: true }).click()
  const snap = (name) => p.screenshot({ path: file(name + '.png') })
  const dialog = p.locator('dialog.speech-modal[open]')
  const cues = p.locator('.title-list button')
  const wait = async () => {
    await p.waitForFunction(
      () => !document.querySelector('dialog.speech-modal[open]') || document.querySelector('.speech-error'),
      null,
      { timeout: 180000 },
    )
    if (await dialog.count()) throw Error(await dialog.locator('.speech-error').innerText())
    // The list follows a moment after the dialog has closed.
    await p.waitForTimeout(300)
  }
  async function save(button, name) {
    const output = p.waitForEvent('download')
    await click(button)
    await (await output).saveAs(file(name))
  }
  try {
    await p.goto(url)
    await p.locator('.filmstrip').first().waitFor({ timeout: 30000 })
    await click('Projects')
    await click('New project')
    await p.getByLabel('Import footage and music').setInputFiles(resolve(__dirname, '../public/demo/1.jpg'))
    await p.locator('.filmstrip').first().waitFor()
    await click('Audio')
    await p.getByLabel('Add audio tracks').setInputFiles(file('dialogue.wav'))
    await p.locator('.lane.audio').waitFor()
    await click('Text')
    await click('Auto captions')
    await p.getByLabel('Speaker identification').selectOption('0')
    await p.getByLabel('Translate to').selectOption('zh')
    await snap('dialogue-generate')
    await click('Generate captions')
    await wait()
    const lines = await cues.allTextContents()
    console.log('Alternating voices', lines)
    await snap('dialogue-result')
    assert.equal(lines.length, 4)
    assert.deepEqual(
      lines.map((t) => t.match(/Speaker \d+/)?.[0]),
      ['Speaker 1', 'Speaker 2', 'Speaker 1', 'Speaker 2'],
    )
    assert.ok(lines.every((t) => /\p{Script=Han}/u.test(t)))
    await p.getByLabel('Speaker name', { exact: true }).fill('Mia')
    await click('Rename all')
    assert.match(await cues.nth(2).textContent(), /Mia/)
    await p.getByLabel('Translated text', { exact: true }).fill('Updated translation')
    await save('Export SRT', 'bilingual.srt')
    const bilingual = fs.readFileSync(file('bilingual.srt'), 'utf8')
    assert.match(bilingual, /Mia: The train[^\n]*\nUpdated translation/)
    await p.getByRole('combobox', { name: 'Preview and export', exact: true }).selectOption('translated')
    await save('Export SRT', 'translated.srt')
    const translated = fs.readFileSync(file('translated.srt'), 'utf8')
    assert.doesNotMatch(translated, /train leaves/i)
    assert.deepEqual(translated.match(/.*-->.*/g), bilingual.match(/.*-->.*/g))
    await click('Projects')
    await save('Save file', 'translated.mattcut')
    await p.locator('[title="Close"]').click()
    await click('Projects')
    await click('New project')
    await click('Projects')
    await p.getByLabel('Open MattCut project').setInputFiles(file('translated.mattcut'))
    await p.locator('.lane.texts button').nth(3).waitFor()
    await p.getByText('Saved locally', { exact: true }).waitFor()
    if (process.env.ASR_OFFLINE) {
      await p.context().setOffline(true)
      await p.reload()
      await p.locator('.lane.texts button').nth(3).waitFor()
    }
    await click('Text')
    assert.match(await cues.first().textContent(), /Mia: Updated translation/)
    await click('Speakers')
    await p.getByLabel('Speaker identification').selectOption('2')
    await click('Identify speakers')
    await wait()
    assert.match(await cues.first().textContent(), /Speaker 1: Updated translation/)
    await click('Translate')
    await click('Translate captions')
    await wait()
    assert.match(await cues.first().textContent(), /\p{Script=Han}/u)
    await p.keyboard.press('Control+z')
    await p.waitForTimeout(300)
    assert.match(await cues.first().textContent(), /Updated translation/)
    await p.context().setOffline(false)
    await click('Translate')
    await click('Translate captions')
    await click('Cancel')
    assert.match(await cues.first().textContent(), /Updated translation/)
    await click('Projects')
    await click('New project')
    await click('Text')
    await p
      .locator('.title-panel input[type=file]')
      .setInputFiles({
        name: 'test.srt',
        mimeType: 'text/plain',
        buffer: Buffer.from(
          '1\n00:00:00,000 --> 00:00:02,000\n\u4f60\u597d\u3002\n\n2\n00:00:02,000 --> 00:00:04,000\n\u8c22\u8c22\u4f60\u3002\n',
        ),
      })
    await cues.nth(1).waitFor()
    await click('Translate')
    await p.getByLabel('Translate from').selectOption('zh')
    await p.getByLabel('Translate to').selectOption('en')
    await p.getByLabel('Caption display').selectOption('translated')
    await click('Translate captions')
    await wait()
    console.log('Translated imports', await cues.allTextContents())
    assert.match(await cues.first().textContent(), /hello|hi|hey/i)
    assert.match(await cues.nth(1).textContent(), /thank/i)
    await p.setViewportSize({ width: 390, height: 844 })
    await click('Tools')
    await click('Translate')
    await snap('dialogue-mobile')
    assert.ok(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
    assert.deepEqual(errors, [])
    assert.deepEqual(unexpected, [])
    console.log(
      'Speaker grouping, editing, both translation directions, portable project, subtitle timings, undo, cancel and same-origin GETs passed.',
    )
  } catch (e) {
    console.log((await p.locator('body').innerText()).slice(-750), errors, unexpected)
    await snap('dialogue-failed')
    throw e
  } finally {
    await b.close()
  }
}
test().catch((e) => {
  console.error(e)
  process.exitCode = 1
})
