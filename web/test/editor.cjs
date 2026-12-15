const { chromium, webkit } = require('playwright')
const { resolve } = require('node:path')
const fs = require('node:fs')
const assert = require('node:assert/strict')
const url = process.argv[2] || 'http://127.0.0.1:5173/mattcut/'
const out = resolve(__dirname, '../../.audit')
fs.mkdirSync(out, { recursive: true })
const file = (name) => resolve(out, name)
const sample = (name) => resolve(__dirname, '../public/demo', name)
const errors = []
async function page(browser) {
  const p = await browser.newPage({ viewport: { width: 1366, height: 814 }, acceptDownloads: true })
  p.setDefaultTimeout(8500)
  p.on('requestfailed',r=>{if(!r.url().startsWith('blob:')&&r.failure()?.errorText!=='net::ERR_ABORTED')console.log('Request failure',r.url().slice(0,100),r.failure())})
  p.on('response',r=>{if(r.status()>=400)console.log('HTTP error',r.status(),r.url().slice(0,100))})
  p.on('console',m=>{if(m.type()==='error')console.log(m.text().slice(0,160))})
  p.on('pageerror', (e) => errors.push(e.message))
  p.on('request', (r) => {
    if (
      !['GET', 'HEAD'].includes(r.method()) ||
      (/^https?:/.test(r.url()) && new URL(r.url()).origin !== new URL(url).origin)
    )
      errors.push(r.url().slice(0, 110))
  })
  await p.goto(url)
  await p.locator('.filmstrip').first().waitFor({ timeout: 25000 }).catch(async e=>{console.log((await p.locator('body').innerText()).slice(-360));throw e})
  assert.equal(await p.locator('.app').evaluate(el=>getComputedStyle(el).display),'grid')
  return p
}
const press = (p, name) => p.getByRole('button', { name, exact: true }).click()
async function save(p, button, target) {
  const event = p.waitForEvent('download', { timeout: 30000 })
  await button.click()
  const d = await event
  await d.saveAs(file(target))
  console.log(target, fs.statSync(file(target)).size)
}
async function test() {
  const b = await chromium.launch({
    channel: 'chrome',
  })
  let p
  try {
    p = await page(b)
    await p.locator('.projectname').click()
    await press(p, 'New project')
    await p.getByLabel('Import footage and music').setInputFiles([sample('1.mp4'), sample('3.jpg')])
    await p.locator('.filmstrip').nth(1).waitFor()
    const count = () => p.locator('.filmstrip').count()
    await p.getByRole('combobox', { name: 'Speed' }).selectOption('2')
    assert.match(await p.locator('.times').innerText(), /00:08:00/)
    await p.getByLabel('Framing', { exact: true }).selectOption('fit')
    await p.locator('summary').filter({ hasText: 'Color' }).click()
    await p.getByLabel('Filter', { exact: true }).selectOption('mono')
    await p.locator('.filmstrip').first().click()
    await p.keyboard.press('Control+d')
    assert.equal(await count(), 3)
    await p.keyboard.press('Control+z')
    assert.equal(await count(), 2)
    await p.locator('.filmstrip').first().click()
    await p.keyboard.press('Shift+m')
    assert.equal(await p.locator('.flag').count(), 1)
    await p.getByRole('button', { name: 'Trim end', exact: true }).click()
    assert.match(await p.locator('.times').innerText(), /00:06:/)
    await p.locator('.ruler').click({ position: { x: 1, y: 9 } })
    await p.locator('.addLayer').nth(1).click()
    await p.locator('.lane.overlays button').waitFor()
    const drag = await p.locator('.visual-placement-move').boundingBox()
    await p.mouse.move(drag.x + 20, drag.y + 20)
    await p.mouse.down()
    await p.mouse.move(drag.x - 70, drag.y - 32, { steps: 6 })
    await p.mouse.up()
    assert.ok(Number(await p.getByLabel('Position X (%)').inputValue()) < 25)
    await press(p, 'Text')
    await press(p, 'Title')
    await p.locator('textarea').fill('Field notes')
    await p
      .locator('.title-panel input[type=file]')
      .setInputFiles({
        name: 'test.srt',
        mimeType: 'application/x-subrip',
        buffer: Buffer.from(
          '1\n00:00:00,000 --> 00:00:01,000\nDay one\n\n2\n00:00:01,000 --> 00:00:04,000\nAt the summit\n',
        ),
      })
    await p.locator('.lane.texts button').nth(2).waitFor()
    await save(p, p.getByRole('button', { name: 'Export SRT' }), 'roundtrip.srt')
    assert.match(fs.readFileSync(file('roundtrip.srt'), 'utf8'), /At the summit/)
    await p.screenshot({ path: file('new-titles.png') })
    await p.locator('.projectname').click()
    await save(p, p.getByRole('button', { name: 'Save file' }), 'silent.mattcut')
    await p.locator('[title="Close"]').click()
    await press(p, 'Audio')
    await p.getByLabel('Add audio tracks').setInputFiles(sample('beat.wav'))
    await p.locator('.lane.audio button').first().waitFor()
    const length = p.getByLabel('Duration (s)', { exact: true }).first()
    await length.fill('5')
    await length.press('Enter')
    await p.getByLabel('Fade in (s)').first().fill('.3')
    await p.getByLabel('Fade in (s)').first().press('Enter')
    await p.screenshot({ path: file('new-audio.png') })
    await p.locator('.projectname').click()
    await save(p, p.getByRole('button', { name: 'Save file' }), 'transfer.mattcut')
    await p.close()
    p = await page(b)
    await p.locator('.projectname').click()
    await p.getByLabel('Open MattCut project').setInputFiles(file('transfer.mattcut'))
    await p.locator('.lane.audio button').first().waitFor()
    assert.equal(await p.locator('.lane.texts button').count(), 3)
    assert.equal(await p.locator('.lane.overlays button').count(), 1)
    await p.getByText('Saved locally', { exact: true }).waitFor()
    await p.reload()
    await p.locator('.lane.audio button').first().waitFor()
    await p.locator('.play').click()
    await p.waitForFunction(() => document.querySelector('.times').innerText.startsWith('00:01'))
    await p.locator('.play').click()
    await press(p, 'Export')
    await p.getByLabel('Frame rate').selectOption('24')
    await save(p, p.getByRole('button', { name: 'Save audio as WAV' }), 'mix.wav')
    await press(p, 'Export video')
    const link = p.getByRole('link', { name: /^Download (MP4|MOV|WebM)$/i })
    await link.waitFor({ timeout: 45000 })
    await save(p, link, 'editor-output.mp4')
    console.log('Chrome transfer, reload, playback, export passed')
  } catch (e) {
    if (p && !p.isClosed()) {
      console.log((await p.locator('body').innerText()).slice(-520))
      await p.screenshot({ path: file('new-failed.png') })
    }
    console.log(errors)
    throw e
  } finally {
    await b.close()
  }
  const w = await webkit.launch()
  try {
    p = await page(w)
    await p.locator('.projectname').click()
    await p.getByLabel('Open MattCut project').setInputFiles(file('silent.mattcut'))
    await p.locator('.lane.texts button').nth(2).waitFor()
    await p.getByText('Saved locally', { exact: true }).waitFor()
    await p.reload()
    await p.locator('.lane.texts button').nth(2).waitFor()
    await p.locator('button.play').click()
    await p.waitForFunction(() => document.querySelector('.times').innerText.startsWith('00:01'))
    await p.locator('button.play').click()
    await p.screenshot({ path: file('new-webkit.png') })
    assert.equal(await p.locator('.filmstrip').count(), 2)
    console.log(
      'WebKit transfer, autosave, restore and timeline passed. Video placeholders:',
      await p.locator('.unavailable').count(),
    )
  } catch (e) {
    if (p && !p.isClosed()) console.log((await p.locator('body').innerText()).slice(-400))
    throw e
  } finally {
    await w.close()
  }
  assert.deepEqual(errors, [])
}
test().catch((e) => {
  console.error(e)
  process.exitCode = 1
})
