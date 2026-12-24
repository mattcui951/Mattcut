import { useId, useImperativeHandle, useRef, useState, type CSSProperties, type KeyboardEvent, type Ref } from 'react'
import { createPortal } from 'react-dom'
import { Ellipsis } from 'lucide-react'
import { besideAnchor } from './popover'

/** `why` says in the tooltip what stands against a command that is off. */
export type Command = { label: string; keys?: string; off?: boolean; why?: string; run: () => void }
export const tip = ({ label, keys, off, why }: Command) => (off && why ? why : keys ? `${label} (${keys})` : label)
export type ItemMenuHandle = { open: (anchor: Pick<DOMRect, 'left' | 'top' | 'bottom'>) => void }

/** The More button, and the menu it shares with a right-click and the menu key. */
export function ItemMenu({ groups, ref }: { groups: Command[][]; ref: Ref<ItemMenuHandle> }) {
  const id = useId()
  const menu = useRef<HTMLDivElement>(null)
  const [position, setPosition] = useState<CSSProperties>()
  const place = (anchor: Pick<DOMRect, 'left' | 'top' | 'bottom'>) => setPosition(besideAnchor(anchor))

  const focusFirst = () => menu.current?.querySelector<HTMLButtonElement>('button:enabled')?.focus()

  useImperativeHandle(ref, () => ({
    open(anchor) {
      place(anchor)
      menu.current?.showPopover()
      focusFirst()
    },
  }))

  function key(e: KeyboardEvent<HTMLDivElement>) {
    e.stopPropagation()
    if (e.key === 'Tab') menu.current?.hidePopover()
    const entries = [...e.currentTarget.querySelectorAll<HTMLButtonElement>('button:enabled')]
    const now = entries.indexOf(document.activeElement as HTMLButtonElement)
    const next = { ArrowDown: now + 1, ArrowUp: now < 0 ? -1 : now - 1, Home: 0, End: -1 }[e.key]
    if (next === undefined || !entries.length) return
    e.preventDefault()
    entries.at(next % entries.length)!.focus()
  }

  return (
    <>
      <button type="button" popoverTarget={id} aria-haspopup="menu" title="More" onClick={(e) => place(e.currentTarget.getBoundingClientRect())}>
        <Ellipsis />
      </button>
      {createPortal(
        <div
          ref={menu}
          id={id}
          popover="auto"
          className="marker-menu item-menu"
          role="menu"
          aria-label="Selected items"
          style={position}
          onKeyDown={key}
          onContextMenu={(e) => e.preventDefault()}
          onToggle={(e) => {
            if (e.newState === 'open' && !e.currentTarget.contains(document.activeElement)) focusFirst()
          }}
        >
          {groups.map((commands, index) => (
            <div key={index} role="group">
              {commands.map(({ label, keys, off, why, run }) => (
                <button
                  key={label}
                  type="button"
                  role="menuitem"
                  disabled={off}
                  title={off ? why : undefined}
                  onClick={() => {
                    menu.current?.hidePopover()
                    run()
                  }}
                >
                  {label}
                  {keys && <kbd>{keys}</kbd>}
                </button>
              ))}
            </div>
          ))}
        </div>,
        document.body,
      )}
    </>
  )
}
