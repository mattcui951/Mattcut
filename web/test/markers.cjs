const { chromium } = require('playwright')
const assert = require('node:assert/strict')
const { join } = require('node:path')
const { tmpdir } = require('node:os')
const url = process.argv[2] || 'http://127.0.0.1:5174/mattcut/'

async function test() {
  const browser = await chromium.launch({ channel: 'chrome' })
  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } })
    page.setDefaultTimeout(8000)
    const errors = []
    page.on('pageerror', (error) => errors.push(error.message))
    await page.goto(url)
    await page
      .locator('.filmstrip')
      .first()
      .waitFor()
      .catch((error) => {
        if (errors.length) throw new Error(errors.join('\n'), { cause: error })
        throw error
      })
    const trigger = page.getByRole('button', { name: 'Timeline markers', exact: true })
    const dialog = page.getByRole('dialog', { name: 'Timeline markers' })
    const action = (name) => dialog.getByRole('button', { name, exact: true })
    const add = async (name, color) => {
      await trigger.click()
      await dialog.getByLabel('Marker name').fill(name)
      await dialog.getByText(color, { exact: true }).locator('..').click()
      await action('Add marker').click()
    }
    const flag = (name) => page.locator('.flag').filter({ hasText: name })
    const timelineTime = () => page.locator('.times').innerText()

    await add('Opening', 'Coral')
    await flag('Opening').waitFor()
    assert.equal(await flag('Opening').evaluate((el) => getComputedStyle(el).color), 'rgb(255, 145, 109)')
    const openingTime = await timelineTime()
    await page.locator('.filmstrip').last().click()
    await add('Final scene', 'Mint')
    await flag('Final scene').waitFor()
    const finalTime = await timelineTime()
    assert.notEqual(finalTime, openingTime)
    await trigger.click()
    await action('Previous').click()
    assert.equal(await timelineTime(), openingTime)
    await trigger.click()
    await action('Next').click()
    assert.equal(await timelineTime(), finalTime)
    await page.keyboard.press('Alt+ArrowUp')
    assert.equal(await timelineTime(), openingTime)
    await page.keyboard.press('Alt+ArrowDown')
    assert.equal(await timelineTime(), finalTime)
    await flag('Final scene').click({ button: 'right' })
    assert.equal(await dialog.getByLabel('Marker name').inputValue(), 'Final scene')
    await dialog.getByLabel('Marker name').fill('End credits')
    await action('Save marker').click()
    await flag('End credits').waitFor()
    await page.keyboard.press('Control+z')
    await flag('Final scene').waitFor()
    await trigger.click()
    await action('Remove marker').click()
    await flag('Final scene').waitFor({ state: 'detached' })
    await page.keyboard.press('Control+z')
    await flag('Final scene').waitFor()
    await trigger.click()
    await action('Clear all markers').click()
    assert.equal(await page.locator('.flag').count(), 0)
    await page.keyboard.press('Control+z')
    assert.equal(await page.locator('.flag').count(), 2)
    await flag('Opening').click()
    await page.keyboard.press('Shift+m')
    await flag('Opening').waitFor({ state: 'detached' })
    await page.keyboard.press('Control+z')
    await flag('Opening').waitFor()

    await page.setViewportSize({ width: 390, height: 844 })
    await trigger.click()
    await dialog.getByLabel('Marker name').waitFor({ state: 'visible' })
    for (const width of [390, 320]) {
      await page.setViewportSize({ width, height: 844 })
      const popover = await dialog.boundingBox()
      assert.ok(popover && popover.x >= 0 && popover.x + popover.width <= width)
      assert.ok(popover.y >= 0 && popover.y + popover.height <= 844)
      const toolbar = await page.locator('.tools').evaluate((el) => ({
        content: el.scrollWidth,
        width: el.clientWidth,
        right: el.getBoundingClientRect().right,
      }))
      assert.ok(toolbar.content <= toolbar.width && toolbar.right <= width, JSON.stringify(toolbar))
      if (width === 390 && process.env.MATTCUT_MARKER_SCREENSHOT) {
        await page.screenshot({ path: join(tmpdir(), 'mattcut-marker-picker-mobile.png') })
      }
    }
    await page.keyboard.press('Escape')
    await dialog.waitFor({ state: 'hidden' })
    assert.deepEqual(errors, [])
    console.log('GSTACK_STEP_OK marker add, edit, remove, clear, undo, keyboard, navigation, and mobile')
  } finally {
    await browser.close()
  }
}

test().catch((error) => {
  console.error(error)
  process.exitCode = 1
})
