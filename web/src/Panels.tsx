import { useRef, useState } from 'react'
import {
  AudioLines,
  Layers,
  Type,
  Music,
  Copy,
  ChevronDown,
  ChevronRight,
  Combine,
  Film,
  FolderPlus,
  FolderOpen,
  Image as Picture,
  LockKeyhole,
  LockKeyholeOpen,
  Music2,
  Play,
  Plus,
  RefreshCw,
  ScanLine,
  Shuffle,
  Snowflake,
  SquareSplitHorizontal,
  Trash2,
  Upload,
  Waves,
  X,
} from 'lucide-react'
import { CopyButton } from './CopyButton'
import { clock, seconds, type Project } from './project'
import { angleList, setAngle, setSound, soundOf } from './angles'
import { footage, isCompound, thumbOf } from './compounds'
import { TitlePanel } from './TitlePanel'
import { CanvasFill } from './CanvasFill'
import { AudioPanel } from './AudioPanel'
import { VisualEditor } from './visual'
import { pipDefaults, type Segment } from './model'
import { overlapsLayer } from './editing'
import { TrimButtons, type Trim } from './TrimButtons'
import { tip, type Command } from './ItemMenu'
import { isLocked, mainLocked, tolerance } from './tracks'
import { keyOf } from './shortcuts'

const toolIcons: Record<string, typeof Copy> = {
  'Freeze frame': Snowflake, 'Split at scene changes': ScanLine, Open: Combine, 'Break apart': SquareSplitHorizontal,
}

function TransitionOptions() {
  return (
    <>
      <option value="cut">Hard cut</option>
      <optgroup label="Light and fades">
        <option value="dissolve">Dissolve</option>
        <option value="dip">Dip to black</option>
        <option value="flash">Flash</option>
      </optgroup>
      <optgroup label="Wipes">
        <option value="wipe-left">Wipe left</option>
        <option value="wipe-right">Wipe right</option>
      </optgroup>
    </>
  )
}

const addLabel = (c: Project['clips'][number]) => 'Add ' + c.name + ' to timeline'

