import { memo, useDeferredValue, useId, useMemo, useRef, useState } from 'react'
import { Captions, Download, Plus, Scissors, Trash2, Type, Upload } from 'lucide-react'
import { clamp, uid, type Project } from './project'
import {
  captionText,
  formatSrt,
  titleAlignments,
  titleFonts,
  titlePositions,
  titleStyle,
  type TextCue,
  type CaptionView,
} from './titles'
import './titles.css'
import { AutoCaptions } from './AutoCaptions'
import { readCaptions } from './caption-files'
import { CaptionTools } from './CaptionTools'
import { CaptionTemplates } from './CaptionTemplates'
import { captionTemplates, type CaptionTemplateId } from './caption-templates'
import { renameSpeaker } from './caption-track'
import { isLocked } from './tracks'

type Props = {
  p: Project
  time: number
  edit: (p: Project) => boolean
  activeId: string
  select: (id: string) => void
  seek: (time: number) => void
  report: (s: string) => void
}

const milliseconds = (seconds: number) => Math.round(seconds * 1000) / 1000
const cueName = (kind: TextCue['kind']) => (kind === 'title' ? 'Title' : 'Caption')

function NumberField({
  label,
  value,
  step,
  min,
  max,
  commit,
}: {
  label: string
  value: number
  step: string
  min: number
  max?: number
  commit: (value: number) => void
}) {
  return (
    <label className="title-field">
      <span>{label}</span>
      <input
        key={value}
        type="number"
        defaultValue={value}
        step={step}
        min={min}
        max={max}
        onBlur={(event) => {
          const input = event.currentTarget
          if (!Number.isFinite(input.valueAsNumber)) {
            input.value = String(value)
            return
          }
          const next = clamp(input.valueAsNumber, min, max ?? Infinity)
          input.value = String(next)
          if (next !== value) commit(next)
        }}
        onKeyDown={(event) => {
          if (event.key === 'Escape') event.currentTarget.value = String(value)
          if (event.key === 'Enter' || event.key === 'Escape') event.currentTarget.blur()
        }}
      />
    </label>
  )
}

/** One row of the list. Only the rows that changed are drawn again, because there can be 1,000 of them. */
const CueRow = memo(function CueRow({ cue, active }: { cue: TextCue; active: boolean }) {
  return (
    <li>
      <button type="button" aria-pressed={active} title={captionText(cue)} data-cue={cue.id}>
        {cue.kind === 'caption' ? <Captions size={14} aria-label="Caption" /> : <Type size={14} aria-label="Title" />}
        <span className="title-list-copy" dir="auto">
          {captionText(cue).trim() || `Empty ${cue.kind}`}
        </span>
        <span className="title-list-time">{cue.start.toFixed(2)}s</span>
      </button>
    </li>
  )
})

