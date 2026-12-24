const assert = require('node:assert/strict')
const { spawnSync } = require('node:child_process')
const { resolve } = require('node:path')
const { chromium } = require('playwright')

const address = process.argv[2] ?? 'http://127.0.0.1:5174/mattcut/'
const sample = (name) => resolve(__dirname, '../public/demo', name)

async function checkInspector(page) {
  const fill = page.getByLabel('Canvas background fill', { exact: true })
  const framing = page.getByLabel('Framing', { exact: true })
  const pixel = (x, y) =>
    page
      .locator('canvas')
      .first()
      .evaluate(
        (canvas, [x, y]) => {
          const pixel = readPreview(canvas).getImageData(canvas.width * x, canvas.height * y, 1, 1).data
          return Array.from(pixel)
        },
        [x, y],
      )
  await page.locator('.filmstrip').first().waitFor({ timeout: 30_000 })
  await page.getByLabel('Canvas aspect ratio').selectOption('1:1')
  await framing.selectOption('fit')
  await page.getByLabel('Canvas color').fill('#00509a')
  assert.deepEqual(await pixel(0.5, 0.05), [0, 80, 154, 255])

  const center = await pixel(0.5, 0.55)
  await fill.selectOption('blur')
  await page.getByLabel('Blur strength').press('Home')
  assert.equal(await page.getByLabel('Blur strength').inputValue(), '1')
  const weak = await pixel(0.2, 0.08)
  await page.getByLabel('Blur strength').press('End')
  assert.equal(await page.getByLabel('Blur strength').inputValue(), '100')
  assert.notDeepEqual(await pixel(0.2, 0.08), weak)
  assert.deepEqual(await pixel(0.5, 0.55), center)

  await fill.selectOption('pattern')
  assert.deepEqual(await pixel(0.003, 0.003), [67, 69, 74, 255])
  await page.getByLabel('Pattern', { exact: true }).selectOption('dots')
  assert.deepEqual(await pixel(0.003, 0.003), [41, 42, 45, 255])
  await fill.selectOption('image')
  await page.locator('.canvas-fill input[type=file]').setInputFiles(sample('2.jpg'))
  await page.getByRole('status').filter({ hasText: '2.jpg' }).waitFor()
  await page.waitForFunction(() => {
    const c = document.querySelector('canvas')
    const p = readPreview(c).getImageData(c.width / 2, c.height * 0.05, 1, 1).data
    return p[0] !== 0 || p[1] !== 80 || p[2] !== 154
  })
  const uploadedPixel = await pixel(0.5, 0.05)
  assert.notDeepEqual(uploadedPixel, [0, 80, 154, 255])

  await page.getByLabel('Import footage and music').setInputFiles(sample('3.jpg'))
  const bin = page.getByLabel('Media bin image')
  await bin.selectOption({ label: '3.jpg' })
  await page.getByRole('status').filter({ hasText: '3.jpg' }).waitFor()
  await page.waitForFunction(([r, g, b]) => {
    const c = document.querySelector('canvas')
    const p = readPreview(c).getImageData(c.width / 2, c.height * 0.05, 1, 1).data
    return (p[0] !== r || p[1] !== g || p[2] !== b) && (p[0] !== 0 || p[1] !== 80 || p[2] !== 154)
  }, uploadedPixel)
  const fromBin = await pixel(0.5, 0.05)
  assert.notDeepEqual(fromBin, uploadedPixel)

  await page.reload()
  await page.getByRole('status').filter({ hasText: '3.jpg' }).waitFor({ timeout: 30_000 })
  await page.waitForFunction(([r, g, b]) => {
    const canvas = document.querySelector('canvas')
    const p = readPreview(canvas).getImageData(canvas.width / 2, canvas.height * 0.05, 1, 1).data
    return p[0] === r && p[1] === g && p[2] === b
  }, fromBin)
  await page.getByRole('button', { name: 'Add overlay · 3.jpg' }).click()
  const blend = page.getByLabel('Blend mode', { exact: true })
  await blend.selectOption('screen')
  const flip = page.getByRole('button', { name: 'Flip vertically', exact: true })
  await flip.click()
  assert.equal(await blend.inputValue(), 'screen')
  assert.equal(await flip.getAttribute('aria-pressed'), 'true')
  console.log('Inspector fill, image file, media bin, reload, blend and flip passed')
}

