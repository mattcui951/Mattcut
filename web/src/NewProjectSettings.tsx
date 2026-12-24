import { useState } from 'react'
import { followTypes } from './LinkMenu'
import { exportDimensions, resolutions, type Resolution } from './model'
import { defaultsOf, frameRates, jumpLimits, newProjectDefaults, ratios, saveDefaults, startingDefaults, stillLimits, type Defaults } from './new-project'
import { NumberSetting } from './NumberSetting'
import type { Project } from './project'

/** What a new project starts with. The open project does not change. */
export function NewProjectSettings({ open }: { open: Project }) {
  const [value, set] = useState(newProjectDefaults)
  const change = (part: Partial<Defaults>) => {
    const next = { ...value, ...part }
    saveDefaults(next)
    set(next)
  }
  return (
    <section aria-label="New projects">
      <h3>New projects</h3>
      <div className="fields">
        <label>
          Aspect ratio
          <select value={value.ratio} onChange={(e) => change({ ratio: e.target.value as Defaults['ratio'] })}>
            {ratios.map((ratio) => (
              <option key={ratio}>{ratio}</option>
            ))}
          </select>
        </label>
        <label>
          Canvas resolution
          <select value={value.resolution} onChange={(e) => change({ resolution: Number(e.target.value) as Resolution })}>
            {resolutions.map((size) => {
              const { width, height } = exportDimensions(value.ratio, size)
              return (
                <option key={size} value={size}>
                  {width} × {height}
                </option>
              )
            })}
          </select>
        </label>
        <label>
          Timeline frame rate
          <select value={value.fps} onChange={(e) => change({ fps: Number(e.target.value) })}>
            {frameRates.map((rate) => (
              <option key={rate} value={rate}>
                {rate} fps
              </option>
            ))}
          </select>
        </label>
        <NumberSetting label="Still duration (s)" value={value.stillSeconds} limits={stillLimits} change={(stillSeconds) => change({ stillSeconds })} />
        <NumberSetting label="Frame jump" value={value.frameStep} limits={jumpLimits} change={(frameStep) => change({ frameStep })} />
      </div>
      <label className="check">
        <input type="checkbox" checked={value.magnet} onChange={(e) => change({ magnet: e.target.checked })} />
        Main track magnet
      </label>
      <fieldset>
        <legend>Move with the main track</legend>
        {followTypes.map(([key, label]) => (
          <label key={key} className="check">
            <input type="checkbox" checked={value.follow[key]} onChange={(e) => change({ follow: { ...value.follow, [key]: e.target.checked } })} />
            {label}
          </label>
        ))}
      </fieldset>
      <div className="filetools">
        <button className="soft" onClick={() => change(defaultsOf(open))}>
          Use the open project's settings
        </button>
        <button className="soft" onClick={() => change(startingDefaults)}>
          Reset
        </button>
      </div>
    </section>
  )
}
