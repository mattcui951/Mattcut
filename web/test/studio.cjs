const { chromium } = require('playwright')
const { resolve } = require('node:path')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const address = process.argv[2] || 'http://127.0.0.1:5173/mattcut/'
const out = resolve(__dirname, '../../.audit')
fs.mkdirSync(out, { recursive: true })
async function test() {
  const browser = await chromium.launch({ channel: 'chrome', headless: true })
  const p = await browser.newPage({ viewport: { width: 1440, height: 900 }, acceptDownloads: true })
  const errors = []
  p.on('pageerror', (e) => {
    errors.push(e.message)
    console.log(e.message.slice(0, 180))
  })
  p.on('request', (r) => {
    if (r.method() !== 'GET' && !r.url().startsWith('blob:')) errors.push(r.method() + r.url().slice(0, 80))
  })
  p.on('response', (r) => {
    if (r.status() >= 400) console.log(r.status(), r.url().slice(0, 110))
  })
  p.setDefaultTimeout(10000)
  // The preview is drawn by the graphics card, so pixels are read from a copy.
  await p.addInitScript(() => {
    window.readPreview = (canvas) => {
      const copy = new OffscreenCanvas(canvas.width, canvas.height).getContext('2d')
      copy.drawImage(canvas, 0, 0)
      return copy
    }
  })
  const shots = p.locator('.filmstrip')
  const click = (name) => p.getByRole('button', { name, exact: true }).click()
  const wait = () => p.locator('.wait').waitFor({ state: 'hidden' })
  const snap = (name) => p.screenshot({ path: resolve(out, name + '.png') })
  const pixels = () =>
    p.locator('canvas').evaluate((e) =>
      readPreview(e)
        .getImageData(e.width / 2, e.height / 2, 16, 16)
        .data.reduce((a, b, i) => (i % 4 === 3 ? a : a + b), 0),
    )
  try {
    await p.goto(address, { waitUntil: 'domcontentloaded' })
    await shots.first().waitFor({ timeout: 30000 })
    await wait()
    await p.waitForFunction(
      () =>
        readPreview(document.querySelector('canvas'))
          .getImageData(640, 360, 1, 1)
          .data.slice(0, 3)
          .some((v) => v > 30),
      undefined,
      { timeout: 15000 },
    )
    await p.evaluate(() => document.fonts.ready)
    await snap('editor')
    await click('Beat Cut')
    console.log(
      'Loaded',
      await p.locator('.analysis').innerText(),
      await shots.count(),
      await p.locator('.times').innerText(),
    )
    assert.equal(await shots.count(), 8)
    assert.equal(await p.locator('.markers button').count(), 32)
    const track = await p.locator('.soundrow').boundingBox()
    const markers = await p.locator('.markers').boundingBox()
    assert.equal(track.y, markers.y)
    assert.ok(track.height > 45)
    const start = await pixels()
    await p.locator('button.play').click()
    await p.waitForFunction(() => document.querySelector('.times').innerText.startsWith('00:02'))
    await p.locator('button.play').click()
    console.log('Preview', start, await pixels(), await p.locator('.times').innerText())
    assert.notEqual(start, await pixels())
    await shots.first().click()
    await p.keyboard.press('l')
    const locked = await shots.first().locator('> button').getAttribute('title')
    assert.match(locked, /Locked/)
    await click('1 beat')
    await click('Recut to beat')
    assert.equal(await shots.first().locator('> button').getAttribute('title'), locked)
    assert.ok((await shots.count()) > 8)
    await shots.first().click()
    await p.keyboard.press('l')
    for (const [name, n] of [
      ['1 beat', 32],
      ['8 beats', 4],
      ['2 beats', 16],
    ]) {
      await click(name)
      await click('Recut to beat')
      assert.equal(await shots.count(), n)
    }
    await p.keyboard.press('Space')
    await p.locator('[title="Pause (Space)"]').waitFor()
    await p.keyboard.press('Space')
    await p.locator('.markers button').nth(1).click()
    await p.keyboard.press('m')
    assert.equal(await p.locator('.markers button').count(), 31)
    await p.keyboard.press('Control+z')
    assert.equal(await p.locator('.markers button').count(), 32)
    await p.keyboard.press('b')
    assert.equal(await shots.count(), 17)
    await p.keyboard.press('Control+z')
    assert.equal(await shots.count(), 16)
    console.log('Lock, recuts, split, beat removal, undo passed')
    await click('Export')
    await click('Export video')
    const download = p.getByRole('link', { name: /^Download (MP4|MOV|WebM)$/i })
    await download.waitFor({ timeout: 90000 })
    const event = p.waitForEvent('download')
    await download.click()
    const file = await event
    const target = resolve(
      out,
      'studio' +
        (address.startsWith('https') ? '-live' : '') +
        '.' +
        file.suggestedFilename().split('.').pop(),
    )
    await file.saveAs(target)
    console.log('Exported', target, fs.statSync(target).size)
    await p.locator('[title="Close"]').click()
    await p.locator('.projectname').click()
    await click('New project')
    await p
      .getByLabel('Import footage and music', { exact: true })
      .setInputFiles(['1.mp4', '2.jpg', 'beat.wav'].map((name) => resolve(__dirname, '../public/demo', name)))
    await wait()
    await shots.first().waitFor()
    await p.getByText('Saved locally', { exact: true }).waitFor()
    console.log(
      'Custom project',
      await p.locator('footer').innerText(),
      await p.locator('.analysis').innerText(),
    )
    assert.equal(await shots.count(), 2, 'A media import preserves the original sequence until Beat Cut runs')
    await click('Recut to beat')
    assert.equal(await shots.count(), 8)
    // The export module was loaded by the sample render. From this point the
    // browser must be able to edit and render local footage with no network.
    await p.context().setOffline(true)
    await p.getByLabel('Canvas aspect ratio').selectOption('9:16')
    await p.getByLabel('Transition').selectOption('dissolve')
    await p.getByRole('switch', { name: 'Beat zoom' }).click()
    await click('Export')
    await click('Export video')
    await download.waitFor({ timeout: 90000 })
    const customEvent = p.waitForEvent('download')
    await download.click()
    const custom = await customEvent
    const portrait = resolve(out, 'studio-portrait.' + custom.suggestedFilename().split('.').pop())
    await custom.saveAs(portrait)
    assert.ok(fs.statSync(portrait).size > 10000)
    console.log('Offline portrait export', portrait)
    await p.context().setOffline(false)
    await p.reload()
    await shots.first().waitFor()
    await wait()
    assert.ok((await p.locator('body').innerText()).includes('1.mp4'))
    assert.ok((await p.locator('body').innerText()).includes('2.jpg'))
    assert.equal(await p.getByLabel('Canvas aspect ratio').inputValue(), '9:16')
    await click('Beat Cut')
    assert.equal(await p.getByLabel('Transition').inputValue(), 'dissolve')
    await p.setViewportSize({ width: 390, height: 844 })
    await p.waitForTimeout(350)
    await snap('mobile')
    assert.equal(await p.evaluate(() => document.documentElement.scrollWidth), 390)
    await click('Tools')
    await snap('mobile-beats')
    assert.deepEqual(errors, [])
    console.log('Passed local import, autosave, restore, mobile controls, no POSTs or runtime errors')
  } catch (e) {
    await snap('failed')
    console.log((await p.locator('body').innerText()).slice(-550))
    throw e
  } finally {
    await browser.close()
  }
}
test().catch((e) => {
  console.error(e)
  process.exitCode = 1
})
