import { useEffect, useRef, useState } from 'react'
import { Captions, X, Users, Languages } from 'lucide-react'
import { mono, recognize, speechSources, type Progress, type SpeechModel } from './speech'
import type { Project } from './project'
import type { TextCue, CaptionView } from './titles'
import './captions.css'
import { overlapSources, recognizeOverlap } from './overlap'
import { identifySpeakers } from './speakers'
import { canTranslate, translateCaptions, translationLanguages } from './translation'
import { cuesInNatural } from './natural'
import { labelSpeakers, translatedCues } from './caption-track'

const labels = new Intl.DisplayNames(['en'], { type: 'language' })
// Chrome has no names for these two.
const unnamed: Record<string, string> = { ba: 'Bashkir', bo: 'Tibetan' }
const labelOf = (language: string) => unnamed[language] ?? labels.of(language) ?? language
const languages =
  'af am ar as az ba be bg bn bo br bs ca cs cy da de el en es et eu fa fi fo fr gl gu haw ha he hi hr ht hu hy id is it ja jw ka kk km kn ko la lb ln lo lt lv mg mi mk ml mn mr ms mt my ne nl nn no oc pa pl ps pt ro ru sa sd si sk sl sn so sq sr su sv sw ta te tg th tk tl tr tt uk ur uz vi yi yo zh'
    .split(' ')
    .sort((a, b) => labelOf(a).localeCompare(labelOf(b)))

