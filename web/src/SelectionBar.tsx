import { AudioLines, ClipboardCopy, ClipboardPaste, Combine, Eye, EyeOff, Grid2x2, Group, LockKeyhole, LockKeyholeOpen, Trash2, Copy, Ungroup } from 'lucide-react'
import { tip, type Command } from './ItemMenu'

const icons: Record<string, typeof Copy> = {
  Group, Ungroup, 'Make compound clip': Combine, 'Make multicamera clip': Grid2x2, Disable: EyeOff, Enable: Eye, Lock: LockKeyhole, Unlock: LockKeyholeOpen, Duplicate: Copy, Delete: Trash2,
  'Copy attributes': ClipboardCopy, 'Paste attributes': ClipboardPaste, 'Sync by sound': AudioLines,
}

/** What can be done with several selected items at once. The panel below it edits the primary item. */
export function SelectionBar({ count, commands }: { count: number; commands: Command[] }) {
  return (
    <section className="selection" aria-label="Selected items">
      <b>{count} items selected</b>
      <div>
        {commands.map((command) => {
          const { label, off, run } = command
          const Icon = icons[label]
          return (
            <button key={label} className="soft" title={tip(command)} disabled={off} onClick={run}>
              {Icon && <Icon size={14} />}
              {label}
            </button>
          )
        })}
      </div>
    </section>
  )
}