export function TitlePanel({ p, time, edit, activeId, select, seek, report }: Props) {
  const picker = useRef<HTMLInputElement>(null)
  const headingId = useId()
  const latest = useRef({ p, edit, select, seek, report })
  latest.current = { p, edit, select, seek, report }
  const [importing, setImporting] = useState(false)
  const [templateSelection, setTemplateSelection] = useState<{ project: string; id: CaptionTemplateId }>()
  const templateId = templateSelection?.project === p.id ? templateSelection.id : 'standard'
  const templateStyle = captionTemplates[templateId].style
  const texts = p.texts ?? []
  // With 1,000 rows the list takes a while, so it follows after everything else.
  const listed = useDeferredValue(p.texts, [])
  const ordered = useMemo(() => [...(listed ?? [])].sort((a, b) => a.start - b.start), [listed])
  const active = texts.find((cue) => cue.id === activeId)
  const style = active && titleStyle(active)
  const splitTime = milliseconds(time)
  const canSplit = active && splitTime > active.start && splitTime < active.end
  const captions = texts.filter((cue) => cue.kind === 'caption' && cue.text.trim())
  const speakers = Array.from(new Set(captions.map((c) => c.speaker).filter((s): s is string => !!s)))
  const translated = captions.find((c) => c.translation)?.translation
  const nextSpeaker = Array.from({ length: speakers.length + 1 }, (_, i) => 'Speaker ' + (i + 1)).find(
    (name) => !speakers.includes(name),
  )!

  function add(kind: TextCue['kind']) {
    const start = milliseconds(time)
    const end = start + (kind === 'title' ? 3 : 2)
    const cue = {
      ...(kind === 'caption' ? templateStyle : {}),
      id: uid(), kind, start, end, text: kind === 'title' ? 'Your title' : 'Your caption',
    }
    if (!edit({ ...p, texts: [...texts, cue] })) return
    select(cue.id)
    seek(cue.start)
  }

  function update(patch: Partial<TextCue>) {
    return edit({ ...p, texts: texts.map((cue) => (cue.id === activeId ? { ...cue, ...patch } : cue)) })
  }

  function split() {
    if (!active || !canSplit) return
    const tail = { ...active, start: splitTime, id: uid() }
    const next = texts.flatMap((cue) => (cue.id === activeId ? [{ ...cue, end: splitTime }, tail] : cue))
    if (edit({ ...p, texts: next })) select(tail.id)
  }

  async function importSubtitles(file: File) {
    setImporting(true)
    try {
      const imported = await readCaptions(file)
      const cues = /\.lrc$/i.test(file.name) ? imported.map((cue) => ({ ...cue, ...templateStyle })) : imported
      const current = latest.current
      if (current.p.id !== p.id) return
      if (!current.edit({ ...current.p, texts: [...(current.p.texts ?? []), ...cues] })) return
      current.select(cues[0].id)
      current.seek(cues[0].start)
      current.report(`Imported ${cues.length} ${cues.length === 1 ? 'caption' : 'captions'}.`)
    } catch (error) {
      if (latest.current.p.id === p.id)
        latest.current.report(error instanceof Error ? error.message : 'Could not read captions.')
    } finally {
      setImporting(false)
    }
  }

  function downloadSrt() {
    const url = URL.createObjectURL(
      new Blob([formatSrt(captions)], { type: 'application/x-subrip;charset=utf-8' }),
    )
    const link = document.createElement('a')
    link.href = url
    link.download = `${p.name}.srt`
    link.click()
    window.setTimeout(() => URL.revokeObjectURL(url), 1000)
  }

  return (
    <section className="title-panel" aria-labelledby={headingId}>
      <div className="title-panel-heading">
        <h2 id={headingId}>Titles &amp; captions</h2>
        <div className="title-io">
          <button
            type="button"
            disabled={importing}
            title="Import SRT, ASS, LRC, WebVTT or timed TXT"
            aria-label="Import captions"
            onClick={() => picker.current?.click()}
          >
            <Upload size={15} />
          </button>
          <button
            type="button"
            disabled={!captions.length}
            title="Export SRT (UTF-8)"
            aria-label="Export SRT"
            onClick={downloadSrt}
          >
            <Download size={15} />
          </button>
        </div>
        <input
          ref={picker}
          type="file"
          hidden
          accept=".srt,.ass,.lrc,.vtt,.txt,application/x-subrip"
          onChange={(event) => {
            const file = event.currentTarget.files?.[0]
            event.currentTarget.value = ''
            if (file) void importSubtitles(file)
          }}
        />
      </div>

      <AutoCaptions
        {...{ p, seek, time }}
        apply={(cues, replace, action) => {
          if (action !== 'generate') {
            const byId = new Map(cues.map((c) => [c.id, c]))
            if (!edit({ ...p, texts: texts.map((c) => byId.get(c.id) ?? c) })) return
            if (!active || active.kind !== 'caption') {
              select(cues[0].id)
              seek(cues[0].start)
            }
            const count = new Set(cues.map((c) => c.speaker).filter(Boolean)).size
            report(
              action === 'translate'
                ? 'Translated ' + cues.filter((c) => c.translation).length + ' captions.'
                : 'Found ' + count + ' speaker ' + (count === 1 ? 'group.' : 'groups.'),
            )
            return
          }
          const old = replace ? texts.filter((t) => t.kind !== 'caption') : texts
          if (!edit({ ...p, texts: [...old, ...cues.map((cue) => ({ ...cue, ...templateStyle }))] })) return
          select(cues[0].id)
          seek(cues[0].start)
          report(
            'Generated ' + cues.length + ' editable ' + (cues.length === 1 ? 'caption' : 'captions') + '.',
          )
        }}
      />
      <div className="title-actions">
        <button className="soft" type="button" onClick={() => add('title')}>
          <Plus size={14} /> Title
        </button>
        <button className="soft" type="button" onClick={() => add('caption')}>
          <Plus size={14} /> Caption
        </button>
      </div>
      <CaptionTemplates
        value={templateId}
        choose={(id) => setTemplateSelection({ project: p.id, id })}
        apply={active?.kind === 'caption' && !isLocked(p, active) ? () => {
          if (update(templateStyle)) report(`Applied ${captionTemplates[templateId].name}.`)
        } : undefined}
      />
      <CaptionTools {...{ p, edit, activeId, seek, time }} />
      {translated && (
        <label className="title-field">
          Preview and export
          <select
            value={translated.view}
            onChange={(e) => {
              const view = e.target.value as CaptionView
              edit({
                ...p,
                texts: texts.map((c) =>
                  c.translation ? { ...c, translation: { ...c.translation, view } } : c,
                ),
              })
            }}
          >
            <option value="original">Original only</option>
            <option value="translated">Translation only</option>
            <option value="both">Original and translation</option>
          </select>
        </label>
      )}
      {speakers.length > 0 && (
        <label className="title-check">
          <input
            type="checkbox"
            checked={captions.some((c) => c.speaker && !c.hideSpeaker)}
            onChange={(e) =>
              edit({
                ...p,
                texts: texts.map((c) => (c.speaker ? { ...c, hideSpeaker: !e.target.checked } : c)),
              })
            }
          />
          Show speaker names in preview and export
        </label>
      )}

      {active && style ? (
        <fieldset className="itemSettings title-fields" key={active.id} disabled={isLocked(p, active)}>
          {isLocked(p, active) && <p className="tip">Unlock the item or track to edit it.</p>}
          {active.kind === 'caption' && (
            <>
              <label className="title-field">
                Speaker for this caption
                <select
                  value={active.speaker ?? ''}
                  onChange={(e) =>
                    update({
                      speaker: e.target.value || undefined,
                      hideSpeaker: captions.find((c) => c.speaker)?.hideSpeaker,
                    })
                  }
                >
                  <option value="">Unassigned</option>
                  {speakers.map((name) => (
                    <option key={name} value={name}>
                      {name}
                    </option>
                  ))}
                  <option value={nextSpeaker}>Add {nextSpeaker}</option>
                </select>
              </label>
              {active.speaker && (
                <form
                  className="speaker-rename"
                  key={active.speaker}
                  onSubmit={(e) => {
                    e.preventDefault()
                    const name = String(new FormData(e.currentTarget).get('name') ?? '').trim()
                    if (name && active.speaker)
                      edit({ ...p, texts: renameSpeaker(texts, active.speaker, name) })
                  }}
                >
                  <input
                    aria-label="Speaker name"
                    name="name"
                    maxLength={64}
                    defaultValue={active.speaker}
                    required
                  />
                  <button className="soft" type="submit" title="Rename this speaker in all captions">
                    Rename all
                  </button>
                </form>
              )}
            </>
          )}
          <label className="title-field">
            <span>{cueName(active.kind)} text</span>
            <textarea
              aria-label={`${cueName(active.kind)} text`}
              rows={3}
              dir="auto"
              value={active.text}
              onChange={(event) => update({ text: event.currentTarget.value })}
            />
          </label>
          {active.translation && (
            <>
              <label className="title-field">
                Translation ({active.translation.language})
                <textarea
                  aria-label="Translated text"
                  rows={2}
                  dir="auto"
                  value={active.translation.text}
                  onChange={(e) =>
                    update({
                      translation: { ...active.translation!, text: e.target.value, source: active.text },
                    })
                  }
                />
              </label>
              {active.translation.source !== active.text && (
                <p className="tip">Original changed. Check the translation or translate again.</p>
              )}
            </>
          )}
          <div className="title-grid">
            <NumberField
              label="Start (s)"
              value={milliseconds(active.start)}
              min={0}
              max={Math.max(0, milliseconds(active.end - 0.001))}
              step="0.001"
              commit={(start) => {
                update({ start: milliseconds(start) })
                seek(Math.min(start, p.duration))
              }}
            />
            <NumberField
              label="End (s)"
              value={milliseconds(active.end)}
              min={milliseconds(active.start + 0.001)}
              step="0.001"
              commit={(end) => update({ end: milliseconds(end) })}
            />
          </div>
          <details className="title-style">
            <summary>Appearance</summary>
            <div className="title-grid">
              <label className="title-field">
                <span>Font</span>
                <select
                  value={style.font}
                  onChange={(event) => update({ font: event.currentTarget.value as TextCue['font'] })}
                >
                  {titleFonts.map((font) => (
                    <option key={font}>{font}</option>
                  ))}
                </select>
              </label>
              <NumberField
                label="Size (%)"
                value={style.size}
                min={1}
                max={18}
                step="0.5"
                commit={(size) => update({ size })}
              />
              <label className="title-field">
                <span>Position</span>
                <select
                  value={style.position}
                  onChange={(event) => update({ position: event.currentTarget.value as TextCue['position'] })}
                >
                  {titlePositions.map((position) => (
                    <option key={position} value={position}>
                      {position[0].toUpperCase() + position.slice(1)}
                    </option>
                  ))}
                </select>
              </label>
              <label className="title-field">
                <span>Alignment</span>
                <select
                  value={style.align}
                  onChange={(event) => update({ align: event.currentTarget.value as TextCue['align'] })}
                >
                  {titleAlignments.map((align) => (
                    <option key={align} value={align}>
                      {align[0].toUpperCase() + align.slice(1)}
                    </option>
                  ))}
                </select>
              </label>
              <label className="title-field">
                <span>Text color</span>
                <input
                  type="color"
                  value={style.color}
                  onChange={(event) => update({ color: event.currentTarget.value })}
                />
              </label>
              <label className="title-field">
                <span>Glow</span>
                <select
                  value={style.effect === 'glow' ? 'glow' : 'plain'}
                  onChange={(e) => update({
                    effect: e.target.value as TextCue['effect'],
                    outlineEnabled: style.outlineEnabled,
                    shadowEnabled: style.shadowEnabled,
                  })}
                >
                  <option value="plain">Off</option>
                  <option value="glow">On</option>
                </select>
              </label>
              <NumberField
                label="Letter spacing (%)" value={style.letterSpacing} min={-10} max={50} step="1"
                commit={(letterSpacing) => update({ letterSpacing })}
              />
              <NumberField
                label="Line spacing (%)" value={style.lineSpacing} min={-30} max={150} step="1"
                commit={(lineSpacing) => update({ lineSpacing })}
              />
              <NumberField
                label="Opacity (%)"
                value={style.opacity}
                min={0}
                max={100}
                step="1"
                commit={(opacity) => update({ opacity })}
              />
              <NumberField
                label="Rotation (°)"
                value={style.rotation}
                min={-180}
                max={180}
                step="1"
                commit={(rotation) => update({ rotation })}
              />
              <NumberField
                label="Offset X (%)"
                value={style.shiftX}
                min={-100}
                max={100}
                step=".5"
                commit={(shiftX) => update({ shiftX })}
              />
              <NumberField
                label="Offset Y (%)"
                value={style.shiftY}
                min={-100}
                max={100}
                step=".5"
                commit={(shiftY) => update({ shiftY })}
              />
              <label className="title-check">
                <input
                  type="checkbox"
                  checked={style.backplate}
                  onChange={(event) => update({ backplate: event.currentTarget.checked })}
                />{' '}
                Backplate
              </label>
            </div>
            <fieldset className="title-effects">
              <legend>Outline and shadow</legend>
              <label className="title-check">
                <input
                  type="checkbox" checked={style.outlineEnabled}
                  onChange={(e) => update({ outlineEnabled: e.currentTarget.checked })}
                />
                Outline
              </label>
              {style.outlineEnabled && (
                <div className="title-grid">
                  <label className="title-field">
                    Outline color
                    <input type="color" value={style.outlineColor} onChange={(e) => update({ outlineColor: e.currentTarget.value })} />
                  </label>
                  <NumberField
                    label="Outline width (%)" value={style.outlineWidth} min={0} max={30} step="0.5"
                    commit={(outlineWidth) => update({ outlineWidth })}
                  />
                </div>
              )}
              <label className="title-check">
                <input
                  type="checkbox" checked={style.shadowEnabled}
                  onChange={(e) => update({ shadowEnabled: e.currentTarget.checked })}
                />
                Shadow
              </label>
              {style.shadowEnabled && (
                <div className="title-grid">
                  <label className="title-field">
                    Shadow color
                    <input type="color" value={style.shadowColor} onChange={(e) => update({ shadowColor: e.currentTarget.value })} />
                  </label>
                  <NumberField
                    label="Shadow opacity (%)" value={style.shadowOpacity} min={0} max={100} step="1"
                    commit={(shadowOpacity) => update({ shadowOpacity })}
                  />
                  <NumberField
                    label="Shadow blur (%)" value={style.shadowBlur} min={0} max={100} step="1"
                    commit={(shadowBlur) => update({ shadowBlur })}
                  />
                  <NumberField
                    label="Shadow distance (%)" value={style.shadowDistance} min={0} max={100} step="1"
                    commit={(shadowDistance) => update({ shadowDistance })}
                  />
                  <NumberField
                    label="Shadow angle (°)" value={style.shadowAngle} min={-180} max={180} step="1"
                    commit={(shadowAngle) => update({ shadowAngle })}
                  />
                </div>
              )}
            </fieldset>
            {active.kind === 'caption' && captions.length > 1 && (
              <button
                className="soft wide"
                onClick={() =>
                  edit({ ...p, texts: texts.map((t) => (t.kind === 'caption' ? { ...t, ...style } : t)) })
                }
              >
                Apply style to all captions
              </button>
            )}
          </details>
          <div className="title-actions title-edit-actions">
            <button className="soft" type="button" disabled={!canSplit} onClick={split}>
              <Scissors size={14} /> Split
            </button>
            <button
              type="button"
              onClick={() => {
                if (edit({ ...p, texts: texts.filter((cue) => cue.id !== activeId) })) select('')
              }}
            >
              <Trash2 size={14} /> Remove
            </button>
          </div>
        </fieldset>
      ) : (
        <p className="title-empty">
          {texts.length
            ? 'Select a title or caption to edit it.'
            : 'Add text at the playhead or import SRT, ASS, LRC, WebVTT or timed TXT.'}
        </p>
      )}

      {!!texts.length && (
        <ul
          className="title-list"
          aria-label="Titles and captions"
          onClick={(e) => {
            const id = (e.target as HTMLElement).closest('button')?.dataset.cue
            const cue = texts.find((cue) => cue.id === id)
            if (!cue) return
            select(cue.id)
            seek(Math.min(cue.start, p.duration))
          }}
        >
          {ordered.map((cue) => (
            <CueRow key={cue.id} cue={cue} active={cue.id === activeId} />
          ))}
        </ul>
      )}
    </section>
  )
}
