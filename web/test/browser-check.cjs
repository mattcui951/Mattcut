const { chromium } = require('playwright')
const assert = require('node:assert/strict')
const { resolve, join } = require('node:path')
const { tmpdir } = require('node:os')
const fs = require('node:fs')
const base = process.argv[2] || 'http://127.0.0.1:5174/mattcut/'

async function run() {
  const browser = await chromium.launch({ channel: 'chrome' })
  const folder = fs.mkdtempSync(join(tmpdir(), 'mattcut-check-'))
  try {
    const page = await browser.newPage({ viewport: { width: 1380, height: 840 } })
    page.setDefaultTimeout(12000)
    const errors = []
    page.on('pageerror', (e) => errors.push(e.message))
    page.on('request', (r) => {
      if (
        !['GET', 'HEAD'].includes(r.method()) ||
        (/^https?:/.test(r.url()) && new URL(r.url()).origin !== new URL(base).origin)
      )
        errors.push(r.url().slice(0, 80))
    })
    const press = (key) => page.keyboard.press(key)
    const times = () => page.locator('.times').innerText()
    const check = async () => {
      await page.goto(base + '?check=1')
      const dbs = () => page.evaluate(async () => (await indexedDB.databases()).map((db) => db.name).sort())
      const before = await dbs()
      await page.getByText('Run check', { exact: true }).click()
      await page.getByText('Run again', { exact: true }).waitFor({ timeout: 60000 })
      assert.equal(await page.locator('li.passed').count(), 6, await page.locator('body').innerText())
      assert.deepEqual(await dbs(), before)
      assert.equal(await page.locator('video').evaluate((v) => v.videoWidth), 1280)
      await page.setViewportSize({ width: 375, height: 720 })
      assert.equal(
        await page.locator('.browser-check').evaluate((el) => el.scrollWidth <= el.clientWidth),
        true,
      )
      await page.setViewportSize({ width: 1380, height: 840 })
      console.log(
        'Browser check verified sample edit, private storage round trip, 720p playback, sound, narrow layout',
      )
    }
    await check()
    await page.getByText('Open editor', { exact: true }).click()
    const shots = page.locator('.filmstrip')
    await shots.first().waitFor({ timeout: 30000 })
    await page.getByRole('button', { name: 'Projects', exact: true }).click()
    for (const [label, value] of [
      ['Still duration (s)', '3'],
      ['Frame jump', '9'],
    ]) {
      const input = page.getByLabel(label, { exact: true })
      await input.fill(value)
      await input.press('Enter')
    }
    await page.locator('[title="Close"]').click()
    fs.mkdirSync(join(folder, 'photos'))
    for (const n of [10, 2])
      fs.copyFileSync(
        resolve(__dirname, '../public/demo/' + (n === 10 ? 1 : 2) + '.jpg'),
        join(folder, 'photos', n + '.jpg'),
      )
    fs.writeFileSync(join(folder, 'ignored.txt'), 'not a caption')
    await page.getByLabel('Choose media folder').setInputFiles(folder)
    await page.getByText('2.jpg', { exact: true }).first().waitFor()
    assert.equal(await shots.count(), 2)
    assert.match(await times(), /00:06:00/)
    await press('Home')
    await press('Alt+ArrowRight')
    assert.match(await times(), /^00:00:09/)
    await press('Shift+m')
    await press('End')
    assert.match(await times(), /^00:06:00/)
    await press('Alt+ArrowUp')
    assert.match(await times(), /^00:00:09/)
    await press('p')
    await page.waitForFunction(() => document.querySelector('.times').innerText.startsWith('00:01'))
    await press('k')
    await press('j')
    await page.waitForFunction(() => document.querySelector('.times').innerText.startsWith('00:00'))
    await press('k')
    await page.getByText('Saved locally', { exact: true }).waitFor()
    await check()
    await page.getByText('Open editor', { exact: true }).click()
    await shots.nth(1).waitFor()
    assert.equal(await shots.count(), 2)
    assert.match(await times(), /00:06:00/)
    await press('Home')
    await press('Alt+ArrowRight')
    assert.match(await times(), /^00:00:09/)
    assert.deepEqual(errors, [])
    console.log(
      'Confirmed nested folder import, still timing, frame jumps, marker, shuttle, draft preserved and no uploads',
    )
  } finally {
    await browser.close()
    fs.rmSync(folder, { recursive: true, force: true })
  }
}
run().catch((e) => {
  console.error(e)
  process.exitCode = 1
})
