import { test, expect, patchWorker, probe, type Studio } from '../studio'

const panel = (s: Studio) => s.dialog('Export video')
const link = (s: Studio) => panel(s).getByRole('link', { name: /^Download / })
const field = (s: Studio, name: string) => panel(s).getByLabel(name)
async function still(s: Studio) {
  await s.start('quad.png')
  await s.page.getByLabel('Length (s)').fill('1')
  await s.page.getByLabel('Length (s)').press('Enter')
  await s.saved()
}
async function render(s: Studio) {
  await s.click('Export video')
  await expect(link(s)).toBeVisible({ timeout: 50_000 })
  return probe((await s.download(() => link(s).click())).path)
}

for (const [ratio, size, width, height] of [
  ['16:9', 480, 854, 480], ['16:9', 1440, 2560, 1440], ['16:9', 2160, 3840, 2160], ['9:16', 2160, 2160, 3840], ['1:1', 2160, 2160, 2160],
] as const)
  test(`[EXP-03] a ${ratio} export at ${size}p is exactly ${width} by ${height}`, async ({ studio: s, page }) => {
    await still(s)
    await page.getByLabel('Aspect ratio').selectOption(ratio)
    await s.saved()
    await s.click('Export')
    await field(s, 'Resolution').selectOption(String(size))
    expect(await render(s)).toMatchObject({ width, height })
  })

test('[EXP-03] both resolution lists offer all five sizes, and the project\'s own is the first choice', async ({ studio: s, page }) => {
  await still(s)
  await s.click('Projects')
  const canvas = page.getByLabel('Canvas resolution')
  expect(await canvas.locator('option').evaluateAll((list: HTMLOptionElement[]) => list.map((option) => option.value))).toEqual(['480', '720', '1080', '1440', '2160'])
  await canvas.selectOption('1440')
  await page.getByTitle('Close').click()
  await s.saved()
  await s.click('Export')
  await expect(field(s, 'Resolution')).toHaveValue('1440')
  await expect(field(s, 'Resolution').locator('option')).toHaveText(['854 × 480', '1280 × 720', '1920 × 1080', '2560 × 1440', '3840 × 2160'])
})

test('[EXP-03] a size the encoder cannot do for the format and frame rate is disabled', async ({ studio: s, page }) => {
  await page.addInitScript(() => {
    // H.264 stops at 1080p here, and at 720p for 60 fps. VP9 can do everything.
    const check = VideoEncoder.isConfigSupported.bind(VideoEncoder)
    VideoEncoder.isConfigSupported = async (config) => {
      const { codec, height, framerate } = config
      if (codec.startsWith('vp')) return { supported: true, config }
      return height > (framerate === 60 ? 720 : 1080) ? { supported: false, config } : check(config)
    }
  })
  await still(s)
  await s.click('Export')
  const option = (size: number) => field(s, 'Resolution').locator(`option[value="${size}"]`)
  const off = () => field(s, 'Resolution').locator('option').evaluateAll((list: HTMLOptionElement[]) => list.filter((item) => item.disabled).map((item) => item.value))
  expect(await off()).toEqual([])
  await field(s, 'Format').selectOption('mp4')
  await expect.poll(off).toEqual(['1440', '2160'])
  await expect(option(2160)).toHaveText('3840 × 2160 (not supported here)')
  await expect(option(1080)).toHaveText('1920 × 1080')
  await field(s, 'Frame rate').selectOption('60')
  await expect.poll(off).toEqual(['1080', '1440', '2160'])
  await field(s, 'Format').selectOption('webm')
  await expect.poll(off).toEqual([])
})

for (const [choice, label] of [['no-preference', 'Automatic'], ['prefer-hardware', 'Graphics card'], ['prefer-software', 'Processor']])
  test(`[EXP-13] the ${label} encoder is used for the export and remembered`, async ({ studio: s, page }) => {
    // The worker reports what it asks the encoder for.
    await patchWorker(page, 'const configure = VideoEncoder.prototype.configure; VideoEncoder.prototype.configure = function (config) { new BroadcastChannel("encoder").postMessage(config.hardwareAcceleration ?? "no-preference"); return configure.call(this, config) }')
    await page.addInitScript(() => {
      const asked: string[] = []
      Object.assign(window, { asked })
      new BroadcastChannel('encoder').onmessage = ({ data }) => asked.push(data)
    })
    await still(s)
    await s.click('Export')
    await expect(field(s, 'Encoder')).toHaveValue('no-preference')
    await field(s, 'Encoder').selectOption({ label })
    const rendered = await render(s)
    expect(rendered).toMatchObject({ width: 1280, height: 720, video: 'h264' })
    expect(await page.evaluate(() => (window as unknown as { asked: string[] }).asked)).toEqual([choice])
    await page.reload()
    await s.idle()
    await s.click('Export')
    await expect(field(s, 'Encoder')).toHaveValue(choice)
  })

test('[EXP-13] an unknown stored encoder counts as Automatic', async ({ studio: s, page }) => {
  await page.addInitScript(() => localStorage.setItem('mattcut-encoder', 'magic'))
  await still(s)
  await s.click('Export')
  await expect(field(s, 'Encoder')).toHaveValue('no-preference')
})

test('[EXP-13] an encoder that cannot do the settings is named in the message', async ({ studio: s, page }) => {
  await patchWorker(page, 'const check = VideoEncoder.isConfigSupported.bind(VideoEncoder); VideoEncoder.isConfigSupported = async (config) => config.hardwareAcceleration === "prefer-hardware" ? { supported: false, config } : check(config)')
  await still(s)
  await s.click('Export')
  await field(s, 'Encoder').selectOption({ label: 'Graphics card' })
  await s.click('Export video')
  await expect(panel(s).getByRole('alert')).toHaveText('Video export is unavailable at 1280 × 720, 30 fps and 4000 kbps with the encoder set to Graphics card. Try a different export setting or browser.')
  await field(s, 'Encoder').selectOption({ label: 'Automatic' })
  expect(await render(s)).toMatchObject({ width: 1280, height: 720 })
})
