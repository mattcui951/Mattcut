const { chromium } = require('playwright')
const assert = require('node:assert/strict'),
  { resolve } = require('node:path'),
  fs = require('node:fs')
const dir = resolve(__dirname, '../../.audit')
const file = (name) => resolve(dir, name)
const url = process.argv[2] || 'http://127.0.0.1:5174/mattcut/'
async function test() {
  const b = await chromium.launch({ channel: 'chrome' })
  const p = await b.newPage({ viewport: { width: 1410, height: 880 } })
  p.setDefaultTimeout(13000)
  const errors = []
  p.on('pageerror', (e) => errors.push(e.message))
  p.on('console', (m) => {
    if (m.type() === 'error') console.log(m.text().slice(0, 200))
  })
  const internet = []
  p.context().on('request', (r) => {
    if (
      r.url().startsWith('http') &&
      (r.method() !== 'GET' || new URL(r.url()).origin !== new URL(url).origin)
    )
      internet.push([r.method(), r.url().slice(0, 90)])
  })
  p.context().on('response', (r) => {
    if (r.status() >= 400) console.log(r.status(), r.url().slice(0, 108))
  })
  const btn = (name) => p.getByRole('button', { name, exact: true })
  const click = async (name) => btn(name).click()
  const snap = async (name) => p.screenshot({ path: file(name + '.png') })
  const cues = p.locator('.title-list button')
  async function caption(source, replace = false) {
    await click('Auto captions')
    await p.getByLabel('Audio source').selectOption({ index: source })
    if (replace) await p.getByLabel('Existing captions').selectOption('replace')
    else await snap('speech-form')
    const started = Date.now()
    await click('Generate captions')
    await p.waitForFunction(
      () => !document.querySelector('dialog.speech-modal[open]') || document.querySelector('.speech-error'),
      null,
      { timeout: 180000 },
    )
    if (await p.locator('.speech-error').count()) throw Error(await p.locator('.speech-error').innerText())
    // The list follows a moment after the dialog has closed.
    await p.waitForTimeout(300)
    console.log('Caption time', Date.now() - started, await cues.allTextContents())
  }
  try {
    await p.goto(url)
    await p.locator('.filmstrip').first().waitFor({ timeout: 30000 })
    await click('Projects')
    await click('New project')
    await p.getByLabel('Import footage and music').setInputFiles(file('speech-camera.mp4'))
    await p.locator('.filmstrip').first().waitFor()
    await click('Audio')
    await p.getByLabel('Add audio tracks').setInputFiles(file('other-voice.wav'))
    await p.locator('.lane.audio').waitFor()
    await click('Text')
    await caption(0)
    assert.equal(await cues.count(), 2)
    assert.match(await cues.first().textContent(), /train/i)
    assert.match(await cues.last().textContent(), /ticket/i)
    await snap('speech-captions')
    const download = p.waitForEvent('download')
    await click('Export SRT')
    await (await download).saveAs(file('auto.srt'))
    const srt = fs.readFileSync(file('auto.srt'), 'utf8')
    console.log(srt)
    assert.match(srt, /00:00:0(2,[89]|3,[01])/)
    await click('Manage captions (2)')
    await p.getByLabel('Find', { exact: true }).fill('ticket')
    await p.getByLabel('Replace with').fill('pass')
    await click('Replace selected')
    const vtt = p.waitForEvent('download')
    await click('Export WebVTT')
    await (await vtt).saveAs(file('auto.vtt'))
    assert.match(fs.readFileSync(file('auto.vtt'), 'utf8'), /^WEBVTT[\s\S]*pass/)
    await p.locator('dialog.batch [title="Done"]').click()
    assert.match(await cues.last().textContent(), /pass/)
    await p.locator('textarea').fill('Edited train caption')
    await p.getByText('Saved locally', { exact: true }).waitFor()
    if (process.env.ASR_OFFLINE) {
      await p.context().setOffline(true)
      await p.reload()
      await p.locator('.filmstrip').first().waitFor()
      await click('Text')
      assert.match(await cues.first().textContent(), /Edited train/)
    }
    await caption(1, true)
    assert.match((await cues.allTextContents()).join(' '), /garden|flowers/i)
    assert.doesNotMatch((await cues.allTextContents()).join(' '), /train/i)
    await p.keyboard.press('Control+z')
    await p.waitForTimeout(300)
    assert.match(await cues.first().textContent(), /Edited train/)
    await click('Export')
    await click('Export video')
    const link = p.getByRole('link', { name: /Download MP4/ })
    await link.waitFor({ timeout: 45000 })
    const video = p.waitForEvent('download')
    await link.click()
    await (await video).saveAs(file('offline-captions.mp4'))
    await p.locator('[title="Close"]').click()
    await p.context().setOffline(false)
    await click('Auto captions')
    await click('Generate captions')
    await click('Cancel')
    assert.equal(await cues.count(), 2)
    assert.deepEqual(errors, [])
    assert.deepEqual(internet, [])
    console.log('Camera, independent audio, timed SRT, editing, undo, cancel, GET-only local assets passed')
  } catch (e) {
    console.log((await p.locator('body').innerText()).slice(-410), errors, internet)
    await snap('speech-failure')
    throw e
  } finally {
    await b.close()
  }
}
test().catch((e) => {
  console.error(e)
  process.exitCode = 1
})
