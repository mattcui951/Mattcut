import { useEffect, useRef, useState } from 'react'
import { cachedNames, cacheLimit, cacheLimits, removeCached, setCacheLimit, useCache, type Kind } from './cache'
import { copyChoices, type CopyChoice } from './copies'
import { cannotStore } from './CopyButton'
import { sizeText } from './export-file'
import { drawnBy } from './renderer'

/** Removes all files of one kind after a question. */
function RemoveAll({ kind, label, disabled }: { kind: Kind; label: string; disabled: boolean }) {
  const [asking, ask] = useState(false)
  const button = useRef<HTMLButtonElement>(null), cancel = useRef<HTMLButtonElement>(null), asked = useRef(false)
  // The button that was pressed goes away, so the focus moves on, and back afterwards.
  useEffect(() => {
    if (asking) cancel.current?.focus()
    else if (asked.current) button.current?.focus()
    asked.current = asking
  }, [asking])
  if (!asking)
    return (
      <button ref={button} className="soft wide" title={disabled ? cannotStore : label} disabled={disabled} onClick={() => ask(true)}>
        {label}
      </button>
    )
  return (
    <p className="ask" role="alert">
      Your originals and projects stay.
      <button
        className="soft"
        onClick={() => {
          void removeCached(cachedNames(kind))
          ask(false)
        }}
      >
        {label}
      </button>
      <button ref={cancel} className="soft" onClick={() => ask(false)}>
        Cancel
      </button>
    </p>
  )
}

export function PerformanceSettings({ choice, choose }: { choice: CopyChoice; choose: (choice: CopyChoice) => void }) {
  const { supported, entries } = useCache()
  const off = !supported, by = drawnBy()
  const size = (kind: Kind) => sizeText([...entries.values()].reduce((sum, entry) => sum + (entry.kind === kind ? entry.size : 0), 0))
  return (
    <section aria-label="Performance">
      <h3>Performance</h3>
      <label>
        Preview copies
        <select value={choice} disabled={off} title={off ? cannotStore : 'When small copies of large videos are made for the preview'} onChange={(e) => choose(e.target.value as CopyChoice)}>
          {Object.entries(copyChoices).map(([value, name]) => (
            <option key={value} value={value}>
              {name}
            </option>
          ))}
        </select>
      </label>
      <label>
        Storage limit
        <select value={cacheLimit()} disabled={off} title={off ? cannotStore : 'The most that preview copies and rendered parts may take'} onChange={(e) => void setCacheLimit(Number(e.target.value))}>
          {cacheLimits.map((gigabytes) => (
            <option key={gigabytes} value={gigabytes}>
              {gigabytes} GB
            </option>
          ))}
        </select>
      </label>
      <p>{supported === false ? cannotStore : `Preview copies ${size('copy')}, rendered parts ${size('render')}`}</p>
      <RemoveAll kind="copy" label="Remove preview copies" disabled={off} />
      <RemoveAll kind="render" label="Remove rendered parts" disabled={off} />
      {by && (
        <p>
          Video is drawn by {by.name}
          {by.software && '. Turn on graphics acceleration for smooth playback.'}
        </p>
      )}
    </section>
  )
}
