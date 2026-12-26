import { Check, Crop } from 'lucide-react'
import { useId, useLayoutEffect, useRef, useState } from 'react'
import { importMedia } from './import-problems'
import { demo, seconds, type Project } from './project'
import { footage as inProject } from './compounds'
import { currentSequence } from './sequences'
import { createTemplate, replaceTemplateSlot, templateDuration, templates, templateSlots } from './templates'
import { mainLocked } from './tracks'
import './templates.css'

type Props = { p: Project; report: (message: string) => void }

/** `readable` gives the open project with files that can be read, because the new one has no record yet in which they could be found. */
export function Templates({ p, project, readable, report }: Props & { project: (p: Project) => Promise<void>; readable: () => Promise<Project> }) {
  const heading = useId()
  const picker = useRef<HTMLElement>(null)
  const [selected, select] = useState(templates[0])
  const [footage, setFootage] = useState('sample')
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const hasFootage = inProject(p).some((clip) => !clip.offline)

  async function openTemplate() {
    setLoading(true)
    setError('')
    try {
      const source = footage === 'project' ? { clips: (await readable()).clips } : await demo()
      if (!picker.current) return
      await project(createTemplate(selected, source))
      report(`${selected.name} opened. Replace footage in Media → Template slots.`)
    } catch (error) {
      if (picker.current) setError(error instanceof Error ? error.message : 'Could not open the template.')
    } finally {
      if (picker.current) setLoading(false)
    }
  }

  return (
    <section className="template-picker" aria-labelledby={heading} ref={picker}>
      <h3 id={heading}>Templates</h3>
      <div className="template-choices" role="group" aria-label="Built-in templates">
        {templates.map((template) => (
          <button
            key={template.id}
            className="template-choice"
            type="button"
            aria-pressed={selected === template}
            disabled={loading}
            onClick={() => select(template)}
          >
            <span className="template-art" data-layout={template.id} aria-hidden="true">
              <span className="template-frame">
                <img alt="" src={`/mattcut/demo/${template.poster}.jpg`} />
                {template.inset && <img alt="" className="template-inset" src="/mattcut/demo/3.jpg" />}
                <span className="template-art-title">{template.title.text}</span>
              </span>
            </span>
            <strong>{template.name}</strong>
            <span className="mono">
              {template.ratio} · {templateDuration(template)}s
            </span>
            {selected === template && <Check className="template-check" size={13} aria-hidden="true" />}
          </button>
        ))}
      </div>
      <p className="template-description">
        {selected.description} · {selected.lengths.length} shots{selected.inset ? ' + inset' : ''}
      </p>
      <div className="template-actions">
        <select
          aria-label="Template footage"
          value={hasFootage ? footage : 'sample'}
          disabled={loading || !hasFootage}
          onChange={(event) => setFootage(event.currentTarget.value)}
        >
          <option value="sample">Sample footage</option>
          <option value="project">Current project media</option>
        </select>
        <button type="button" className="primary" disabled={loading} onClick={() => void openTemplate()}>
          {loading ? 'Opening…' : 'Use template'}
        </button>
      </div>
      {error && (
        <p className="template-error" role="alert">
          {error}
        </p>
      )}
    </section>
  )
}

type SlotProps = Props & {
  edit: (p: Project, time?: number) => boolean
  fail: (problems: string[]) => void
  frame?: (id: string, time: number) => void
}

export function Slots({ p, edit, report, fail, frame }: SlotProps) {
  const heading = useId()
  const input = useRef<HTMLInputElement>(null)
  const target = useRef('')
  const latest = useRef<SlotProps | null>(null)
  const [pending, setPending] = useState('')
  const slots = templateSlots(p)

  useLayoutEffect(() => {
    latest.current = { p, edit, report, fail }
    return () => {
      latest.current = null
    }
  }, [p, edit, report, fail])

  async function replace(file: File, id: string) {
    const projectId = p.id
    const sequenceId = currentSequence(p).id
    const original = slots.find(({ segment }) => segment.id === id)
    if (!original) return
    setPending(id)
    try {
      const { media, problem } = await importMedia(file)
      const current = latest.current
      if (!media) {
        if (current?.p.id === projectId) current.fail([problem!])
        return
      }
      if (!current || current.p.id !== projectId || currentSequence(current.p).id !== sequenceId) {
        URL.revokeObjectURL(media.url)
        return
      }
      try {
        const slot = templateSlots(current.p).find(({ segment }) => segment.id === id)
        if (slot?.clip.id !== original.clip.id) throw Error('The slot changed. Choose the replacement again.')
        if (!current.edit(replaceTemplateSlot(current.p, id, media), slot.segment.start)) {
          URL.revokeObjectURL(media.url)
          return
        }
      } catch (error) {
        URL.revokeObjectURL(media.url)
        throw error
      }
      current.report(`${original.label} replaced.`)
      if (problem) current.fail([problem])
    } catch (error) {
      if (latest.current?.p.id === projectId) {
        latest.current.report(error instanceof Error ? error.message : 'Could not replace the slot.')
      }
    } finally {
      if (latest.current) setPending('')
    }
  }

  if (!slots.length) return null

  return (
    <section className="template-slots" aria-labelledby={heading}>
      <h3 id={heading} className="smallheading">
        Template slots
      </h3>
      <input
        ref={input}
        type="file"
        accept="video/*,image/*"
        aria-label="Choose template replacement media"
        hidden
        onChange={(event) => {
          const file = event.currentTarget.files?.[0]
          event.currentTarget.value = ''
          if (file && target.current) void replace(file, target.current)
        }}
      />
      <ul>
        {slots.map(({ segment, clip, label }) => (
          <li key={segment.id}>
            <img src={clip.thumb} alt="" />
            <div className="template-slot-info">
              <strong>
                {label} <small className="mono">{seconds(segment.start)}</small>
              </strong>
              <span title={clip.name}>{clip.name}</span>
            </div>
            <div className="template-slot-actions">
              {frame && (
                <button
                  type="button"
                  aria-label={`Crop ${label}`}
                  title={`Crop ${label}`}
                  onClick={() => frame(segment.id, segment.start)}
                >
                  <Crop size={14} />
                </button>
              )}
              <button
                type="button"
                disabled={!!pending || segment.locked || (mainLocked(p) && p.segments.includes(segment))}
                aria-label={`Replace ${label}`}
                onClick={() => {
                  target.current = segment.id
                  input.current?.click()
                }}
              >
                {pending === segment.id ? 'Loading…' : 'Replace'}
              </button>
            </div>
          </li>
        ))}
      </ul>
    </section>
  )
}
