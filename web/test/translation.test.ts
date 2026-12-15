import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { canTranslate, translateCaptions, translationLanguages } from '../src/translation'

function stubGlobal(t: TestContext, key: string, value: unknown) {
  const previous = Object.getOwnPropertyDescriptor(globalThis, key)
  Object.defineProperty(globalThis, key, { configurable: true, value })
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, key, previous)
    else Reflect.deleteProperty(globalThis, key)
  })
}

test('advertises both bundled languages and uses browser availability for other pairs', async (t) => {
  assert.ok(translationLanguages.includes('en') && translationLanguages.includes('zh'))
  stubGlobal(t, 'Worker', class {})
  const checked: unknown[] = []
  stubGlobal(t, 'Translator', {
    async availability(pair: { sourceLanguage: string; targetLanguage: string }) {
      checked.push(pair)
      return pair.targetLanguage === 'fr' ? 'downloadable' : 'unavailable'
    },
  })
  assert.equal(await canTranslate('en-US', 'zh-Hans'), true)
  assert.equal(await canTranslate('zh-CN', 'en-GB'), true)
  assert.equal(await canTranslate('en', 'en-AU'), false)
  assert.equal(await canTranslate('', 'fr'), false)
  assert.equal(await canTranslate('es', 'fr-CA'), true)
  assert.equal(await canTranslate('en', 'ja'), false)
  assert.deepEqual(checked, [
    { sourceLanguage: 'es', targetLanguage: 'fr' },
    { sourceLanguage: 'en', targetLanguage: 'ja' },
  ])
})

test('bundled translation keeps cue alignment, uses a dedicated worker, and terminates it', async (t) => {
  const texts = ['First cue', '', 'Last cue']
  let terminated = false
  stubGlobal(
    t,
    'Worker',
    class {
      onmessage?: (event: { data: unknown }) => void
      constructor(url: string, options: WorkerOptions) {
        assert.equal(url, '/mattcut/translation/translate.js')
        assert.equal(options.type, 'module')
      }
      postMessage(input: unknown) {
        assert.deepEqual(input, { texts, model: 'en-zh-v1' })
        this.onmessage?.({ data: { type: 'done', results: ['One', '', 'Three'] } })
      }
      terminate() {
        terminated = true
      }
    },
  )
  const fractions: number[] = []
  const result = await translateCaptions(texts, 'en', 'zh', new AbortController().signal, (event) =>
    fractions.push(event.fraction),
  )
  assert.deepEqual(result, ['One', '', 'Three'])
  assert.deepEqual(fractions, [0, 1])
  assert.equal(terminated, true)
})

test('aborting bundled translation terminates the worker and rejects with the supplied reason', async (t) => {
  let terminated = false
  stubGlobal(
    t,
    'Worker',
    class {
      postMessage() {}
      terminate() {
        terminated = true
      }
    },
  )
  const operation = new AbortController()
  const reason = new DOMException('Canceled by user', 'AbortError')
  const result = translateCaptions(['Caption'], 'en', 'zh', operation.signal, () => {})
  operation.abort(reason)
  await assert.rejects(result, (error) => error === reason)
  assert.equal(terminated, true)
})

test('browser translator downloads in place, preserves empty cues and releases the instance', async (t) => {
  const operation = new AbortController()
  const fractions: number[] = []
  const translated: string[] = []
  let destroyed = false
  const options = { sourceLanguage: 'en', targetLanguage: 'de', signal: operation.signal }
  stubGlobal(t, 'Translator', {
    async create({ monitor, ...received }: typeof options & { monitor: (target: EventTarget) => void }) {
      assert.deepEqual(received, options)
      const target = new EventTarget()
      monitor(target)
      const progress = new Event('downloadprogress')
      Object.defineProperties(progress, { loaded: { value: 1 }, total: { value: 2 } })
      target.dispatchEvent(progress)
      return {
        async translate(text: string, { signal }: { signal: AbortSignal }) {
          assert.equal(signal, operation.signal)
          translated.push(text)
          return 'Translation of ' + text
        },
        destroy() {
          destroyed = true
        },
      }
    },
  })
  const result = await translateCaptions(['A', ' ', 'B', '123'], 'en', 'de', operation.signal, (event) =>
    fractions.push(event.fraction),
  )
  assert.deepEqual(translated, ['A', 'B'])
  assert.deepEqual(result, ['Translation of A', ' ', 'Translation of B', '123'])
  assert.equal(fractions[1], 0.225)
  assert.equal(fractions.at(-1), 1)
  assert.equal(destroyed, true)
})

test('unavailable pairs and first-use activation failures report actionable errors', async (t) => {
  const signal = new AbortController().signal
  let error = new DOMException('Language pair unavailable', 'NotSupportedError')
  stubGlobal(t, 'Translator', {
    async create() {
      throw error
    },
  })
  await assert.rejects(
    translateCaptions(['Caption'], 'en', 'fr', signal, () => {}),
    /unavailable/,
  )
  error = new DOMException('Activation required', 'NotAllowedError')
  await assert.rejects(
    translateCaptions(['Caption'], 'en', 'fr', signal, () => {}),
    /Click Translate/,
  )
})
