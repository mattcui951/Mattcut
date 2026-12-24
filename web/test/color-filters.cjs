const assert = require('node:assert/strict')
const { execFileSync } = require('node:child_process')
const { mkdtempSync, rmSync } = require('node:fs')
const { tmpdir } = require('node:os')
const { join } = require('node:path')
const { chromium } = require('playwright')

const address = process.argv[2] ?? 'http://127.0.0.1:5193/mattcut/'
const coordinates = [0.20, 0.10]
const colorSummary = '.visual-section:last-child summary'

function sample(canvas, [x, y]) {
  // The preview is drawn by the graphics card, so pixels are read from a copy.
  const copy = new OffscreenCanvas(canvas.width, canvas.height).getContext('2d')
  copy.drawImage(canvas, 0, 0)
  return Array.from(copy.getImageData(canvas.width * x, canvas.height * y, 1, 1).data)
}

async function pixel(page) {
  await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))))
  return page.locator('.preview canvas').evaluate(sample, coordinates)
}

async function save(page, control, path) {
  const pending = page.waitForEvent('download')
  await control.click()
  await (await pending).saveAs(path)
}

async function test() {
  const directory = mkdtempSync(join(tmpdir(), 'mattcut-color-'))
  const browser = await chromium.launch({ channel: 'chrome' })
  try {
    const page = await browser.newPage({ viewport: { width: 1366, height: 850 }, acceptDownloads: true })
    const errors = []
    page.on('pageerror', (error) => errors.push(error.message))
    await page.goto(address)
    await page.locator('.filmstrip').first().waitFor()
    await page.locator('.projectname').click()
    await page.getByRole('button', { name: 'New project', exact: true }).click()
    const chart = await page.evaluate(() => {
      const canvas = Object.assign(document.createElement('canvas'), { width: 320, height: 180 })
      const context = canvas.getContext('2d')
      context.fillStyle = '#6496c8'
      context.fillRect(0, 0, 160, 180)
      context.fillStyle = '#be7850'
      context.fillRect(160, 0, 160, 180)
      return canvas.toDataURL().split(',')[1]
    })
    await page.getByLabel('Import footage and music').setInputFiles({
      name: 'color-chart.png', mimeType: 'image/png', buffer: Buffer.from(chart, 'base64'),
    })
    await page.locator('.filmstrip').filter({ hasText: 'color-chart.png' }).waitFor()
    await page.locator(colorSummary).click()
    const search = page.getByRole('searchbox', { name: 'Search filters' })
    const brightness = page.getByRole('slider', { name: 'Brightness' })
    const hue = page.getByRole('slider', { name: 'Hue' })
    const intensity = page.getByRole('slider', { name: 'Filter intensity' })
    const look = (name) => page.getByRole('button', { name, exact: true })

    const unadjusted = await pixel(page)
    await brightness.press('ArrowRight')
    await brightness.press('ArrowRight')
    const brightened = await pixel(page)
    assert.ok(brightened[2] > unadjusted[2], 'Brightness raises luminance')
    await hue.press('Home')
    const baseline = await pixel(page)
    assert.ok(Math.abs(baseline[0] - brightened[0]) + Math.abs(baseline[2] - brightened[2]) > 20,
      `Hue shifts colors (${brightened} to ${baseline})`)

    const vivid = page.locator('canvas[data-color-filter="vivid"]')
    await vivid.waitFor()
    assert.notDeepEqual(await vivid.evaluate(sample, coordinates), await page.locator('canvas[data-color-filter="none"]').evaluate(sample, coordinates))
    await look('Black & white').click()
    assert.equal(await look('Vivid').count(), 0)
    await search.fill('absent')
    await page.getByRole('status').filter({ hasText: 'No matching filters' }).waitFor()
    await search.fill('monochrome')
    assert.equal(await page.locator('.color-filter-grid button').count(), 1)
    await look('Monochrome').click()
    assert.equal(await look('Monochrome').getAttribute('aria-pressed'), 'true')
    const full = await pixel(page)
    assert.equal(full[0], full[1])
    assert.equal(full[1], full[2])
    await intensity.press('Home')
    assert.deepEqual(await pixel(page), baseline)
    const slider = await intensity.boundingBox()
    await page.mouse.click(slider.x + slider.width / 2, slider.y + slider.height / 2)
    const strength = Number(await intensity.inputValue())
    assert.ok(strength >= 49 && strength <= 51)
    const half = await pixel(page)
    half.slice(0, 3).forEach((value, channel) => {
      assert.ok(Math.abs(value - (baseline[channel] + (full[channel] - baseline[channel]) * strength / 100)) <= 3)
    })
    assert.equal(await brightness.inputValue(), '102')
    assert.equal(await hue.inputValue(), '-180')

    const project = join(directory, 'grade.mattcut')
    await page.locator('.projectname').click()
    await save(page, look('Save file'), project)
    const restored = await browser.newPage({ viewport: { width: 1366, height: 850 }, acceptDownloads: true })
    await restored.goto(address)
    await restored.locator('.projectname').click()
    await restored.getByLabel('Open MattCut project').setInputFiles(project)
    await restored.locator('.filmstrip').filter({ hasText: 'color-chart.png' }).waitFor()
    await restored.locator(colorSummary).click()
    assert.equal(await restored.getByRole('slider', { name: 'Filter intensity' }).inputValue(), String(strength))
    assert.equal(await restored.getByRole('slider', { name: 'Brightness' }).inputValue(), '102')
    assert.deepEqual(await pixel(restored), half)

    await restored.getByRole('button', { name: 'Export', exact: true }).click()
    await restored.getByRole('button', { name: 'Export video', exact: true }).click()
    const download = restored.getByRole('link', { name: /^Download (MP4|MOV|WebM)$/i })
    await download.waitFor({ timeout: 45_000 })
    const output = join(directory, 'video')
    await save(restored, download, output)
    const exported = execFileSync('ffmpeg', [
      '-v', 'error', '-ss', '0.2', '-i', output,
      '-vf', `crop=2:2:iw*${coordinates[0]}:ih*${coordinates[1]},scale=1:1,format=rgb24`,
      '-frames:v', '1', '-f', 'rawvideo', 'pipe:1',
    ])
    assert.equal(exported.length, 3)
    exported.forEach((value, channel) => assert.ok(Math.abs(value - half[channel]) <= 15))
    assert.deepEqual(errors, [])
    console.log('Filter categories, search, thumbnails, adjustments, intensity, portable restore, and exported pixels passed.')
  } finally {
    await browser.close()
    rmSync(directory, { recursive: true, force: true })
  }
}

test().catch((error) => {
  console.error(error)
  process.exitCode = 1
})
