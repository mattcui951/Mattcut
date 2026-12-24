import { canChooseOutput, type OutputDevice } from './output-device'

type Props = { scrub: boolean; setScrub: (on: boolean) => void; output: OutputDevice }

export function PlaybackSettings({ scrub, setScrub, output }: Props) {
  const { chosen, devices, hidden, choose, showNames } = output
  const list = chosen && !devices.some(({ id }) => id === chosen.id) ? [chosen, ...devices] : devices
  return (
    <section aria-label="Playback">
      <h3>Playback</h3>
      <label className="check">
        <input type="checkbox" checked={scrub} onChange={(e) => setScrub(e.target.checked)} />
        Sound while scrubbing
      </label>
      <label>
        Output device
        <select
          value={canChooseOutput ? (chosen?.id ?? '') : ''}
          disabled={!canChooseOutput}
          onChange={(e) => choose(list.find(({ id }) => id === e.target.value))}
        >
          <option value="">System default</option>
          {canChooseOutput &&
            list.map(({ id, name }) => (
              <option key={id} value={id}>
                {name}
              </option>
            ))}
        </select>
      </label>
      {!canChooseOutput && <p>This browser always uses the system's output device.</p>}
      {canChooseOutput && hidden && (
        <button className="soft wide" onClick={() => void showNames()}>
          Show device names
        </button>
      )}
    </section>
  )
}
