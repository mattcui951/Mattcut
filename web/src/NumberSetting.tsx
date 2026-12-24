import { fits, type stillLimits } from './new-project'

/** A number inside limits. It counts when the field is left; anything else goes back. */
export function NumberSetting({ label, value, limits, change }: { label: string; value: number; limits: typeof stillLimits; change: (value: number) => void }) {
  return (
    <label>
      {label}
      <input
        type="number"
        {...limits}
        key={value}
        defaultValue={value}
        onKeyDown={(e) => {
          if (e.key === 'Enter') e.currentTarget.blur()
        }}
        onBlur={(e) => {
          const next = e.currentTarget.valueAsNumber
          if (!fits(next, limits)) e.currentTarget.value = String(value)
          else if (next !== value) change(next)
        }}
      />
    </label>
  )
}
