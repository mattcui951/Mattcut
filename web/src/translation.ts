import type { Progress } from './speech'

export const translationLanguages: string[] = [
  'en',
  'zh',
  'zh-Hant',
  'ar',
  'bg',
  'bn',
  'cs',
  'da',
  'de',
  'el',
  'es',
  'fi',
  'fr',
  'he',
  'hi',
  'hr',
  'hu',
  'id',
  'it',
  'ja',
  'kn',
  'ko',
  'lt',
  'mr',
  'nl',
  'no',
  'pl',
  'pt',
  'ro',
  'ru',
  'sk',
  'sl',
  'sv',
  'ta',
  'te',
  'th',
  'tr',
  'uk',
  'vi',
]

type LanguagePair = { sourceLanguage: string; targetLanguage: string }
type Translator = {
  translate: (text: string, options: { signal: AbortSignal }) => Promise<string>
  destroy: () => void
}
type TranslatorAPI = {
  availability: (pair: LanguagePair) => Promise<'unavailable' | 'downloadable' | 'downloading' | 'available'>
  create: (
    options: LanguagePair & { signal: AbortSignal; monitor: (target: EventTarget) => void },
  ) => Promise<Translator>
}
type WorkerResult =
  ({ type: 'progress' } & Progress) | { type: 'done'; results: string[] } | { type: 'error'; message: string }

function normalize(language: string) {
  try {
    const { language: code, script, region } = new Intl.Locale(language)
    if (
      code === 'zh' &&
      (script === 'Hant' || (!script && (region === 'TW' || region === 'HK' || region === 'MO')))
    )
      return 'zh-Hant'
    return code
  } catch {
    return ''
  }
}

function localModel(from: string, to: string) {
  if (from === 'en' && to === 'zh') return 'en-zh-v1'
  if ((from === 'zh' || from === 'zh-Hant') && to === 'en') return 'zh-en-v1'
  return undefined
}

function localRuntime() {
  return typeof Worker !== 'undefined' && typeof WebAssembly !== 'undefined'
}

function chromeTranslator() {
  return (globalThis as typeof globalThis & { Translator?: TranslatorAPI }).Translator
}

/** A downloadable Chrome language pack counts as available. */
export async function canTranslate(from: string, to: string): Promise<boolean> {
  const sourceLanguage = normalize(from)
  const targetLanguage = normalize(to)
  if (!sourceLanguage || !targetLanguage || sourceLanguage === targetLanguage) return false
  if (localRuntime() && localModel(sourceLanguage, targetLanguage)) return true
  try {
    const state = await chromeTranslator()?.availability({ sourceLanguage, targetLanguage })
    return !!state && state !== 'unavailable'
  } catch {
    return false
  }
}

const unavailable = 'This language pair is unavailable for on-device translation in this browser.'
const workerError =
  'Could not start local translation. Reconnect to download the model, then try again in current Chrome.'

async function translateLocally(
  texts: string[],
  model: string,
  signal: AbortSignal,
  progress: (p: Progress) => void,
) {
  const worker = new Worker('/mattcut/translation/translate.js', { type: 'module' })
  let abort = () => {}
  try {
    return await new Promise<string[]>((resolve, reject) => {
      abort = () => reject(signal.reason)
      signal.addEventListener('abort', abort, { once: true })
      worker.onerror = worker.onmessageerror = () => reject(Error(workerError))
      worker.onmessage = ({ data }: MessageEvent<WorkerResult>) => {
        if (data.type === 'progress') progress({ label: data.label, fraction: data.fraction })
        if (data.type === 'done') resolve(data.results)
        if (data.type === 'error') reject(Error(data.message))
      }
      worker.postMessage({ texts, model })
    })
  } finally {
    signal.removeEventListener('abort', abort)
    worker.terminate()
  }
}

async function translateWithChrome(
  api: TranslatorAPI,
  texts: string[],
  pair: LanguagePair,
  signal: AbortSignal,
  progress: (p: Progress) => void,
) {
  let translator: Translator | undefined
  try {
    translator = await api.create({
      ...pair,
      signal,
      monitor(target) {
        target.addEventListener('downloadprogress', (event) => {
          if (signal.aborted) return
          const { loaded, total } = event as ProgressEvent
          if (total > 0)
            progress({
              label: 'Downloading Chrome language pack',
              fraction: 0.45 * Math.min(1, loaded / total),
            })
        })
      },
    })
    const results: string[] = []
    for (const [index, text] of texts.entries()) {
      signal.throwIfAborted()
      progress({
        label: 'Translating caption ' + (index + 1) + ' of ' + texts.length,
        fraction: 0.5 + (0.49 * index) / texts.length,
      })
      const output = /\p{L}/u.test(text) ? (await translator.translate(text, { signal })).trim() : text
      if (!output && text) throw Error('Empty translation.')
      results.push(output)
    }
    return results
  } catch (error) {
    signal.throwIfAborted()
    if (error instanceof Error) {
      if (error.name === 'NotAllowedError')
        throw Error('Chrome needs a click to download this language pack. Click Translate to try again.')
      if (error.name === 'NotSupportedError') throw Error(unavailable)
      if (error.name === 'QuotaExceededError')
        throw Error('A caption is too long for Chrome to translate. Split it and try again.')
    }
    if (!translator)
      throw Error('Chrome could not open the language pack. Reconnect to download it, then try again.')
    throw Error('Chrome could not translate a caption. Try again.')
  } finally {
    translator?.destroy()
  }
}

export async function translateCaptions(
  texts: string[],
  from: string,
  to: string,
  signal: AbortSignal,
  progress: (p: Progress) => void,
): Promise<string[]> {
  signal.throwIfAborted()
  const sourceLanguage = normalize(from)
  const targetLanguage = normalize(to)
  if (!sourceLanguage || !targetLanguage) throw Error('Choose a source and target language for translation.')
  if (sourceLanguage === targetLanguage || texts.every((text) => !/\p{L}/u.test(text))) {
    progress({ label: 'Translation complete', fraction: 1 })
    return texts.slice()
  }
  const model = localModel(sourceLanguage, targetLanguage)
  const api = chromeTranslator()
  progress({ label: 'Starting local translation', fraction: 0 })
  signal.throwIfAborted()
  let results: string[]
  if (model && localRuntime()) {
    results = await translateLocally(texts, model, signal, progress)
  } else if (api) {
    // Call create while the button's transient user activation is still active.
    results = await translateWithChrome(api, texts, { sourceLanguage, targetLanguage }, signal, progress)
  } else {
    throw Error(unavailable)
  }
  signal.throwIfAborted()
  progress({ label: 'Translation complete', fraction: 1 })
  return results
}