export function Library({
  p,
  slots,
  add,
  insert,
  overlay,
  relink,
  remove,
  removeSong,
  report,
}: {
  p: Project
  slots: React.ReactNode
  add: (files: File[]) => void
  insert: (id: string) => void
  overlay: (id: string) => void
  relink: (id: string, file: File) => void
  remove: (id: string) => void
  removeSong: () => void
  report: (message: string) => void
}) {
  const input = useRef<HTMLInputElement>(null),
    folder = useRef<HTMLInputElement>(null),
    audio = useRef<HTMLInputElement>(null)
  const sources = footage(p)
  const pick = (files: FileList | null) => {
    if (files?.length) add(Array.from(files))
  }
  return (
    <aside className="left panel">
      <header className="panelhead">
        <h2>Media</h2>
        <div className="media-import">
          <button
            title="Import a folder of videos and photos"
            aria-label="Import folder"
            onClick={() => folder.current?.click()}
          >
            <FolderOpen size={16} />
          </button>
          <button className="soft" onClick={() => input.current?.click()}>
            <Plus size={15} /> Import
          </button>
        </div>
      </header>
      <input
        type="file"
        hidden
        aria-label="Choose media folder"
        multiple
        ref={(node) => {
          folder.current = node
          node?.setAttribute('webkitdirectory', '')
        }}
        onChange={(e) => {
          const group = Array.from(e.currentTarget.files ?? []).sort((a, b) =>
            a.webkitRelativePath.localeCompare(b.webkitRelativePath, undefined, { numeric: true }),
          )
          if (group.length)
            add(
              group.filter(
                (f) =>
                  !f.webkitRelativePath.split('/').some((part) => part.startsWith('.')) &&
                  (/^(video|image)\//.test(f.type) ||
                    /\.(mov|mkv|mp4|webm|png|jpe?g|webp|avif)$/i.test(f.name)),
              ),
            )
          e.currentTarget.value = ''
        }}
      />
      <input
        type="file"
        hidden
        aria-label="Import footage and music"
        ref={input}
        accept="video/*,audio/*,image/*,.srt,.ass,.lrc,.vtt,.txt,.mattcut"
        multiple
        onChange={(e) => {
          pick(e.target.files)
          e.target.value = ''
        }}
      />
      <input
        type="file"
        hidden
        aria-label="Import soundtrack"
        ref={audio}
        accept="audio/*"
        onChange={(e) => {
          pick(e.target.files)
          e.target.value = ''
        }}
      />
      <div className="library">
        {slots}
        <div className="smallheading">
          Footage <span>{sources.length}</span>
        </div>
        <div className="bin">
          {sources.map((c) => (
            <div
              className="asset"
              key={c.id}
              draggable
              onDragStart={(e) => e.dataTransfer.setData('mattcut', c.id)}
            >
              <button
                className="thumbnail"
                title={addLabel(c)}
                aria-label={addLabel(c)}
                onClick={() => insert(c.id)}
              >
                <img src={c.thumb} draggable={false} alt="" />
                <span className="badge mono">{c.kind === 'video' ? clock(c.duration) : 'Still'}</span>
                <span className="insert">
                  <Plus size={16} />
                </span>
              </button>
              <button
                className="addLayer"
                onClick={() => overlay(c.id)}
                title={'Add overlay · ' + c.name}
                aria-label={'Add overlay · ' + c.name}
              >
                <Layers size={14} />
              </button>
              <CopyButton clip={c} report={report} />
              <button className="mediaremove" onClick={() => remove(c.id)} title={'Remove ' + c.name}>
                <X size={13} />
              </button>
              <div className="filename" title={c.name}>
                {c.kind === 'video' ? <Film /> : <Picture />}
                <span>{c.name}</span>
                <button
                  title={'Relink ' + c.name}
                  aria-label={'Relink ' + c.name}
                  onClick={(e) => (e.currentTarget.nextElementSibling as HTMLInputElement).click()}
                >
                  <RefreshCw size={12} />
                </button>
                <input
                  type="file"
                  hidden
                  aria-label={'Replace source ' + c.name}
                  accept="video/*,image/*"
                  onChange={(e) => {
                    const f = e.target.files?.[0]
                    e.target.value = ''
                    if (f) relink(c.id, f)
                  }}
                />
              </div>
              {c.offline && <small className="unavailable">Still preview · relink video</small>}
            </div>
          ))}
        </div>
        {!sources.length && (
          <button className="dropzone" onClick={() => input.current?.click()}>
            <FolderPlus size={26} />
            Drop footage here <small>or choose videos and photos</small>
          </button>
        )}
        <div className="smallheading musichead">
          Soundtrack{' '}
          <button title="Choose music" onClick={() => audio.current?.click()}>
            <Plus />
          </button>
        </div>
        {p.song ? (
          <div className="song">
            <div className="trackart">
              <AudioLines />
            </div>
            <div className="trackname">
              <strong title={p.song.name}>{p.song.name}</strong>
              <small>
                {clock(p.song.buffer.duration)} ·{' '}
                {p.song.analysis.bpm ? Math.round(p.song.analysis.bpm) + ' BPM' : 'No pulse detected'}
              </small>
            </div>
            <button title="Replace soundtrack" onClick={() => audio.current?.click()}>
              <RefreshCw size={15} />
            </button>
            <button title="Remove soundtrack" onClick={removeSong}>
              <X size={15} />
            </button>
          </div>
        ) : (
          <button className="dropzone" onClick={() => audio.current?.click()}>
            <Music2 />
            Add music <small>MP3, WAV, AAC or M4A</small>
          </button>
        )}
      </div>
      <button className="dropHint" onClick={() => input.current?.click()}>
        <Upload size={14} /> Drop files anywhere
      </button>
    </aside>
  )
}
type EditorProps = {
  /** Shown above the panel while several items are selected. */
  selection: React.ReactNode
  p: Project
  selected?: Segment
  edit: (p: Project) => boolean
  generate: () => void
  lock: () => void
  remove: () => void
  tool: string
  switchTool: (v: string) => void
  time: number
  activeId: string
  select: (id: string) => void
  report: (s: string) => void
  fail: (problems: string[]) => void
  seek: (t: number) => void
  previewCut: (shot: Segment) => void
  change: (patch: Partial<Segment>) => void
  isLayer: boolean
  trim: Trim
  /** Further commands for the shot, under the trim buttons. */
  tools: Command[]
  duplicate: () => void
  move: (n: 1 | -1) => void
}
function TimeField({
  label,
  value,
  max = 86400,
  min = 0,
  commit,
}: {
  label: string
  value: number
  max?: number
  min?: number
  commit: (n: number) => void
}) {
  const [entry, type] = useState<string | null>(null)
  return (
    <label>
      {label}
      <input
        type="number"
        min={min}
        max={max}
        step=".01"
        value={entry ?? Number(value.toFixed(3))}
        onChange={(e) => type(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') e.currentTarget.blur()
          if (e.key === 'Escape') type(null)
        }}
        onBlur={() => {
          if (entry && Number.isFinite(+entry)) commit(Math.max(min, Math.min(max, +entry)))
          type(null)
        }}
      />
    </label>
  )
}
function AngleSelect({ label, p, shot, value, change }: { label: string; p: Project; shot: Segment; value?: string; change: (angle: string) => void }) {
  return (
    <label>
      {label}
      <select value={value} onChange={(e) => change(e.target.value)}>
        {angleList(p, shot).map(({ id, name }, i) => (
          <option key={id} value={id}>
            {i + 1} · {name}
          </option>
        ))}
      </select>
    </label>
  )
}
export function Inspector({
  selection,
  p,
  selected,
  edit,
  generate,
  lock,
  remove,
  tool,
  switchTool,
  time,
  activeId,
  select,
  report,
  fail,
  seek,
  previewCut,
  change,
  isLayer,
  trim,
  tools,
  duplicate,
  move,
}: EditorProps) {
  const [more, expand] = useState(false)
  const analysis = p.song?.analysis,
    source = p.clips.find((c) => c.id === selected?.clipId),
    clip = source?.kind === 'compound' ? { ...source, thumb: thumbOf(p, selected!) } : source
  const opts = (v: Partial<Project['options']>) => edit({ ...p, options: { ...p.options, ...v } })
  // Beat Cut leaves compound clips where they are, like locked shots.
  const count = p.segments.filter((s) => s.locked || isCompound(p, s)).length
  const readOnly = !!selected && isLocked(p, selected)
  // Only a shot that follows another one directly can have a transition.
  const follows = !isLayer && p.segments.some((s) => Math.abs(s.end - (selected?.start ?? 0)) < tolerance)
  return (
    <aside className="right panel">
      <header className="panelhead tabs edit-tabs">
        {(
          [
            ['Clip', Film],
            ['Audio', Music],
            ['Text', Type],
            ['Beat Cut', AudioLines],
          ] as const
        ).map(([key, Icon]) => (
          <button
            key={key}
            className={tool === key ? 'active' : ''}
            onClick={() => switchTool(key)}
            aria-pressed={tool === key}
          >
            <Icon size={16} />
            {key}
          </button>
        ))}
      </header>
      {selection}
      {tool === 'Text' ? (
        <div className="inspector" key="text">
          <TitlePanel {...{ p, time, edit, activeId, select, seek, report, trim }} />
        </div>
      ) : tool === 'Audio' ? (
        <div className="inspector" key="mix">
          <AudioPanel {...{ p, time, selected, edit, activeId, select, report, fail, trim }} />
        </div>
      ) : tool === 'Clip' ? (
        <div className="inspector shotPanel" key={selected?.id || 'none'}>
          {!selected || !clip ? (
            <p className="tip">Import a video or photo, then select it on the timeline to edit.</p>
          ) : (
            <>
              <div className="shotTitle">
                <img src={clip.thumb} alt="" />
                <div>
                  <b title={clip.name}>{clip.name}</b>
                  <small>
                    {clip.kind === 'compound' ? 'Compound clip' : `${isLayer ? 'Overlay' : 'Video'} · ${clip.width} × ${clip.height}`} ·{' '}
                    {seconds(selected.end - selected.start)}
                  </small>
                </div>
                <button title="Duplicate shot" disabled={mainLocked(p) && !isLayer} onClick={duplicate}>
                  <Copy />
                </button>
                <button
                  title={selected.locked ? 'Unlock shot' : 'Lock shot'}
                  onClick={lock}
                >
                  {selected.locked ? <LockKeyhole /> : <LockKeyholeOpen />}
                </button>
              </div>
              {readOnly && <p className="tip">Unlock the item or track to edit it.</p>}
              <fieldset disabled={readOnly}>
                <div className="timeFields">
                  {isLayer && (
                    <TimeField
                      label="At (s)"
                      value={selected.start}
                      commit={(start) => change({ start, end: start + selected.end - selected.start })}
                    />
                  )}
                  {clip.kind !== 'image' && (
                    <TimeField
                      label="Source in"
                      max={clip.duration - 0.01}
                      value={selected.offset}
                      commit={(offset) => change({ offset })}
                    />
                  )}
                  <TimeField
                    label="Length (s)"
                    min={0.06}
                    value={selected.end - selected.start}
                    commit={(duration) => change({ end: selected.start + duration })}
                  />
                  {clip.kind !== 'image' && (
                    <label>
                      Speed
                      <select
                        value={selected.speed ?? 1}
                        onChange={(e) => {
                          const speed = +e.target.value
                          change({
                            speed,
                            end:
                              selected.start +
                              ((selected.end - selected.start) * (selected.speed ?? 1)) / speed,
                          })
                        }}
                      >
                        {[0.25, 0.5, 0.75, 1, 1.25, 1.5, 2, 3, 4, 8].map((n) => (
                          <option key={n} value={n}>
                            {n}×
                          </option>
                        ))}
                      </select>
                    </label>
                  )}
                </div>
                {selected.angle && (
                  <div className="timeFields">
                    <AngleSelect label="Angle" p={p} shot={selected} value={selected.angle} change={(angle) => edit(setAngle(p, selected, angle))} />
                    <AngleSelect label="Sound from" p={p} shot={selected} value={soundOf(p, selected)} change={(angle) => edit(setSound(p, selected, angle))} />
                  </div>
                )}
                <TrimButtons trim={trim} />
                <div className="compactRow">
                  {tools.map((command) => {
                    const { label, off, run } = command
                    const Icon = toolIcons[label]
                    return (
                      <button key={label} type="button" className="soft" title={tip(command)} disabled={off} onClick={run}>
                        <Icon size={14} />
                        {label}
                      </button>
                    )
                  })}
                </div>
                {isLayer && (
                  <div className="compactRow">
                    <button className="soft" onClick={() => move(-1)} disabled={!overlapsLayer(p, selected, -1)}>
                      Send back
                    </button>
                    <button
                      className="soft"
                      onClick={() => move(1)}
                      disabled={!overlapsLayer(p, selected, 1)}
                    >
                      Bring forward
                    </button>
                  </div>
                )}
                <VisualEditor
                  allowBlend={isLayer}
                  clip={clip}
                  ratio={p.ratio}
                  segment={selected}
                  time={time}
                  onSeek={seek}
                  defaults={isLayer ? pipDefaults : undefined}
                  onChange={change}
                />
                {follows && (
                  <div className="timeFields">
                    <label>
                      Transition in
                      <select
                        value={selected.transition ?? ''}
                        onChange={(e) =>
                          change({ transition: (e.target.value || undefined) as Segment['transition'] })
                        }
                      >
                        <option value="">Project default</option>
                        <TransitionOptions />
                      </select>
                    </label>
                    {(selected.transition ?? p.transition) !== 'cut' && (
                      <TimeField
                        label="Duration (s)"
                        value={
                          selected.transitionDuration ??
                          ((selected.transition ?? p.transition) === 'flash' ? 0.14 : 0.21)
                        }
                        min={0.05}
                        max={4}
                        commit={(transitionDuration) => change({ transitionDuration })}
                      />
                    )}
                  </div>
                )}
                {follows && (
                  <button className="soft wide" onClick={() => previewCut(selected)}>
                    <Play size={14} /> Preview transition
                  </button>
                )}
                <button className="soft wide" onClick={remove}>
                  <Trash2 />
                  Remove {isLayer ? 'overlay' : 'shot'}
                </button>
              </fieldset>
            </>
          )}
          <CanvasFill p={p} edit={edit} />
        </div>
      ) : (
        <>
          <div className="inspector">
            <div className="analysis">
              <Waves size={19} />
              <b>{analysis?.bpm ? Math.round(analysis.bpm) + ' BPM' : 'No tempo'}</b>
              <span>{p.beats.length} beats</span>
            </div>
            <div className="label">Cut every</div>
            <div className="interval">
              {([1, 2, 4, 8] as const).map((n) => (
                <button
                  key={n}
                  aria-pressed={p.options.every === n}
                  aria-label={n + (n === 1 ? ' beat' : ' beats')}
                  onClick={() => opts({ every: n })}
                >
                  {n}
                </button>
              ))}
            </div>
            <label>
              Beat selection
              <select
                value={p.emphasis}
                onChange={(e) => edit({ ...p, emphasis: e.target.value as Project['emphasis'] })}
              >
                <option value="all">All beats</option>
                <option value="strong">Strong beats</option>
                <option value="bass" disabled={!analysis?.accents.length}>
                  Bass accents ({analysis?.accents.length ?? 0})
                </option>
                <option value="sections" disabled={!analysis?.sections.length}>
                  Energy changes ({analysis?.sections.length ?? 0})
                </option>
              </select>
            </label>
            <label>
              Transition
              <select
                value={p.transition}
                onChange={(e) => edit({ ...p, transition: e.target.value as Project['transition'] })}
              >
                <TransitionOptions />
              </select>
            </label>
            <div className="switchrow">
              Beat zoom
              <button
                className="switch"
                role="switch"
                aria-checked={p.zoom}
                aria-label="Beat zoom"
                onClick={() => edit({ ...p, zoom: !p.zoom })}
              >
                <span />
              </button>
            </div>
            <button className="advanced" aria-expanded={more} onClick={() => expand(!more)}>
              {more ? <ChevronDown /> : <ChevronRight />}Shot length{' '}
              <small>
                {p.options.minDuration} - {p.options.maxDuration}s
              </small>
            </button>
            {more && (
              <div className="lengths">
                {(['minDuration', 'maxDuration'] as const).map((key, i) => (
                  <label key={key}>
                    {i ? 'Maximum' : 'Minimum'}
                    <select value={p.options[key]} onChange={(e) => opts({ [key]: +e.target.value })}>
                      {[0.1, 0.2, 0.5, 1, 2, 3, 4, 6, 8, 12, 16, 30, 60].map((v) => (
                        <option
                          key={v}
                          value={v}
                          disabled={i ? v < p.options.minDuration : v > p.options.maxDuration}
                        >
                          {v}s
                        </option>
                      ))}
                    </select>
                  </label>
                ))}
              </div>
            )}
            {!analysis ? (
              <p className="tip">Add a soundtrack to cut automatically.</p>
            ) : !p.beats.length ? (
              <p className="tip">No steady beat found.{keyOf('beat') && ` Use ${keyOf('beat')} to mark beats while listening.`}</p>
            ) : count > 0 ? (
              <p className="tip">
                {count} locked {count === 1 ? 'shot stays' : 'shots stay'} in place.
              </p>
            ) : null}
          </div>
          <div className="generate">
            <small>Replaces unlocked video cuts with a new arrangement.</small>
            <button
              className="primary"
              onClick={generate}
              disabled={
                mainLocked(p) ||
                !footage(p).length ||
                !p.song ||
                !p.beats.length ||
                (count === p.segments.length && count > 0)
              }
            >
              <Shuffle size={17} />
              {p.segments.length ? 'Recut to beat' : 'Cut to beat'}
            </button>
          </div>
        </>
      )}
    </aside>
  )
}