async function checkPixels(page) {
  const pixels = await page.evaluate(async () => {
    const { Composition } = await import(new URL('src/render-composition.ts', location.href).href)
    const { Compositor } = await import(new URL('src/compositor.ts', location.href).href)
    const { exportVideo } = await import(new URL('src/render.ts', location.href).href)
    const canvas = (width, height) => Object.assign(document.createElement('canvas'), { width, height })
    const target = canvas(128, 128)
    const context = target.getContext('2d')
    const surface = canvas(128, 128)
    const compositor = new Compositor(surface)
    const paint = (context, ...frame) => {
      compositor.paint(...frame)
      context.drawImage(surface, 0, 0)
    }
    const foreground = canvas(64, 128)
    const brush = foreground.getContext('2d')
    brush.fillStyle = '#eeeeee'
    brush.fillRect(0, 0, 64, 128)
    brush.fillStyle = '#ff0000'
    brush.fillRect(0, 0, 20, 32)
    const clip = {
      id: 'main',
      kind: 'image',
      name: 'Demo image',
      duration: 1,
      width: 1280,
      height: 720,
      url: '/mattcut/demo/1.jpg',
      thumb: '/mattcut/demo/1.jpg',
    }
    const shot = {
      id: 'shot',
      clipId: clip.id,
      start: 0,
      end: 1,
      offset: 0,
      locked: false,
      visual: { fit: 'fit' },
    }
    const scene = {
      clips: [clip],
      segments: [shot],
      duration: 1,
      ratio: '1:1',
      beats: [],
      transition: 'cut',
      zoom: false,
    }
    const pixel = (x, y) => Array.from(context.getImageData(x, y, 1, 1).data)
    const draw = (settings) => paint(context, new Composition(settings).frame(0), foreground)
    draw(scene)
    const topLeft = pixel(40, 6)
    draw({ ...scene, segments: [{ ...shot, visual: { ...shot.visual, mirrorY: true } }] })
    const flippedBottomLeft = pixel(40, 121)
    const flippedTopLeft = pixel(40, 6)

    const overlay = canvas(128, 128)
    const overlayBrush = overlay.getContext('2d')
    overlayBrush.fillStyle = '#000000'
    overlayBrush.fillRect(0, 0, 128, 128)
    overlayBrush.fillStyle = '#ffffff'
    overlayBrush.fillRect(0, 0, 18, 18)
    const layer = { ...shot, id: 'overlay', visual: { blendMode: 'screen' } }
    const blend = new Composition({ ...scene, background: '#205880', overlays: [layer] })
    paint(context, blend.frame(0), foreground, undefined, [overlay])
    const blended = [pixel(100, 100), pixel(8, 8), pixel(55, 55)]

    const blurSource = canvas(64, 128)
    const blurBrush = blurSource.getContext('2d')
    blurBrush.fillStyle = '#000000'
    blurBrush.fillRect(0, 0, 64, 128)
    blurBrush.fillStyle = '#ffffff'
    for (let y = 1; y < 128; y += 2) blurBrush.fillRect(0, y, 64, 1)
    const blurred = [1, 100].map((strength) => {
      const composition = new Composition({ ...scene, canvasFill: { mode: 'blur', strength } })
      paint(context, composition.frame(0), blurSource)
      const stripe = context.getImageData(12, 16, 1, 96).data
      const reds = Array.from(stripe).filter((_, i) => i % 4 === 0)
      return [Math.max(...reds) - Math.min(...reds), pixel(64, 65)]
    })

    const backdrop = canvas(20, 20)
    const backdropBrush = backdrop.getContext('2d')
    backdropBrush.fillStyle = '#24b143'
    backdropBrush.fillRect(0, 0, 20, 20)
    const exportScene = {
      ...scene,
      fps: 24,
      duration: 1 / 24,
      canvasFill: { mode: 'image', src: backdrop.toDataURL() },
    }
    const exportComposition = new Composition(exportScene)
    await exportComposition.backdrop.ready
    paint(context, exportComposition.frame(0), foreground)
    const expectedBackdrop = pixel(4, 4)
    const file = await exportVideo(exportScene, null, 720, () => {}, new AbortController().signal)
    const encoded = Array.from(new Uint8Array(await file.arrayBuffer()))
    return { topLeft, flippedBottomLeft, flippedTopLeft, blended, blurred, expectedBackdrop, encoded }
  })
  assert.deepEqual(pixels.topLeft, [255, 0, 0, 255])
  assert.deepEqual(pixels.flippedBottomLeft, pixels.topLeft)
  assert.deepEqual(pixels.flippedTopLeft, [238, 238, 238, 255])
  assert.deepEqual(pixels.blended, [
    [32, 88, 128, 255],
    [255, 255, 255, 255],
    [238, 238, 238, 255],
  ])
  assert.ok(pixels.blurred[0][0] > pixels.blurred[1][0] + 64, JSON.stringify(pixels.blurred))
  assert.deepEqual(pixels.blurred[0][1], pixels.blurred[1][1])
  assert.deepEqual(pixels.expectedBackdrop, [36, 177, 67, 255])
  const decoded = spawnSync(
    'ffmpeg',
    [
      '-v',
      'error',
      '-i',
      'pipe:0',
      '-frames:v',
      '1',
      '-vf',
      'scale=128:128',
      '-f',
      'rawvideo',
      '-pix_fmt',
      'rgba',
      'pipe:1',
    ],
    { input: Buffer.from(pixels.encoded) },
  )
  assert.ifError(decoded.error)
  assert.equal(decoded.status, 0, decoded.stderr.toString())
  assert.equal(decoded.stdout.length, 128 * 128 * 4)
  const offset = (12 * 128 + 32) * 4
  const exported = decoded.stdout.subarray(offset, offset + 4)
  assert.ok(
    exported.every((value, index) => Math.abs(value - pixels.expectedBackdrop[index]) <= 8),
    exported.join(','),
  )
  console.log('Compositor blur, vertical flip, Screen and first exported frame passed')
}

async function test() {
  const browser = await chromium.launch({ channel: 'chrome', headless: true })
  try {
    const page = await browser.newPage({ viewport: { width: 1366, height: 900 } })
    page.setDefaultTimeout(10_000)
    // The preview is drawn by the graphics card, so pixels are read from a copy.
    await page.addInitScript(() => {
      window.readPreview = (canvas) => {
        const copy = new OffscreenCanvas(canvas.width, canvas.height).getContext('2d')
        copy.drawImage(canvas, 0, 0)
        return copy
      }
    })
    const errors = []
    page.on('pageerror', (error) => errors.push(error.message))
    page.on('request', (request) => {
      const url = new URL(request.url())
      if (url.protocol.startsWith('http') && url.origin !== new URL(address).origin)
        errors.push(`Unexpected remote request to ${url.origin}`)
    })
    await page.goto(address)
    await checkPixels(page)
    await checkInspector(page)
    assert.deepEqual(errors, [])
  } finally {
    await browser.close()
  }
}

test().catch((error) => {
  console.error(error)
  process.exitCode = 1
})
