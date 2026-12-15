const { chromium } = require('playwright')
const assert = require('node:assert/strict')

const url = process.argv[2] || 'http://127.0.0.1:5174/mattcut/'

async function test() {
  const browser = await chromium.launch({
    channel: 'chrome',
    args: ['--autoplay-policy=no-user-gesture-required'],
  })
  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } })
    page.setDefaultTimeout(12000)
    const errors = []
    page.on('pageerror', (error) => errors.push(error.message))
    await page.addInitScript(() => {
      const fixture = {
        screen: [],
        local: [],
        tracks: [],
        authorized: false,
        deny: false,
        displayAudio: true,
        surface: 'browser',
        delay: false,
        mp4Only: false,
      }
      window.captureFixture = fixture
      const supports = MediaRecorder.isTypeSupported.bind(MediaRecorder)
      MediaRecorder.isTypeSupported = (type) =>
        (!fixture.mp4Only || type.startsWith('video/mp4')) && supports(type)
      function source(color, tone, video = true) {
        const canvas = document.createElement('canvas')
        canvas.width = 480
        canvas.height = 270
        const context = canvas.getContext('2d')
        const stream = video ? canvas.captureStream(30) : new MediaStream()
        if (video) {
          let frame = 0
          setInterval(() => {
            if (stream.getVideoTracks()[0].readyState !== 'live') return
            context.fillStyle = color
            context.fillRect(0, 0, canvas.width, canvas.height)
            context.fillStyle = '#ffffff'
            context.fillRect((frame++ % 20) * 12, 78, 15, 25)
          }, 34)
        }
        if (tone) {
          const audio = new AudioContext()
          const destination = audio.createMediaStreamDestination()
          const oscillator = audio.createOscillator()
          oscillator.frequency.value = tone
          oscillator.connect(destination)
          oscillator.start()
          const track = destination.stream.getAudioTracks()[0]
          stream.addTrack(track)
          const timer = setInterval(() => {
            if (track.readyState !== 'ended') return
            clearInterval(timer)
            void audio.close()
          }, 100)
        }
        fixture.tracks.push(...stream.getTracks())
        return stream
      }
      Object.defineProperties(navigator.mediaDevices, {
        getDisplayMedia: {
          value: async (constraints) => {
            fixture.screen.push(constraints)
            if (fixture.delay)
              await new Promise((resolve) => {
                fixture.resume = resolve
              })
            const stream = source('#187936', constraints.audio && fixture.displayAudio ? 440 : 0)
            const track = stream.getVideoTracks()[0]
            const settings = track.getSettings.bind(track)
            track.getSettings = () => ({ ...settings(), displaySurface: fixture.surface })
            return stream
          },
        },
        getUserMedia: {
          value: async (constraints) => {
            fixture.local.push(constraints)
            if (fixture.deny) throw new DOMException('Fixture denied access', 'NotAllowedError')
            fixture.authorized = true
            return source(
              constraints.video?.deviceId?.exact === 'cam-b' ? '#9e2461' : '#2847ae',
              constraints.audio ? 660 : 0,
              !!constraints.video,
            )
          },
        },
        enumerateDevices: {
          value: async () =>
            fixture.authorized
              ? [
                  { kind: 'videoinput', label: 'Test Camera A', deviceId: 'cam-a' },
                  { kind: 'videoinput', label: 'Test Camera B', deviceId: 'cam-b' },
                  { kind: 'audioinput', label: 'Test Microphone A', deviceId: 'mic-a' },
                  { kind: 'audioinput', label: 'Test Microphone B', deviceId: 'mic-b' },
                ]
              : [],
        },
      })
      window.showSaveFilePicker = async (options) => {
        fixture.saved = options.suggestedName
        const root = await navigator.storage.getDirectory()
        return root.getFileHandle(options.suggestedName, { create: true })
      }
    })
    await page.goto(url)
    await page.getByRole('button', { name: 'Record media', exact: true }).waitFor()
    const dialog = page.getByRole('dialog', { name: /Record media|Review recording/ })
    const press = (name) => dialog.getByRole('button', { name, exact: true }).click()
    const open = () => page.getByRole('button', { name: 'Record media', exact: true }).click()
    const mode = (name) => dialog.getByText(name, { exact: true }).click()
    const review = dialog.getByLabel('Recorded take')
    const configure = (properties) =>
      page.evaluate((data) => Object.assign(window.captureFixture, data), properties)
    const released = () =>
      page.waitForFunction(() => window.captureFixture.tracks.every((track) => track.readyState === 'ended'))

    async function start() {
      await press('Start recording')
      const countdown = dialog.getByRole('status', { name: 'Recording starts in' })
      await countdown.waitFor()
      assert.equal(await countdown.innerText(), '3')
      await dialog.getByRole('button', { name: 'Stop recording' }).waitFor()
    }
    async function finish(stop = true) {
      await page.waitForTimeout(550)
      if (stop) await press('Stop recording')
      else
        await page.evaluate(() =>
          window.captureFixture.tracks
            .findLast((track) => track.kind === 'video')
            .dispatchEvent(new Event('ended')),
        )
      await review.waitFor()
      await page.waitForFunction(() => {
        const video = document.querySelector('video[aria-label="Recorded take"]')
        return video?.readyState >= 2 && Number.isFinite(video.duration) && video.duration > 0.3
      })
      await released()
    }

    await open()
    await configure({ delay: true })
    await press('Start recording')
    await dialog.getByText('Waiting for browser permission…').waitFor()
    await press('Cancel')
    await page.evaluate(() => window.captureFixture.resume())
    await page.waitForFunction(() => window.captureFixture.tracks.length > 0)
    await released()

    await open()
    await mode('Camera')
    await dialog.getByRole('checkbox', { name: 'Microphone' }).check()
    await configure({ deny: true, delay: false })
    await press('Start recording')
    await dialog
      .getByRole('alert')
      .getByText(/Allow camera and microphone access/)
      .waitFor()
    await configure({ deny: false })
    await press('Find devices')
    await dialSelect('Camera input', 'cam-b')
    await dialSelect('Microphone input', 'mic-b')
    await released()
    await start()
    await finish()
    const cameraOptions = await page.evaluate(() => window.captureFixture.local.at(-1))
    assert.equal(cameraOptions.video.deviceId.exact, 'cam-b')
    assert.equal(cameraOptions.audio.deviceId.exact, 'mic-b')
    await press('Try again')

    await mode('Screen + camera')
    await dialog.getByRole('checkbox', { name: 'Shared audio' }).check()
    await start()
    await finish()
    const pixels = await review.evaluate((video) => {
      const canvas = document.createElement('canvas')
      canvas.width = video.videoWidth
      canvas.height = video.videoHeight
      const ctx = canvas.getContext('2d')
      ctx.drawImage(video, 0, 0)
      return [
        Array.from(ctx.getImageData(30, 30, 1, 1).data),
        Array.from(ctx.getImageData(440, 235, 1, 1).data),
      ]
    })
    assert.ok(pixels[0][1] > pixels[0][0] * 2, 'Screen occupies main frame')
    assert.ok(
      pixels[1][0] > pixels[1][1] * 2 && pixels[1][2] > pixels[1][1],
      'Selected camera occupies inset',
    )
    const tones = await review.evaluate(async (video) => {
      const audio = new AudioContext()
      const analyzer = audio.createAnalyser()
      const mute = audio.createGain()
      mute.gain.value = 0
      audio.createMediaElementSource(video).connect(analyzer).connect(mute).connect(audio.destination)
      try {
        await audio.resume()
        await video.play()
        await new Promise((resolve) => setTimeout(resolve, 250))
        const bins = new Uint8Array(analyzer.frequencyBinCount)
        analyzer.getByteFrequencyData(bins)
        return [440, 660].map((hz) => bins[Math.round(hz / (audio.sampleRate / analyzer.fftSize))])
      } finally {
        video.pause()
        await audio.close()
      }
    })
    assert.ok(
      tones.every((level) => level > 100),
      `Shared audio and microphone both present: ${tones}`,
    )
    await press('Save as…')
    await dialog
      .getByRole('status')
      .getByText(/Saved Screen and camera recording/)
      .waitFor()
    const saved = await page.evaluate(async () => {
      const root = await navigator.storage.getDirectory()
      const handle = await root.getFileHandle(window.captureFixture.saved)
      return (await handle.getFile()).size
    })
    assert.ok(saved > 1000)
    const fileDownload = page.waitForEvent('download')
    await dialog.getByRole('link', { name: 'Download' }).click()
    assert.match((await fileDownload).suggestedFilename(), /Screen and camera recording .+\.(webm|mp4)$/)
    await press('Try again')

    await mode('Screen')
    await dialog.getByRole('checkbox', { name: 'Microphone' }).uncheck()
    for (const surface of ['window', 'monitor']) {
      await configure({ surface, displayAudio: false, mp4Only: surface === 'monitor' })
      await start()
      await dialog
        .getByRole('status')
        .getByText(/supplied no audio/)
        .waitFor()
      await finish(false)
      if (surface === 'window') await press('Try again')
    }
    await press('Add to media library')
    await dialog.waitFor({ state: 'hidden' })
    await page
      .getByText(/^Screen recording /)
      .first()
      .waitFor()
    await page.locator('.filmstrip').first().waitFor()
    const [initialDisplayOptions, displayOptions] = await page.evaluate(() => [
      window.captureFixture.screen[0],
      window.captureFixture.screen.at(-1),
    ])
    assert.equal(initialDisplayOptions.audio, false)
    assert.equal(initialDisplayOptions.systemAudio, 'exclude')
    assert.equal(displayOptions.audio, true)
    assert.equal(displayOptions.systemAudio, 'include')
    assert.equal(displayOptions.video.displaySurface, undefined)
    assert.deepEqual(errors, [])

    await page.setViewportSize({ width: 390, height: 740 })
    await page.locator('.mobiletabs').getByRole('button', { name: 'Media' }).click()
    await open()
    assert.ok(
      await dialog.evaluate(
        (element) =>
          element.scrollWidth <= element.clientWidth && element.getBoundingClientRect().width <= innerWidth,
      ),
    )
    if (process.env.MATTCUT_CAPTURE_SCREENSHOT)
      await dialog.screenshot({ path: process.env.MATTCUT_CAPTURE_SCREENSHOT })
    await page.keyboard.press('Escape')
    await dialog.waitFor({ state: 'hidden' })
    console.log(
      'Capture passed with fake browser media: camera/mic permission retry and selection, countdown, screen and camera composition, missing shared audio, source ending, local save/download, media import, cancellation and narrow layout.',
    )

    async function dialSelect(label, value) {
      await dialog.getByRole('combobox', { name: label, exact: true }).selectOption(value)
    }
  } finally {
    await browser.close()
  }
}

test().catch((error) => {
  console.error(error)
  process.exitCode = 1
})