const desktop = location.protocol === 'mattcut:'
const actions = {
  generate: ['Auto captions', 'Generate captions'],
  speakers: ['Identify speakers', 'Identify speakers'],
  translate: ['Translate captions', 'Translate captions'],
}
type Task = keyof typeof actions
type Props = {
  p: Project
  seek: (t: number) => void
  time: number
  apply: (cues: TextCue[], replace: boolean, action: Task) => void
}
export function AutoCaptions({ p, seek, time, apply }: Props) {
  const sources = speechSources(p)
  const captions = (p.texts ?? []).filter((c) => c.kind === 'caption').sort((a, b) => a.start - b.start)
  const existing = captions.length
  const dialog = useRef<HTMLDialogElement>(null),
    job = useRef<AbortController | null>(null)
  const [task, setTask] = useState<Task>('generate')
  const [progress, show] = useState<Progress | null>(null)
  const [source, pick] = useState('')
  const [language, setLanguage] = useState('en')
  const [target, setTarget] = useState('zh')
  const [view, setView] = useState<CaptionView>('both')
  const [available, setAvailable] = useState<boolean | null>(null)
  const [replace, overwrite] = useState(false)
  const [error, warn] = useState('')
  const [cached, ready] = useState(false)
  const [count, setCount] = useState(-1)
  const [quality, setQuality] = useState<SpeechModel>('base')
  const [layout, setLayout] = useState<'single' | 'stereo' | 'tracks'>('single')
  const [selectedTracks, setSelectedTracks] = useState<string[]>([])
  const separate = overlapSources(p)
  const [partial, setPartial] = useState<TextCue[]>([])
  const [visible, opened] = useState(false)
  const generating = task === 'generate'
  const tagging = task === 'speakers' || (generating && layout === 'single' && count !== -1)
  const translating = task === 'translate' || (generating && !!target)
  const paired =
    (language === 'en' && target === 'zh') ||
    ((language === 'zh' || language === 'zh-Hant') && target === 'en')
  const targets = generating
    ? language === 'en'
      ? ['zh']
      : language === 'zh'
        ? ['en']
        : []
    : translationLanguages.filter((s) => s !== language)
  useEffect(() => () => job.current?.abort(), [])
  useEffect(() => {
    if (!visible || !translating) return
    let alive = true
    setAvailable(null)
    void canTranslate(language, target)
      .then((ok) => {
        if (alive) setAvailable(ok)
      })
      .catch(() => {
        if (alive) setAvailable(false)
      })
    return () => {
      alive = false
    }
  }, [visible, translating, language, target])
  function cancel() {
    job.current?.abort()
    job.current = null
    show(null)
    dialog.current?.close()
  }
  function open(mode: Task) {
    seek(time)
    setTask(mode)
    pick(sources[0]?.id ?? '')
    setLayout('single')
    setSelectedTracks(separate.map((s) => s.id))
    warn('')
    overwrite(false)
    setPartial([])
    const known = captions.find((c) => c.language)?.language
    const from =
      mode === 'translate'
        ? known && translationLanguages.includes(known)
          ? known
          : 'en'
        : language === 'zh-Hant'
          ? 'zh'
          : language
    setLanguage(from)
    setTarget(mode === 'translate' ? (from === 'en' ? 'zh' : 'en') : '')
    setAvailable(null)
    setCount(mode === 'speakers' ? 0 : -1)
    opened(true)
    dialog.current?.showModal()
  }

  useEffect(() => {
    if (!visible || !generating) return
    let alive = true
    ready(desktop)
    if ('caches' in window && navigator.serviceWorker?.controller) {
      const assets = [
        'runtime/transformers.min.js',
        'runtime/ort-wasm-simd-threaded.jsep.mjs',
        'runtime/ort-wasm-simd-threaded.jsep.wasm',
        ...['config', 'generation_config', 'preprocessor_config', 'tokenizer', 'tokenizer_config'].map(
          (k) => quality + '-v1/' + k + '.json',
        ),
        ...[
          'encoder_model_quantized.onnx',
          'decoder_model_merged_quantized.onnx.0',
          'decoder_model_merged_quantized.onnx.1',
          ...(quality === 'base'
            ? ['decoder_model_merged_quantized.onnx.2', 'decoder_model_merged_quantized.onnx.3']
            : []),
        ].map((k) => quality + '-v1/onnx/' + k),
      ]
      void Promise.all(assets.map((path) => caches.match('/mattcut/speech/' + path).then(Boolean)))
        .then((found) => {
          if (alive) ready(found.every(Boolean))
        })
        .catch(() => {})
    }
    return () => {
      alive = false
    }
  }, [generating, quality, visible])

  function finish(cues: TextCue[]) {
    apply(cues, replace, task)
    dialog.current?.close()
  }
  async function generate() {
    const controller = new AbortController(),
      signal = controller.signal
    job.current = controller
    warn('')
    setPartial([])
    let cues = captions
    try {
      show({ label: 'Preparing captions', fraction: 0 })
      if (
        (task !== 'translate' || paired) &&
        import.meta.env.PROD &&
        !desktop &&
        'serviceWorker' in navigator &&
        !navigator.serviceWorker.controller
      ) {
        await Promise.race([
          navigator.serviceWorker.ready,
          new Promise((resolve) => setTimeout(resolve, 7000)),
        ])
        signal.throwIfAborted()
      }
      if (generating) {
        const transcribe = (project: Project, id: string, onProgress: (status: Progress) => void) =>
          recognize(project, id, language, signal, onProgress, quality)
        const created =
          layout === 'single'
            ? await transcribe(p, source, show)
            : await recognizeOverlap(
                p,
                layout === 'tracks'
                  ? { mode: 'tracks', sources: selectedTracks }
                  : { mode: 'stereo', source },
                signal,
                show,
                transcribe,
              )
        cues = created.map((c) => ({
          ...c,
          language: language || undefined,
        }))
        signal.throwIfAborted()
      }
      if (tagging) {
        show({ label: 'Preparing audio for speaker identification', fraction: 0 })
        const { samples, table } = await mono(p, source, signal)
        signal.throwIfAborted()
        const groups = await identifySpeakers(samples, cuesInNatural(table, cues), count, signal, show)
        signal.throwIfAborted()
        cues = labelSpeakers(cues, groups)
      }
      if (translating) {
        const lines = cues.filter((c) => c.text.trim())
        if (!lines.length) throw Error('Enter caption text before translating.')
        const output = await translateCaptions(
          lines.map((c) => c.text),
          language,
          target,
          signal,
          show,
        )
        signal.throwIfAborted()
        cues = translatedCues(cues, output, language, target, view)
      }
      finish(cues)
    } catch (e) {
      if (!signal.aborted) {
        if (generating && cues !== captions) setPartial(cues)
        warn(e instanceof Error ? e.message : 'The browser could not process the captions.')
      }
    } finally {
      if (job.current === controller) {
        show(null)
        job.current = null
      }
    }
  }
  return (
    <>
      <button type="button" className="caption-open" onClick={() => open('generate')}>
        <Captions size={17} />
        Auto captions
      </button>
      {existing > 0 && (
        <div className="title-actions">
          <button type="button" className="soft" onClick={() => open('speakers')}>
            <Users size={15} />
            Speakers
          </button>
          <button type="button" className="soft" onClick={() => open('translate')}>
            <Languages size={15} />
            Translate
          </button>
        </div>
      )}
      <dialog
        ref={dialog}
        className="modal speech-modal"
        aria-label={actions[task][0]}
        onClose={() => opened(false)}
        onCancel={cancel}
        onKeyDown={(e) => e.stopPropagation()}
      >
        <header>
          <h2>{actions[task][0]}</h2>
          <button onClick={cancel} aria-label="Close caption tool">
            <X />
          </button>
        </header>
        {sources.length || task === 'translate' ? (
          <>
            <fieldset disabled={!!progress} className="caption-options">
              {generating && (
                <>
                  <div className="batch-fields">
                    <label>
                      Caption model
                      <select value={quality} onChange={(e) => setQuality(e.target.value as SpeechModel)}>
                        <option value="base">Accurate · Base</option>
                        <option value="tiny">Fast · Tiny</option>
                      </select>
                    </label>
                    <label>
                      Speaker recording
                      <select
                        value={layout}
                        onChange={(e) => {
                          const next = e.target.value as typeof layout
                          if (next === 'stereo' && source === 'mix') pick(sources[0].id)
                          setLayout(next)
                        }}
                      >
                        <option value="single">Mixed audio</option>
                        <option value="tracks" disabled={separate.length < 2}>
                          Separate tracks
                        </option>
                        <option value="stereo">Split stereo</option>
                      </select>
                    </label>
                  </div>
                  {layout === 'tracks' && (
                    <>
                      <p className="tip">
                        Select one track per speaker. Each voice keeps its own timing, even when people talk
                        over each other.
                      </p>
                      <div className="speaker-tracks">
                        {separate.map((track) => (
                          <label key={track.id}>
                            <input
                              type="checkbox"
                              checked={selectedTracks.includes(track.id)}
                              onChange={(e) =>
                                setSelectedTracks(
                                  e.target.checked
                                    ? [...selectedTracks, track.id]
                                    : selectedTracks.filter((v) => v !== track.id),
                                )
                              }
                            />
                            <span>{track.label}</span>
                          </label>
                        ))}
                      </div>
                      {selectedTracks.length < 2 && <p className="tip">Select at least two tracks.</p>}
                    </>
                  )}
                  {layout === 'stereo' && (
                    <p className="tip">
                      Use when one microphone is on the left and the other is on the right. Each channel gets
                      its own speaker label.
                    </p>
                  )}
                </>
              )}
              {task !== 'translate' && layout !== 'tracks' && (
                <>
                  <label>
                    Audio source
                    <select value={source} onChange={(e) => pick(e.target.value)}>
                      {sources
                        .filter((s) => layout !== 'stereo' || s.id !== 'mix')
                        .map((s) => (
                          <option key={s.id} value={s.id}>
                            {s.label}
                          </option>
                        ))}
                    </select>
                  </label>
                  {layout === 'single' && (
                    <p className="tip">
                      {source === 'mix'
                        ? 'Uses the audible mix, including music and fades.'
                        : 'Listens to this source alone, even when muted.'}
                    </p>
                  )}
                </>
              )}
              {task !== 'speakers' && (
                <div className="batch-fields">
                  <label>
                    {generating ? 'Spoken language' : 'Translate from'}
                    <select
                      value={language}
                      onChange={(e) => {
                        const value = e.target.value
                        setLanguage(value)
                        if (generating) setTarget('')
                        else if (value === target) setTarget(value === 'en' ? 'zh' : 'en')
                      }}
                    >
                      {generating && <option value="">Detect automatically</option>}
                      {(generating ? languages : translationLanguages).map((s) => (
                        <option key={s} value={s}>
                          {labelOf(s)}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label>
                    Translate to
                    <select
                      disabled={!targets.length}
                      value={target}
                      onChange={(e) => setTarget(e.target.value)}
                    >
                      {generating && <option value="">Off</option>}
                      {targets.map((s) => (
                        <option key={s} value={s}>
                          {labelOf(s)}
                        </option>
                      ))}
                    </select>
                  </label>
                </div>
              )}
              {generating && !targets.length && (
                <p className="tip">
                  Choose English or Chinese for translation during generation. For other languages, use
                  Translate after captions are ready.
                </p>
              )}
              {translating && (
                <>
                  <label>
                    Caption display
                    <select value={view} onChange={(e) => setView(e.target.value as CaptionView)}>
                      <option value="both">Original and translation</option>
                      <option value="translated">Translation only</option>
                    </select>
                  </label>
                  <p className="tip">
                    {!generating
                      ? 'Replaces previous translations. Originals and timing stay editable. '
                      : ''}
                    {paired
                      ? desktop
                        ? 'English and Chinese translation models are included.'
                        : 'First use downloads about 120 MB per direction plus any missing runtime files.'
                      : 'Chrome may need to download a local language pack.'}
                  </p>
                  {available === false && (
                    <p className="speech-error" role="alert">
                      This language pair is unavailable locally in this browser. Try another pair or desktop
                      Chrome.
                    </p>
                  )}
                </>
              )}
              {task !== 'translate' && layout === 'single' && (
                <label>
                  Speaker identification
                  <select value={count} onChange={(e) => setCount(Number(e.target.value))}>
                    {generating && <option value="-1">Off</option>}
                    <option value="0">Detect automatically</option>
                    {Array.from({ length: 8 }, (_, i) => i + 1).map((n) => (
                      <option key={n} value={n}>
                        {n} {n === 1 ? 'speaker' : 'speakers'}
                      </option>
                    ))}
                  </select>
                </label>
              )}
              {tagging && (
                <p className="tip">
                  {!generating ? 'Replaces speaker labels. ' : ''}Groups similar voices by caption. For
                  overlapping voices, choose separate tracks or split stereo if available. Mixed speech may
                  lose words. {!desktop && 'First use downloads about 42 MB.'}
                </p>
              )}
              {generating && existing > 0 && (
                <label>
                  Existing captions
                  <select
                    value={replace ? 'replace' : 'keep'}
                    onChange={(e) => overwrite(e.target.value === 'replace')}
                  >
                    <option value="keep">Keep all {existing} and add new cues</option>
                    <option value="replace">Replace {existing} captions, keep titles</option>
                  </select>
                </label>
              )}
            </fieldset>
            <p className="tip">
              Audio and text stay on this device.{' '}
              {generating
                ? cached
                  ? desktop
                    ? 'Speech models are included.'
                    : 'Speech recognition is cached.'
                  : quality === 'base'
                    ? 'Base downloads about 80 MB plus runtime files on first use.'
                    : 'Tiny downloads about 66 MB including runtime files on first use.'
                : ''}
            </p>
            {error && (
              <p className="speech-error" role="alert">
                {error}
              </p>
            )}
            {progress ? (
              <div className="speech-progress" role="status">
                {progress.label}
                <progress max={1} value={progress.fraction} />
                <button className="soft wide" onClick={cancel}>
                  Cancel
                </button>
              </div>
            ) : (
              <>
                {partial.length > 0 && (
                  <button className="soft wide" onClick={() => finish(partial)}>
                    Keep generated captions
                  </button>
                )}
                <button
                  className="primary wide"
                  disabled={
                    (translating && available !== true) ||
                    (generating && layout === 'tracks' && selectedTracks.length < 2)
                  }
                  onClick={generate}
                >
                  {actions[task][1]}
                </button>
              </>
            )}
          </>
        ) : (
          <>
            <p>Import a video with speech, add a recording in Audio, or choose a soundtrack first.</p>
            <button className="soft wide" onClick={cancel}>
              Back to editor
            </button>
          </>
        )}
      </dialog>
    </>
  )
}
