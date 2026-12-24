import { useEffect, useState, type ReactNode } from 'react'
import { conflict, currentShortcuts, allKeysOf, keyName, keysOf, pressedKey, saveShortcuts, shortcuts, useShortcuts, type CommandId } from './shortcuts'
import './settings.css'

type Problem = { id: CommandId; text: string; key?: string }

/** Every command with its key. Changing one listens to the next key press. */
function ShortcutSettings() {
  const custom = useShortcuts()
  const [query, setQuery] = useState('')
  const [listening, listen] = useState<CommandId>()
  const [problem, setProblem] = useState<Problem>()
  const [asking, ask] = useState(false)
  const keys = currentShortcuts()
  const label = (id: CommandId) => shortcuts.find((command) => command.id === id)!.label

  /** Gives a command one key, all its defaults, or none. With `force` other commands lose theirs. */
  function assign(id: CommandId, key: string | undefined, force = false) {
    const wanted = key === undefined ? keysOf({})[id] : key ? [key] : []
    const next = { ...custom, [id]: key }
    if (key === undefined || (keysOf({})[id].length === 1 && key === keysOf({})[id][0])) delete next[id]
    for (const one of wanted) {
      const found = conflict(one, id, keys)
      if (!found) continue
      if ('browser' in found) return setProblem({ id, text: 'The browser keeps this shortcut for itself.' })
      if (!force || found.fixed)
        return setProblem({ id, text: `${keyName(one)} is used by "${label(found.id)}".`, key: found.fixed ? undefined : (key ?? '') })
      next[found.id] = keys[found.id].find((other) => !wanted.includes(other)) ?? ''
    }
    settle(id)
    saveShortcuts(next)
  }
  /** Closes the question. The button that was pressed goes away, so the focus returns to the row. */
  function settle(id: CommandId) {
    setProblem(undefined)
    document.querySelector<HTMLElement>(`[data-change="${id}"]`)?.focus()
  }

  useEffect(() => {
    if (!listening) return
    // Before the dialog and the editor see it.
    const key = (e: KeyboardEvent) => {
      e.preventDefault()
      e.stopPropagation()
      const pressed = pressedKey(e)
      if (!pressed || e.repeat) return
      listen(undefined)
      if (pressed !== 'escape') assign(listening, pressed)
    }
    window.addEventListener('keydown', key, true)
    return () => window.removeEventListener('keydown', key, true)
  })

  const words = query.trim().toLowerCase()
  const found = shortcuts.filter(({ id, label, group }) => `${label} ${group} ${allKeysOf(id)}`.toLowerCase().includes(words))
  return (
    <section aria-label="Shortcuts">
      <h3>Shortcuts</h3>
      <input type="search" aria-label="Search shortcuts" placeholder="Search commands or keys" value={query} onChange={(e) => setQuery(e.target.value)} />
      {[...new Set(found.map(({ group }) => group))].map((group) => (
        <div key={group}>
          <h4>{group}</h4>
          <ul className="shortcut-list">
            {found.filter((command) => command.group === group).map(({ id, label, fixed }) => (
              <li key={id}>
                <span>{label}</span>
                {listening === id ? <em role="status">Press the new keys</em> : keys[id].length ? <kbd>{allKeysOf(id)}</kbd> : <small>No key</small>}
                {!fixed && (
                  <div>
                    <button
                      className="soft"
                      data-change={id}
                      aria-label={'Change ' + label}
                      onClick={() => {
                        setProblem(undefined)
                        listen(id)
                      }}
                      onBlur={() => listen(undefined)}
                    >
                      Change
                    </button>
                    {custom[id] !== undefined && (
                      <button className="soft" aria-label={'Reset ' + label} onClick={() => assign(id, undefined)}>
                        Reset
                      </button>
                    )}
                    {keys[id].length > 0 && (
                      <button className="soft" aria-label={'Remove the key of ' + label} onClick={() => assign(id, '')}>
                        Remove
                      </button>
                    )}
                  </div>
                )}
                {problem?.id === id && (
                  <p role="alert">
                    {problem.text}
                    {problem.key !== undefined && (
                      <button className="soft" onClick={() => assign(id, problem.key || undefined, true)}>
                        Use it here
                      </button>
                    )}
                    <button className="soft" onClick={() => settle(id)}>
                      Cancel
                    </button>
                  </p>
                )}
              </li>
            ))}
          </ul>
        </div>
      ))}
      {!found.length && <p role="status">No matching commands</p>}
      {asking ? (
        <p className="ask" role="alert">
          All shortcuts go back to their defaults.
          <button
            className="soft"
            onClick={() => {
              saveShortcuts({})
              setProblem(undefined)
              ask(false)
            }}
          >
            Reset all
          </button>
          <button className="soft" onClick={() => ask(false)}>
            Cancel
          </button>
        </p>
      ) : (
        <button className="soft wide" onClick={() => ask(true)}>
          Reset all shortcuts
        </button>
      )}
    </section>
  )
}

export function Settings({ children }: { children?: ReactNode }) {
  return (
    <div className="settings">
      {children}
      <ShortcutSettings />
    </div>
  )
}
