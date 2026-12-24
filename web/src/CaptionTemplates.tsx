import { memo, useState } from 'react'
import { captionTemplates, type CaptionTemplateId } from './caption-templates'
import { drawTitles } from './titles'

const templates = Object.entries(captionTemplates) as [CaptionTemplateId, (typeof captionTemplates)[CaptionTemplateId]][]
const categories = [...new Set(templates.map(([, template]) => template.category))]

/** Drawn once, because text on a canvas makes the browser lay out the page. */
const Sample = memo(function Sample({ id }: { id: CaptionTemplateId }) {
  return (
    <canvas
      width={160}
      height={90}
      aria-hidden="true"
      ref={(canvas) => {
        const ctx = canvas?.getContext('2d')
        if (!ctx) return
        const { style } = captionTemplates[id]
        drawTitles(ctx, [{
          ...style, id, kind: 'caption', start: 0, end: 1, text: 'Caption', position: 'middle', size: style.size * 3,
        }], 0)
      }}
    />
  )
})

export function CaptionTemplates({
  value,
  choose,
  apply,
}: {
  value: CaptionTemplateId
  choose: (value: CaptionTemplateId) => void
  apply?: () => void
}) {
  const [query, search] = useState('')
  const [category, selectCategory] = useState('')
  const matching = templates.filter(([, template]) =>
    (!category || template.category === category) &&
    `${template.name} ${template.category}`.toLowerCase().includes(query.trim().toLowerCase()),
  )
  return (
    <details className="title-style caption-templates">
      <summary>Caption templates</summary>
      <div className="title-grid">
        <label className="title-field">
          Search templates
          <input type="search" value={query} onChange={(event) => search(event.currentTarget.value)} />
        </label>
        <label className="title-field">
          Category
          <select
            aria-label="Template category"
            value={category}
            onChange={(event) => selectCategory(event.currentTarget.value)}
          >
            <option value="">All styles</option>
            {categories.map((item) => <option key={item}>{item}</option>)}
          </select>
        </label>
      </div>
      <div className="caption-template-grid">
        {matching.map(([id, template]) => (
          <button key={id} type="button" aria-pressed={value === id} onClick={() => choose(id)}>
            <Sample id={id} />
            <span>{template.name}</span>
          </button>
        ))}
      </div>
      {!matching.length && <p className="tip" role="status">No matching templates.</p>}
      <p className="tip">New captions and imported LRC lyrics use {captionTemplates[value].name}.</p>
      <button className="soft wide" type="button" disabled={!apply} onClick={apply}>
        Apply to selected caption
      </button>
    </details>
  )
}
