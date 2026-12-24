import { useLayoutEffect, useRef, useState } from 'react'
import { X } from 'lucide-react'
import { attributeGroups, type AttributeGroup } from './clipboard'

/** Asks which attributes of the copied item go to the selected ones. */
export function AttributesDialog({ groups, apply, close }: { groups: AttributeGroup[]; apply: (groups: AttributeGroup[]) => void; close: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [chosen, choose] = useState<AttributeGroup[]>(() => groups.filter((group) => group !== 'speed'))
  useLayoutEffect(() => dialog.current!.showModal(), [])
  return (
    <dialog className="modal batch" ref={dialog} aria-label="Paste attributes" onKeyDown={(e) => e.stopPropagation()} onClose={close}>
      <form
        method="dialog"
        onSubmit={() => apply(chosen)}
      >
        <header>
          <h2>Paste attributes</h2>
          <button type="button" title="Close" onClick={() => dialog.current!.close()}>
            <X />
          </button>
        </header>
        <div className="attribute-list">
          {groups.map((group) => (
            <label key={group}>
              <input
                type="checkbox"
                checked={chosen.includes(group)}
                onChange={(e) => choose(e.target.checked ? groups.filter((other) => other === group || chosen.includes(other)) : chosen.filter((other) => other !== group))}
              />
              {attributeGroups[group]}
            </label>
          ))}
        </div>
        <button className="primary wide" disabled={!chosen.length}>
          Apply
        </button>
      </form>
    </dialog>
  )
}
