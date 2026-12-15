// Exercise deployed worker headers. Some Playwright WebKit builds lack Web Audio,
// so use the same mono PCM that the editor normally supplies to its workers.
const { webkit } = require('playwright')
const { execFileSync } = require('node:child_process')
const { resolve } = require('node:path')
const assert = require('node:assert/strict')
const url = process.argv[2] || 'http://127.0.0.1:8831/mattcut/'
const audio = resolve(__dirname, '../../.audit/dialogue.wav')

async function check() {
  const pcm = execFileSync(
    'ffmpeg',
    ['-v', 'error', '-i', audio, '-ar', '16000', '-ac', '1', '-f', 'f32le', 'pipe:1'],
    { maxBuffer: 4 * 1024 * 1024 },
  )
  const browser = await webkit.launch()
  try {
    const page = await browser.newPage()
    const errors = []
    page.on('pageerror', (e) => errors.push(e.message))
    page.on('console', (msg) => {
      if (msg.type() === 'error') console.log(msg.text().slice(0, 250))
    })
    page.context().on('request', (r) => {
      if (
        /^https?:/.test(r.url()) &&
        (r.method() !== 'GET' || new URL(r.url()).origin !== new URL(url).origin)
      )
        errors.push(r.method() + ' ' + r.url().slice(0, 100))
    })
    await page.goto(url)
    await page.locator('.filmstrip').first().waitFor()
    const run = async (file, payload) =>
      page.evaluate(
        async ({ file, payload }) => {
          if (payload.samples) {
            const bytes = Uint8Array.from(atob(payload.samples), (c) => c.charCodeAt(0))
            payload.samples = new Float32Array(bytes.buffer)
          }
          const worker = new Worker(new URL(file, location.href), { type: 'module' })
          let timer
          try {
            return await new Promise((resolve, reject) => {
              timer = setTimeout(() => reject(Error(file + ' stalled')), 120000)
              worker.onmessage = ({ data }) => {
                if (data.type === 'done') resolve(data)
                if (data.type === 'error') reject(Error(file + ' failed: ' + data.message))
              }
              worker.onerror = (e) => reject(Error(file + ' failed to load: ' + e.message))
              worker.postMessage(payload)
            })
          } finally {
            clearTimeout(timer)
            worker.terminate()
          }
        },
        { file, payload },
      )
    // The two alternating voices in speech-fixtures.ps1 have four known turns.
    const samples = pcm.toString('base64')
    const boundaries = [0, 2.84, 4.94, 7.83, pcm.length / 4 / 16000]
    const cues = boundaries.slice(1).map((end, i) => ({ start: boundaries[i], end }))
    const windows = cues.map(({ start, end }) => ({
      from: Math.round(start * 16000),
      to: Math.round(end * 16000),
    }))
    const transcript = await run('speech/recognize.js', { samples, windows, language: 'en', model: 'base' })
    const texts = transcript.results.map((r) =>
      r.chunks
        .map((c) => c.text)
        .join(' ')
        .trim(),
    )
    console.log('Transcript', texts)
    assert.equal(texts.length, 4)
    for (const [i, word] of ['train', 'garden', 'ticket', 'flowers'].entries())
      assert.match(texts[i], new RegExp(word, 'i'))
    const speakers = await run('speakers/identify.js', { samples, cues, count: 0 })
    assert.deepEqual(speakers.labels, [1, 2, 1, 2])
    const forward = await run('translation/translate.js', { model: 'en-zh-v1', texts })
    assert.equal(forward.results.length, texts.length)
    assert.ok(forward.results.every((text) => /\p{Script=Han}/u.test(text)))
    const reverse = await run('translation/translate.js', {
      model: 'zh-en-v1',
      texts: ['\u4f60\u597d\u3002', '\u8c22\u8c22\u4f60\u3002'],
    })
    assert.match(reverse.results[0], /hello|hi|hey/i)
    assert.match(reverse.results[1], /thank/i)
    assert.deepEqual(errors, [])
    console.log(
      'WebKit loaded all three module workers, grouped alternating voices and translated both ways with same-origin GETs only.',
    )
  } finally {
    await browser.close()
  }
}
check().catch((e) => {
  console.error(e)
  process.exitCode = 1
})
