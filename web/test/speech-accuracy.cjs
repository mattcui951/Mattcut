// Run from web/ against Vite with Playwright installed and the existing .audit speech fixtures.
const { chromium } = require('playwright')
const assert = require('node:assert/strict')
const { readFile } = require('node:fs/promises')
const { resolve } = require('node:path')

const url = new URL(process.argv[2] || 'http://127.0.0.1:5173/mattcut/')
const models = process.argv.includes('--tiny') ? ['tiny'] : ['tiny', 'base']
const references = {
  'mic-test.wav': 'The train leaves at nine in the morning. Please bring your ticket to the station.',
  'dialogue.wav':
    'The train leaves at nine in the morning. Welcome to the garden. Please bring your ticket to the station. The flowers are beautiful today.',
}
const fixtures = [
  { file: 'mic-test.wav', speed: 1, audibleTail: { cue: 1, end: 5.209 } },
  { file: 'dialogue.wav', speed: 1, audibleTail: { cue: 2, end: 7.309 } },
  { file: 'dialogue.wav', speed: 2 },
  { file: 'dialogue.wav', speed: 1, bleed: { file: 'mic-test.wav', volume: 0.25, start: 1.1 } },
]

function words(text) {
  const digits = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine']
  return (text.toLowerCase().match(/[a-z0-9']+/g) || []).map((word) => (
    /^\d$/.test(word) ? digits[Number(word)] : word
  ))
}

function wordErrors(reference, hypothesis) {
  let prior = Array.from({ length: hypothesis.length + 1 }, (_, i) => i)
  for (const [i, word] of reference.entries()) {
    const next = [i + 1]
    for (const [j, candidate] of hypothesis.entries()) {
      next.push(Math.min(prior[j + 1] + 1, next[j] + 1, prior[j] + Number(word !== candidate)))
    }
    prior = next
  }
  return prior.at(-1)
}

async function run() {
  const browser = await chromium.launch({ channel: 'chrome' })
  const page = await browser.newPage({ serviceWorkers: 'block' })
  const unexpectedRequests = []
  const requests = new Set()
  page.context().on('request', (request) => {
    const requestUrl = new URL(request.url())
    if (!requestUrl.protocol.startsWith('http')) return
    if (request.method() !== 'GET' || requestUrl.origin !== url.origin) {
      unexpectedRequests.push(request.url())
    }
    requests.add(requestUrl.pathname)
  })
  try {
    const harness = new URL('speech-accuracy-test', url).href
    await page.route(harness, (route) => route.fulfill({ contentType: 'text/html', body: '<!doctype html>' }))
    await page.goto(harness)
    const inputs = Object.fromEntries(await Promise.all(Object.keys(references).map(async (file) => (
      [file, [...(await readFile(resolve(__dirname, '../../.audit', file)))]]
    ))))
    for (const fixture of fixtures) {
      const reference = words(references[fixture.file])
      const errors = []
      for (const model of models) {
        requests.clear()
        const { cues, duration, elapsed } = await page.evaluate(async ({ fixture, inputs, model, url }) => {
          const { recognize } = await import(new URL('src/speech.ts', url).href)
          const { blank } = await import(new URL('src/project.ts', url).href)
          const context = new AudioContext()
          async function track(file, id, start, speed, volume) {
            const wav = new File([Uint8Array.from(inputs[file])], file, { type: 'audio/wav' })
            const decoded = await context.decodeAudioData(await wav.arrayBuffer())
            return { id, file: wav, name: file, start, end: start + decoded.duration / speed, offset: 0,
              speed, mix: { volume }, sourceDuration: decoded.duration,
            }
          }
          const target = await track(fixture.file, 'fixture', 0, fixture.speed, 1)
          const audio = [target]
          if (fixture.bleed) {
            const { file, start, volume } = fixture.bleed
            audio.push(await track(file, 'bleed', start, 1, volume))
          }
          await context.close()
          const project = { ...blank(), duration: target.end, audio }
          const started = performance.now()
          const cues = await recognize(project, 'mix', '', AbortSignal.timeout(120_000), () => {}, model)
          return { cues, elapsed: Math.round(performance.now() - started), duration: project.duration }
        }, { fixture, inputs, model, url: url.href })
        const modelPath = url.pathname + `speech/${model}-v1/onnx/`
        assert.ok(requests.has(modelPath + 'encoder_model_quantized.onnx'))
        for (let part = 0; part < (model === 'base' ? 4 : 2); part++) {
          assert.ok(requests.has(modelPath + `decoder_model_merged_quantized.onnx.${part}`))
        }
        const otherModel = model === 'tiny' ? 'base' : 'tiny'
        assert.ok(![...requests].some((path) => path.startsWith(url.pathname + `speech/${otherModel}-v1/`)))
        assert.ok(cues.length)
        assert.ok(cues.every((cue, i) => (
          cue.end > cue.start && cue.end <= Math.ceil(duration * 1000) / 1000 &&
          (i === 0 || cue.start >= cues[i - 1].end)
        )))
        if (fixture.audibleTail && model === 'base') {
          // Measured with ffmpeg silencedetect=noise=-45dB:d=0.15 on the unmodified WAV.
          const { cue, end } = fixture.audibleTail
          assert.ok(Math.abs(cues[cue].end - end) < 0.16, `Caption tail missed in ${fixture.file}`)
        }
        const transcript = cues.map((cue) => cue.text).join(' ')
        const count = wordErrors(reference, words(transcript))
        errors.push(count)
        console.log(JSON.stringify({ ...fixture, model, elapsed, errors: count, words: reference.length, transcript,
          cues: cues.map(({ start, end, text }) => ({ start, end, text })),
        }))
      }
      if (fixture.speed === 1) assert.ok(errors.every((count) => count === 0), `${fixture.file} word regression`)
      if (fixture.speed === 2 && models.includes('base')) {
        assert.ok(errors[1] < errors[0], 'Base should recover more words from the sped-up dialogue')
      }
    }
    assert.deepEqual(unexpectedRequests, [])
  } finally {
    await browser.close()
  }
}

run().catch((error) => {
  console.error(error)
  process.exitCode = 1
})
