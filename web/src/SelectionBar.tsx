import { AudioLines, ClipboardCopy, ClipboardPaste, Eye, EyeOff, Group, LockKeyhole, LockKeyholeOpen, Trash2, Copy, Ungroup } from 'lucide-react'
import type { Command } from './ItemMenu'

const icons: Record<string, typeof Copy> = {
  Group, Ungroup, Disable: EyeOff, Enable: Eye, Lock: LockKeyhole, Unlock: LockKeyholeOpen, Duplicate: Copy, Delete: Trash2,
  'Copy attributes': ClipboardCopy, 'Paste attributes': ClipboardPaste, 'Sync by sound': AudioLines,
}

/** What can be done with several selected items at once. The panel below it edits the primary item. */
export function SelectionBar({ count, commands }: { count: number; commands: Command[] }) {
  return (
    <section className="selection" aria-label="Selected items">
      <b>{count} items selected</b>
      <div>
        {commands.map(({ label, keys, off, run }) => {
          const Icon = icons[label]
          return (
            <button key={label} className="soft" title={keys ? `${label} (${keys})` : label} disabled={off} onClick={run}>
              {Icon && <Icon size={14} />}
              {label}
            </button>
          )
        })}
      </div>
    </section>
  )
}
