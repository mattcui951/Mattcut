import { useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type CSSProperties } from 'react'
import { isDesktop, privateSite, releasePage, signOut, subscribeUpdates, updateReady } from './updates'
import {
  ArrowUpRight,
  Check,
  ChevronDown,
  CircleHelp,
  Download,
  Expand,
  FolderOpen,
  Grid2x2,
  HardDrive,
  LoaderCircle,
  Pause,
  Play,
  Plus,
  Redo2,
  SkipBack,
  SkipForward,
  Undo2,
  Volume2,
  VolumeX,
  X,
  FileVideo,
  Settings as Gear,
  Clapperboard,
  Copy,
  Save,
  FolderOpen as OpenFile,
} from 'lucide-react'
import { Placement, pipDefaults } from './visual'
import { readCaptions } from './caption-files'
import { ExportPanel } from './ExportPanel'
import { LinkedMedia } from './LinkedMedia'
import { Capture } from './Capture'
import { useDraftFolder } from './DraftFolder'
import { followMain, timed, assertEditable, patchShot, stepLayer } from './editing'
import { AngleGrid } from './AngleGrid'
import { angleList, applySwitches, hasMulticam, multicamAt, setAngle, type Switch } from './angles'
import { anglesOf, breakApart, canMulticam, followCompound, footage, isCompound, leaveCompound, makeCompound, makeMulticam, openCompound, opened, openToDo } from './compounds'
import { copyItems, duplicateItems, pasteAttributes, pasteItems, sharedGroups, type AttributeGroup, type Copied } from './clipboard'
import { AttributesDialog } from './AttributesDialog'
import { ScenesDialog } from './ScenesDialog'
import { splitAtScenes } from './scenes'
import { placeSynced, sounding, syncing, type Sounding } from './sync'
import { SyncDialog } from './SyncDialog'
import { MulticamDialog } from './MulticamDialog'
import { downloadBlob, newerVersion, packageProject, unpackProject } from './portable'
import { Timeline } from './Timeline'
import { adjacentMarker, markerNear } from './markers'
import { Templates, Slots } from './TemplatePicker'
import { templateSlots } from './templates'
import { currentSequence, switchSequence, withSequenceTime, usesClipInOtherSequence } from './sequences'
import { canSplit, nudgeItems, splitItem, splitItems, stepItems, swapShots, trimTo, underPlayhead } from './items'
import type { Trim } from './TrimButtons'
import type { EditMain } from './dragging'
import { Inspector, Library } from './Panels'
import {
  atTime,
  blank,
  clamp,
  clock,
  demo,
  loadMedia,
  loadSong,
  projects,
  recut,
  removeExpired,
  restore,
  saveProject,
  uid,
  type Project,
  type Media,
} from './project'
import { allKeysOf, commandAt, currentShortcuts, hint, keyOf, shortcuts, useShortcuts, type CommandId } from './shortcuts'
import { Settings } from './Settings'
import { PlaybackSettings } from './PlaybackSettings'
import { PerformanceSettings } from './PerformanceSettings'
import { useOutputDevice } from './output-device'
import { NewProjectSettings } from './NewProjectSettings'
import { NumberSetting } from './NumberSetting'
import { frameRates, jumpLimits, newProject, ratios, stillLimits } from './new-project'
import { LayoutMenu, useLayout } from './LayoutMenu'
import { isMac } from './popover'
import { useGuides } from './guides'
import { usePlayer } from './player'
import { freeze, freezeName, sourceTime, videoUnder } from './freeze'
import { readFrame } from './export-client'
import { usePreviewZoom, zoomChoices, zoomLabel } from './preview-zoom'
import { useStoredChoice } from './choice'
import { ItemMenu, type Command, type ItemMenuHandle } from './ItemMenu'
import {
  allItems, groupItems, isShot, isText, removeItems, selectAll, toggleItems, ungroupItems, wholeGroups, type AnyItem,
} from './selection'
import { SelectionBar } from './SelectionBar'
import { ImportProblems } from './ImportProblems'
import { importMedia, whyNot } from './import-problems'
import { ProjectList } from './ProjectList'
import { canHide, canMute } from './TrackLabel'
import { isLocked, mainLocked, patchTrack, protect, settle, tolerance } from './tracks'
import { cacheState } from './cache'
import { makeCopies, useCopies, withoutCopy } from './copies'
import { renderParts, useParts } from './parts'
import { SmoothPlayback } from './SmoothPlayback'
import { previewDimensions, previewQualities, type PreviewQuality } from './render'

import { exportDimensions, resolutions, type Resolution, type Segment } from './model'

const offlineMedia = 'Video unavailable here. Relink it in Media or try Chrome. Only a still preview is shown.'
const clickKey = isMac ? '⌘' : 'Ctrl'

function append(current: Project, clips: Media[]) {
  let t = current.segments.at(-1)?.end ?? 0
  const added = clips.map((c) => {
    const duration = c.kind === 'image' ? (current.stillSeconds ?? c.duration) : c.duration
    const s = { id: uid(), clipId: c.id, start: t, end: t + duration, locked: false, offset: 0 }
    t = s.end
    return s
  })
  return { ...current, segments: [...current.segments, ...added], duration: t }
}

export default function App() {
  const newVersion = useSyncExternalStore(subscribeUpdates, updateReady)
  useShortcuts()
  const [p, set] = useState<Project>(blank),
    [ready, init] = useState(false),
    // Selected items in the order they were selected. The last one is the primary item, which the panels edit.
    [ids, setIds] = useState<string[]>([]),
    [tool, setTool] = useState('Clip'),
    [blade, setBlade] = useState(false)
  const draftFolder = useDraftFolder(p, ready)
  const [clipboard, setClipboard] = useState<Copied | null>(null)
  /** The item whose attributes were copied, and the groups to choose from while the dialog is open. */
  const [attributes, setAttributes] = useState<AnyItem | null>(null)
  const [offered, offer] = useState<AttributeGroup[] | null>(null)
  const itemMenu = useRef<ItemMenuHandle>(null)
  const cursors = useRef(new WeakMap<Project, { time: number; ids: string[] }>())
  const gesture = useRef<'idle' | 'start' | 'moving'>('idle')
  const openFile = useRef<HTMLInputElement>(null)

  const [busy, wait] = useState('Opening your studio…'),
    [msg, say] = useState(''),
    [saved, status] = useState('Local project')
  const [modal, open] = useState<'export' | 'files' | 'help' | 'settings' | ''>('')
  const [recent, list] = useState<Awaited<ReturnType<typeof projects>>>([])
  const [drag, dragging] = useState(false),
    [mobile, tab] = useState('preview')
  const past = useRef<Project[]>([]),
    future = useRef<Project[]>([]),
    abort = useRef<AbortController | null>(null)
  const [layout, chooseLayout] = useLayout()
  const [hovering, setHovering] = useStoredChoice<'on' | 'off'>('mattcut-hover-preview', { on: '', off: '' }, 'off')
  const [quality, setQuality] = useStoredChoice<PreviewQuality>('mattcut-preview-quality', previewQualities, 'auto')
  const [scrubSound, setScrubSound] = useStoredChoice<'on' | 'off'>('mattcut-scrub-sound', { on: '', off: '' }, 'off')
  const output = useOutputDevice((message) => say(message))
  const copies = useCopies(p, say)
  const [angleView, setAngleView] = useStoredChoice<'on' | 'off'>('mattcut-angles', { on: '', off: '' }, 'off')
  /** Switches of the angle during playback. They become cuts when it stops. */
  const [switches, setSwitches] = useState<Switch[]>([])
  /** The project as it plays. The angle of a switch goes on until the next one. */
  const live = useMemo(() => (switches.length ? applySwitches(p, switches, Infinity) : p), [p, switches])
  const playhead = useRef(0)
  useParts(live, playhead)
  const { canvas, showAngles, backward, play, reverse, stop, seek, scrub, peek, time, playing, mute, toggleMute, problem } = usePlayer(live, quality, output, error)
  playhead.current = time
  const played = useRef(0)
  if (playing) played.current = time
  const items = useMemo(() => new Map(allItems(p).map((item) => [item.id, item])), [p.segments, p.overlays, p.texts, p.audio])
  const view = usePreviewZoom(p.id)
  const chosen = useMemo(() => ids.filter((id) => items.has(id)), [ids, items])
  const primary = items.get(chosen.at(-1) ?? '')
  // With nothing else selected the shot under the playhead is the one to edit.
  const selected = primary && isShot(primary) ? primary : atTime(p.segments, time)
  const activeId = primary && !isShot(primary) ? primary.id : ''
  const targets = chosen.length ? chosen : selected ? [selected.id] : []
  const isLayer = !!selected?.track
  const selectedClip = p.clips.find((c) => c.id === selected?.clipId)
  const visible = !!(p.segments.length || p.overlays?.length || p.texts?.length)
  const fps = p.fps ?? 30
  const withCuts = (project: Project) => (switches.length ? applySwitches(project, switches, Math.round(played.current * fps) / fps) : project)
  const multicam = useMemo(() => hasMulticam(p), [p])
  const shownAngles = angleView === 'on' ? multicamAt(live, selected, time) : undefined
  const cameras = useMemo(() => (shownAngles ? angleList(p, shownAngles) : []), [p, shownAngles?.clipId])
  function safe(fn: () => void) {
    try {
      fn()
    } catch (e) {
      error(e)
    }
  }
  function switchTool(next: string) {
    setTool(next)
    if (activeId) setIds([])
  }
  function showPanel(item: AnyItem | undefined) {
    if (!item) return
    if (!isShot(item)) setTool(isText(item) ? 'Text' : 'Audio')
    else if (item.track || tool === 'Text' || activeId) setTool('Clip')
  }
  /** Selects items together with their groups, and shows the panel of the last one. */
  function choose(next: string[]) {
    setIds(wholeGroups(p, next))
    showPanel(items.get(next.at(-1) ?? ''))
  }
  const select = (id: string) => choose(id ? [id] : [])
  /** Moves the playhead. A single shot of the main track gives way to the one at the new time. */
  const jump = (t: number, move = seek) => {
    const next = clamp(t, 0, p.duration)
    if (chosen.length === 1 && primary && isShot(primary) && !primary.track)
      setIds([atTime(p.segments, next)?.id ?? ''])
    move(next)
  }
  /** Dragging the playhead and stepping by frames can be heard. */
  const hear = (t: number) => jump(t, scrubSound === 'on' ? (at) => void scrub(at).catch(() => {}) : seek)
  // Drafts that were saved at least once since the page was opened.
  const stored = useRef(new Set<string>())
  const changed = useRef(0),
    keyboardFocus = useRef(false)
  /** Every edit goes through here. Returns false when it would change something locked. */
  function edit(n: Project, t = time, removed = 0): boolean {
    if (n === p) return true
    if (currentSequence(n).id !== currentSequence(p).id) {
      gesture.current = 'idle'
      setIds([])
      setTool('Clip')
    } else {
      try {
        protect(p, n)
        const followed = followCompound(p, timed(settle(p, n)))
        n = followed.project
        removed += followed.removed
      } catch (e) {
        error(e)
        return false
      }
    }
    n = timed(n)
    seek(Math.min(t, n.duration))
    // An edit during playback ends it. The switches until then are a step of their own.
    const cuts = playing && switches.length ? [withCuts(p)] : []
    if (cuts.length) {
      const { activeSequence } = n, own = currentSequence(p).id
      n = own === currentSequence(n).id ? withCuts(n) : { ...switchSequence(withCuts(switchSequence(n, own, t)), currentSequence(n).id, time), activeSequence }
      setSwitches([])
    }
    if (gesture.current !== 'moving') {
      cursors.current.set(p, { time, ids })
      past.current = [...past.current, p, ...cuts].slice(-40)
    }
    if (gesture.current === 'start') gesture.current = 'moving'
    future.current = []
    set(n)
    if (removed) say(`Removed ${removed} linked ${removed === 1 ? 'item' : 'items'}.`)
    return true
  }
  const editMain: EditMain = (n, t, own, trimmed) => {
    const { project, removed } = followMain(p, n, own, trimmed)
    return edit(project, t, removed)
  }
  function history(undo: boolean) {
    if (playing && switches.length) {
      // Taking back switches that are not cuts yet. Redo makes them.
      if (undo) future.current = [withCuts(p)]
      setSwitches([])
      stop()
      return
    }
    const source = undo ? past : future,
      dest = undo ? future : past
    const next = source.current.pop()
    if (!next) return
    if (currentSequence(next).id !== currentSequence(p).id) {
      gesture.current = 'idle'
      setTool('Clip')
    }
    cursors.current.set(p, { time, ids })
    dest.current.push(p)
    const cursor = cursors.current.get(next)
    seek(Math.min(cursor?.time ?? time, next.duration))
    // Renaming is not an edit, so undo and redo keep the current name.
    set({ ...next, name: p.name })
    const chosen = cursor?.ids ?? []
    setIds(chosen)
    showPanel(allItems(next).find((item) => item.id === chosen.at(-1)))
  }
  function project(n: Project) {
    n = opened(n)
    seek(currentSequence(n).playhead)
    past.current = []
    future.current = []
    set(n)
    setIds([])
    setTool('Clip')
    setClipboard(null)
    setAttributes(null)
    say(
      n.clips.some((c) => c.offline)
        ? offlineMedia
        : '',
    )
    init(true)
    open('')
    tab('preview')
  }
  function error(e: unknown) {
    say(e instanceof Error ? e.message : 'Could not complete this action.')
  }
  async function run(name: string, fn: () => Promise<void>) {
    stop()
    wait(name)
    try {
      await fn()
    } catch (e) {
      error(e)
    } finally {
      wait('')
    }
  }
  useEffect(() => {
    if (playing || !switches.length) return
    setSwitches([])
    edit(withCuts(p))
  }, [playing])
  function chooseAngle(angle: string | undefined, cut = false) {
    const shot = shownAngles
    if (!shot || !angle) return
    safe(() => {
      if (playing && !backward) {
        const at = Math.max(shot.start, Math.round(time * fps) / fps), { clipId, track } = shot
        const next = [...switches.filter((one) => one.time < at), { time: at, clipId, track, angle }]
        protect(p, applySwitches(p, next, Infinity))
        setSwitches(next)
      } else if (shot.angle !== angle) {
        const { project, right } = cut && time > shot.start + tolerance ? splitItem(p, shot, time) : { project: p, right: shot }
        edit(setAngle(project, right, angle))
      }
    })
  }
  useEffect(() => {
    void run('Opening your studio…', async () => {
      try {
        const last = await latestDraft().catch(() => undefined)
        project(last ? await restore(last.id) : await demo())
      } catch (e) {
        project(newProject())
        say(
          e instanceof Error && e.message === newerVersion
            ? newerVersion
            : 'Could not load the last edit. Import media or reopen a saved project.',
        )
      }
    })
    void removeExpired().catch(() => {})
  }, [])
  const latestDraft = async () => (await projects()).find(({ original, deleted }) => !original && !deleted)
  /** After the open project was deleted. The dialog stays open. */
  async function leaveDeleted() {
    try {
      const last = await latestDraft(), next = last ? await restore(last.id) : newProject()
      // The list is read right after this, and has to find the new project.
      if (!last) await saveProject(next)
      project(next)
    } catch (e) {
      project(newProject())
      error(e)
    }
    open('files')
  }
  useEffect(() => {
    if (!msg) return
    const timer = setTimeout(() => say(''), 5200)
    return () => clearTimeout(timer)
  }, [msg])
  useLayoutEffect(() => {
    if (!ready) return
    const rev = ++changed.current
    status('Saving…')
    saveProject(withSequenceTime(p, time)).then(
      () => {
        stored.current.add(p.id)
        if (rev === changed.current) status('Saved locally')
      },
      (e) => {
        if (rev === changed.current) status('Unsaved · check storage')
        const full = e instanceof DOMException && e.name === 'QuotaExceededError'
        if (full && p.upgradedFrom && !stored.current.has(p.id))
          say(
            'There is not enough free space to keep the original of this project. Your changes are not saved. Free some space, or save the project as a file.',
          )
      },
    )
  }, [p, ready])
  useEffect(() => {
    if (!ready || playing || !p.otherSequences?.length) return
    const timer = setTimeout(
      () => void saveProject(withSequenceTime(p, time)).catch(() => status('Unsaved · check storage')),
      350,
    )
    return () => clearTimeout(timer)
  }, [p, ready, time, playing])
  useEffect(() => {
    if (!ready) return
    const live = new Set([p, ...past.current, ...future.current].flatMap((x) => x.clips.map((c) => c.url)))
    for (const url of retained.current)
      if (url.startsWith('blob:') && !live.has(url)) URL.revokeObjectURL(url)
    retained.current = live
  }, [p, ready])
  const retained = useRef(new Set<string>())
  useEffect(() => {
    const finish = () => {
      gesture.current = 'idle'
    }
    window.addEventListener('pointerup', finish, true)
    window.addEventListener('pointercancel', finish, true)
    window.addEventListener('keyup', finish)
    window.addEventListener('blur', finish)
    return () => {
      window.removeEventListener('keyup', finish)
      window.removeEventListener('blur', finish)
      window.removeEventListener('pointerup', finish, true)
      window.removeEventListener('pointercancel', finish, true)
    }
  }, [])
  function replaceDemo() {
    return (
      p.clips.length > 0 &&
      p.clips.every((c) => !c.file && !c.linked) &&
      !mainLocked(p) &&
      !p.overlays?.length &&
      !p.otherSequences?.length &&
      !templateSlots(p).length &&
      !p.segments.some((s) => s.locked || s.visual || s.speed || s.visualKeyframes?.length)
    )
  }
  function addLinked(items: Media[]) {
    if (!items.length) return
    const base = replaceDemo()
      ? {
          ...p,
          name: 'My edit',
          clips: [],
          segments: [],
          duration: 0,
          song: p.song?.file ? p.song : null,
          beats: p.song?.file ? p.beats : [],
        }
      : p
    const next = { ...base, clips: [...base.clips, ...items] }
    if (!edit(mainLocked(p) ? next : append(next, items))) return
    setTool('Clip')
    setIds([])
  }
  async function add(files: File[]) {
    if (busy || modal) return
    if (!files.length) {
      say('No supported videos or photos in this folder.')
      return
    }
    const packaged = files.find((f) => /\.mattcut$/i.test(f.name))
    if (packaged) {
      await run('Opening project…', async () => project(await unpackProject(packaged)))
      return
    }
    const subtitles = files.filter((f) => /\.(srt|ass|lrc|txt|vtt)$/i.test(f.name))
    files = files.filter((f) => !subtitles.includes(f))
    const music = files.filter(
      (f) => f.type.startsWith('audio/') || /\.(wav|mp3|m4a|aac|flac|ogg)$/i.test(f.name),
    )
    await run(music.length ? 'Detecting beats…' : 'Reading footage…', async () => {
      const loaded: Media[] = [],
        bad: string[] = []
      for (const f of files.filter((f) => !music.includes(f))) {
        const { media, problem } = await importMedia(f)
        if (media) loaded.push(media)
        if (problem) bad.push(problem)
      }
      let song = p.song
      if (music.length) {
        try {
          song = await loadSong(music[0])
        } catch {
          bad.push(await whyNot(music[0], 'sound'))
        }
      }
      const cues = []
      for (const sub of subtitles) {
        try {
          cues.push(...(await readCaptions(sub)))
        } catch {
          bad.push(`${sub.name} is ${sub.size ? 'damaged or incomplete' : 'empty'}.`)
        }
      }
      setProblems(bad)
      if (!loaded.length && song === p.song && !cues.length) return
      const sample = loaded.length > 0 && replaceDemo()
      const clips = sample ? loaded : [...p.clips, ...loaded]
      const replaced = song !== p.song
      if (sample && !song?.file) song = null
      let next: Project = {
        ...p,
        clips,
        song,
        beats: song ? (replaced ? song.analysis.beats : p.beats) : [],
        musicMix: replaced ? undefined : p.musicMix,
        texts: [...(p.texts ?? []), ...cues],
        emphasis: replaced ? 'all' : p.emphasis,
        name: sample ? 'My edit' : p.name,
      }
      if (sample) next = { ...next, segments: [], overlays: [], duration: 0 }
      if (!mainLocked(p)) next = append(next, loaded)
      if (!edit(next, loaded.length ? 0 : time)) return
      setIds(cues.length ? [cues[0].id] : [])
      setTool(cues.length ? 'Text' : replaced ? 'Beat Cut' : 'Clip')
      const notices = [
        music.length > 1 ? 'Only the first song was used. Add more tracks from Audio.' : '',
        sample ? 'Sample footage replaced. Undo to restore.' : '',
        loaded.length && mainLocked(p) ? 'Video track locked. Footage added to Media.' : '',
        replaced && !next.beats.length
          ? 'No beats found.' + (keyOf('beat') ? ` Use ${keyOf('beat')} to mark beats.` : '')
          : replaced
            ? 'Choose Cut to beat to sync footage.'
            : '',
      ]
      say(notices.filter(Boolean).join(' ') || 'Media imported')
    })
  }
  function change(patch: Partial<Segment>) {
    if (selected)
      safe(() => {
        const next = patchShot(p, selected, patch)
        const v = [...next.segments, ...(next.overlays ?? [])].find((s) => s.id === selected.id)!
        editMain(next, clamp(time, v.start, v.end - 0.001))
      })
  }
  const lock = (ids = targets) => edit(toggleItems(p, ids, 'locked'))
  function split() {
    if (!targets.length) return
    safe(() => {
      const { project, rights } = splitItems(p, targets, time)
      if (edit(project)) setIds(targets.map((id) => rights.get(id) ?? id))
    })
  }
  /** Cuts one item, or everything that is not locked. */
  function cut(at: number, id?: string) {
    if (id && !canSplit(items.get(id)!, at)) return
    safe(() => edit(splitItems(p, id ? [id] : underPlayhead(p, at), at).project))
  }
  const trim: Trim = (edge, ripple) => {
    const item = primary ?? selected
    if (!item) return
    // The playhead stays on what is left of the item.
    const back = edge === 'start' && (ripple || (p.magnet && !item.track))
    safe(() =>
      editMain(
        trimTo(p, item, edge, time, ripple), back ? item.start : edge === 'end' ? time - 0.001 : time,
        [item.id], edge === 'start' ? item.id : undefined,
      ),
    )
  }
  function remove(ids = targets) {
    if (!ids.length) return
    safe(() => {
      if (editMain(removeItems(p, ids), time, ids)) setIds([])
    })
  }
  function removeSource(clipId: string) {
    if (usesClipInOtherSequence(p, clipId)) {
      say('This source is still in use on another timeline.')
      return
    }
    safe(() => {
      const used = [...p.segments, ...(p.overlays ?? [])].filter((s) => s.clipId === clipId).map(({ id }) => id)
      const next = removeItems(p, used)
      if (editMain({ ...next, clips: p.clips.filter((c) => c.id !== clipId) }, time, used)) setIds([])
    })
  }
  function copy(cut = false) {
    if (!some.length) return
    setClipboard(copyItems(p, targets))
    if (cut) remove()
    else say(some.length > 1 ? some.length + ' items copied' : isShot(some[0]) ? 'Shot copied' : 'Item copied')
  }
  function paste(direct = false) {
    if (direct ? !some.length : !clipboard) {
      if (!direct) say('Copy a shot first.')
      return
    }
    safe(() => {
      const after = primary && isShot(primary) && !primary.track ? primary : atTime(p.segments, time)
      const pasted = direct ? duplicateItems(p, targets, time) : pasteItems(p, clipboard!, { after, time })
      if (!editMain(pasted.project, pasted.start)) return
      setIds(pasted.ids)
      showPanel(allItems(pasted.project).find(({ id }) => id === pasted.ids.at(-1)))
    })
  }
  function copyAttributes() {
    if (!some.length) return
    setAttributes(some.at(-1)!)
    say('Attributes copied')
  }
  function insert(clipId: string) {
    safe(() => {
      assertEditable(p)
      const next = append(p, [p.clips.find((c) => c.id === clipId)!])
      const added = next.segments.at(-1)!
      if (!edit(next, added.start)) return
      setIds([added.id])
      setTool('Clip')
    })
  }
  function overlay(clipId: string) {
    const c = p.clips.find((c) => c.id === clipId)!
    const start = time >= p.duration ? 0 : time
    const duration = c.kind === 'image' ? (p.stillSeconds ?? c.duration) : c.duration
    const item = {
      id: uid(),
      clipId,
      start,
      end: start + Math.min(duration, p.duration - start || duration),
      visual: { ...pipDefaults },
      offset: 0,
      locked: false,
    }
    if (!edit({ ...p, overlays: [...(p.overlays ?? []), item] }, start)) return
    setIds([item.id])
    setTool('Clip')
    tab('preview')
  }
  function replace(target: string, clipId: string) {
    const seg = p.segments.find((s) => s.id === target)
    if (seg && isCompound(p, seg)) say(openToDo)
    else if (seg && p.clips.some((c) => c.id === clipId))
      safe(() => {
        if (edit(patchShot(p, seg, { clipId, offset: 0 }), seg.start)) select(target)
      })
  }
  function move(n: 1 | -1) {
    if (!selected || selected.locked) return
    if (isLayer) {
      edit(stepLayer(p, selected, n))
      return
    }
    const i = p.segments.indexOf(selected),
      other = p.segments[i + n]
    if (!other || other.locked) return
    safe(() => {
      assertEditable(p)
      const next = swapShots(p, Math.min(i, i + n))
      editMain(next, next.segments[i + n].start)
    })
  }
  /** Moves the selection by some frames. */
  function nudge(e: KeyboardEvent, frames: number) {
    if (!targets.length) return
    // While the key is held, only the first step goes into the history.
    if (!e.repeat) gesture.current = 'start'
    safe(() => editMain(nudgeItems(p, targets, frames / fps), time, targets) && setIds(targets))
  }

  function relink(id: string, file: File) {
    void run('Relinking media…', async () => {
      const { media, problem } = await importMedia(file)
      if (problem) setProblems([problem])
      if (!media) return
      const clips = p.clips.map((c) => (c.id === id ? { ...media, id } : c))
      if (edit({ ...p, clips })) say('Source replaced throughout this edit. Shorter sources loop to fit.')
    })
  }
  function marker() {
    const markers = p.markers ?? [],
      near = markerNear(markers, time, fps)
    const next = {
      ...p,
      markerDetails: p.markerDetails?.filter((m) => m.time !== near),
      markers:
        near === undefined ? [...markers, time].sort((a, b) => a - b) : markers.filter((t) => t !== near),
    }
    if (playing) {
      past.current = [...past.current.slice(-39), p]
      future.current = []
      set(next)
    } else edit(next)
  }
  const some = targets.map((id) => items.get(id)!)
  const inCompounds = some.some((item) => isShot(item) && isCompound(p, item))
  const blocked = !some.length || some.some((item) => isLocked(p, item))
  const ownTrack = p.tracks.find(({ id }) => some.length && id === (some.at(-1)!.track ?? 'main'))
  const flip = (key: 'hidden' | 'muted' | 'locked') => () => edit(patchTrack(p, ownTrack!.id, { [key]: !ownTrack![key] }))
  /** The project as it is now, for work that takes a while. */
  const latest = useRef(p)
  latest.current = p
  function freezeFrame() {
    const shot = videoUnder(p, primary && isShot(primary) ? primary : undefined, time)
    if (!shot) return say('Move the playhead over a video shot to freeze a frame.')
    const clip = clipOf(shot)
    if (clip.offline) return say(offlineMedia)
    safe(() => {
      // Finds a lock before the reading starts.
      protect(p, freeze(p, shot, time, clip).project)
      void run('Freezing the frame…', async () => {
        const picture = await readFrame(clip, sourceTime(clip, shot, time))
        const still = await loadMedia(new File([picture], freezeName(clip.name, time, fps), { type: 'image/png' }))
        if (latest.current !== p) return URL.revokeObjectURL(still.url)
        const { project, id } = freeze(p, shot, time, still)
        if (edit(project)) setIds([id])
      })
    })
  }
  const [problems, setProblems] = useState<string[]>([])
  const [scenes, setScenes] = useState<Segment>()
  const clipOf = (shot: Segment) => p.clips.find(({ id }) => id === shot.clipId)!
  /** One selected video on any track, else the main shot under the playhead. */
  const sceneShot = chosen.length === 1 && primary && isShot(primary) && clipOf(primary)?.kind === 'video' ? primary : videoUnder(p, undefined, time)
  const [compared, compare] = useState<Sounding[]>()
  const [angles, setAngles] = useState<Segment[]>()
  function placeCompared(lags: Map<string, number>) {
    const [reference, ...others] = compared!, name = (item: Sounding) => (isShot(item) ? clipOf(item).name : item.name)
    const { project, outside } = placeSynced(p, reference, lags)
    if (!edit(project)) return
    const synced = lags.size - outside.length
    say([
      ...(synced ? [`Synced ${synced} ${synced === 1 ? 'item' : 'items'}.`] : []),
      ...others.filter(({ id }) => !lags.has(id)).map((item) => `No matching sound was found for "${name(item)}".`),
      ...others.filter(({ id }) => outside.includes(id)).map((item) => `"${name(item)}" would end before the start of the timeline.`),
    ].join(' '))
  }
  const focusOn = (selector: string) => requestAnimationFrame(() => document.querySelector<HTMLButtonElement>(selector)?.focus({ preventScroll: true }))
  function openShot(shot: Segment) {
    stop()
    const next = openCompound(p, shot, time)
    if (edit(next, currentSequence(next).playhead)) focusOn('.sequence-back')
  }
  function leave() {
    stop()
    const { project, shot } = leaveCompound(p, time)
    if (!edit(project, currentSequence(project).playhead) || !shot) return
    setIds([shot.id])
    focusOn(`[data-item="${CSS.escape(shot.id)}"] > button`)
  }
  const compound = selected && isCompound(p, selected) ? selected : undefined
  /** The one compound shot to open or to break apart. */
  const single = chosen.length < 2 && !activeId ? compound : undefined
  const commands = {
    split: { label: 'Split', keys: keyOf('split'), off: !some.some((item) => canSplit(item, time)) || some.some((item) => isLocked(p, item) && canSplit(item, time)), run: split },
    splitAll: {
      label: 'Split all tracks', keys: keyOf('splitAll'), off: !underPlayhead(p, time).length, run: () => cut(time),
    },
    freeze: { label: 'Freeze frame', keys: keyOf('freeze'), off: !!compound || !items.size, why: compound && openToDo, run: freezeFrame },
    scenes: {
      label: 'Split at scene changes', keys: keyOf('scenes'), off: !!compound || !sceneShot || isLocked(p, sceneShot), why: compound && openToDo,
      run: () => {
        stop()
        if (clipOf(sceneShot!).offline) say(offlineMedia)
        else setScenes(sceneShot)
      },
    },
    sync: {
      label: 'Sync by sound', keys: keyOf('sync'), off: blocked || inCompounds || sounding(p, some).length < 2, why: inCompounds ? openToDo : undefined,
      run: () => safe(() => {
        const list = syncing(p, some)
        stop()
        if (list.some((item) => isShot(item) && !clipOf(item).file)) say(offlineMedia)
        else compare(list)
      }),
    },
    cut: { label: 'Cut', keys: keyOf('cut'), off: blocked, run: () => copy(true) },
    copy: { label: 'Copy', keys: keyOf('copy'), off: !some.length, run: () => copy() },
    paste: { label: 'Paste', keys: keyOf('paste'), off: !clipboard, run: () => paste() },
    duplicate: { label: 'Duplicate', keys: keyOf('duplicate'), off: !some.length, run: () => paste(true) },
    copyAttributes: { label: 'Copy attributes', keys: keyOf('copyAttributes'), off: !some.length, run: copyAttributes },
    pasteAttributes: {
      label: 'Paste attributes', keys: keyOf('pasteAttributes'), off: blocked || !attributes || !sharedGroups(p, attributes, targets).length,
      run: () => offer(sharedGroups(p, attributes!, targets)),
    },
    group: {
      label: 'Group', keys: keyOf('group'),
      off: blocked || some.length < 2 || (!!some[0].group && some.every(({ group }) => group === some[0].group)),
      run: () => edit(groupItems(p, targets)),
    },
    ungroup: {
      label: 'Ungroup', keys: keyOf('ungroup'), off: blocked || !some.some(({ group }) => group),
      run: () => edit(ungroupItems(p, targets)),
    },
    makeCompound: {
      label: 'Make compound clip', keys: keyOf('makeCompound'), off: !some.length,
      run: () => safe(() => {
        const { project, id } = makeCompound(p, targets)
        if (!edit(project)) return
        setIds([id])
        setTool('Clip')
      }),
    },
    makeMulticam: {
      label: 'Make multicamera clip', keys: keyOf('makeMulticam'), off: !canMulticam(p, some),
      run: () => safe(() => {
        const list = anglesOf(p, some)
        stop()
        setAngles(list)
      }),
    },
    openCompound: { label: 'Open compound clip', keys: keyOf('openCompound'), off: !single, run: () => openShot(single!) },
    breakApart: {
      label: 'Break apart compound clip', keys: keyOf('breakApart'), off: !single,
      run: () => safe(() => {
        const { project, ids, notes } = breakApart(p, single!.id)
        if (!edit(project)) return
        setIds(ids)
        if (notes.length) say(notes.join(' '))
      }),
    },
    disable: {
      label: some.length && some.every(({ disabled }) => disabled) ? 'Enable' : 'Disable', keys: keyOf('disable'), off: blocked,
      run: () => edit(toggleItems(p, targets, 'disabled')),
    },
    lock: { label: some.length && some.every(({ locked }) => locked) ? 'Unlock' : 'Lock', keys: keyOf('lock'), off: !some.length, run: () => lock() },
    all: { label: 'Select all', keys: keyOf('all'), off: !items.size, run: () => choose(selectAll(p)) },
    before: { label: 'Select everything before the playhead', off: !items.size, run: () => choose(selectAll(p, 'before', time)) },
    after: { label: 'Select everything after the playhead', off: !items.size, run: () => choose(selectAll(p, 'after', time)) },
    hide: { label: ownTrack?.hidden ? 'Show track' : 'Hide track', off: !ownTrack || !canHide(ownTrack), run: flip('hidden') },
    mute: { label: ownTrack?.muted ? 'Unmute track' : 'Mute track', off: !ownTrack || !canMute(ownTrack), run: flip('muted') },
    lockTrack: { label: ownTrack?.locked ? 'Unlock track' : 'Lock track', off: !ownTrack, run: flip('locked') },
    remove: { label: 'Delete', keys: keyOf('remove'), off: blocked, run: () => remove() },
    renderTimeline: { label: 'Render the timeline', keys: keyOf('renderTimeline'), off: !visible, run: () => render(0, p.duration) },
    renderSelected: {
      label: 'Render the selected part', keys: keyOf('renderSelected'), off: !chosen.length,
      run: () => {
        const list = chosen.map((id) => items.get(id)!)
        render(Math.min(...list.map(({ start }) => start)), Math.max(...list.map(({ end }) => end)))
      },
    },
  } satisfies Record<string, Command>
  const render = (start: number, end: number) => void renderParts(start, end, say, offlineMedia)
  const perform = ({ off, run }: Command) => {
    if (!off) run()
  }
  function openMenu(anchor: Pick<DOMRect, 'left' | 'top' | 'bottom'>, id?: string) {
    if (id && !chosen.includes(id)) select(id)
    itemMenu.current?.open(anchor)
  }

  function beat() {
    if (!p.song || time >= p.duration) return
    const close = p.beats.find((b) => Math.abs(time - b.time) < 0.055)
    const beats = close
      ? p.beats.filter((b) => b !== close)
      : [...p.beats, { time, strength: 1, manual: true }].sort((a, b) => a.time - b.time)
    if (playing) {
      past.current = [...past.current.slice(-39), p]
      future.current = []
      set({ ...p, beats })
    } else edit({ ...p, beats })
  }
  function generate() {
    if (mainLocked(p)) {
      say('Unlock the video track first.')
      return
    }
    if (p.song && p.segments.some((s) => isCompound(p, s) && s.end > p.song!.buffer.duration)) {
      say('A compound clip extends past the music.')
      return
    }
    if (p.song && p.segments.some((s) => s.locked && s.end > p.song!.buffer.duration)) {
      say('A locked shot extends past the music. Unlock it first.')
      return
    }
    const n = recut({ ...p, options: { ...p.options, seed: p.options.seed + 1 } })
    if (!edit(n, 0)) return
    setIds([])
    tab('preview')
    say(n.segments.length + ' shots · ' + n.beats.length + ' beat markers')
  }
  function close() {
    abort.current?.abort()
    abort.current = null
    open('')
  }
  async function saveCopy() {
    await run('Packaging media…', async () =>
      downloadBlob(
        await packageProject(withSequenceTime(withCuts(p), time)),
        (p.name.trim() || 'MattCut') + '.mattcut',
      ),
    )
  }
  function openProjects() {
    stop()
    open('files')
    void projects().then(list).catch(error)
  }
  function next(dir: number) {
    if (dir === 1) jump(p.segments.find((s) => s.start > time + 0.01)?.start ?? p.duration)
    else
      jump(
        p.segments
          .slice()
          .reverse()
          .find((s) => s.start < time - 0.01)?.start ?? 0,
      )
  }
  const typing = (target: EventTarget | null) =>
    target instanceof HTMLInputElement ||
    target instanceof HTMLSelectElement ||
    target instanceof HTMLTextAreaElement
  useEffect(() => {
    // The desktop Edit menu asks here first. An event left alone becomes the normal text action.
    function menu(e: Event) {
      if (modal || busy || typing(document.activeElement) || document.querySelector('dialog[open], :popover-open'))
        return
      const actions: Record<string, () => void> = {
        undo: () => history(true),
        redo: () => history(false),
        cut: () => copy(true),
        copy: () => copy(),
        paste: () => paste(),
        delete: () => remove(),
        selectAll: () => choose(selectAll(p)),
      }
      const action = actions[(e as CustomEvent<string>).detail]
      if (!action) return
      e.preventDefault()
      action()
    }
    window.addEventListener('mattcut:edit', menu)
    return () => window.removeEventListener('mattcut:edit', menu)
  })
  const step = p.frameStep ?? 5
  const toMarker = (direction: 1 | -1) => {
    const target = adjacentMarker((p.markers ?? []).filter((m) => m <= p.duration), time, direction)
    if (target !== undefined) jump(target)
  }
  const toTrack = (direction: 1 | -1) =>
    targets.length && safe(() => editMain(stepItems(p, targets, direction), time, targets) && setIds(targets))
  /** What each keyboard command does. The keys are in shortcuts.ts. */
  const actions: Record<CommandId, (e: KeyboardEvent) => void> = {
    play: () => void play(),
    reverse,
    pause: stop,
    forward: () => {
      stop()
      void play()
    },
    start: () => jump(0),
    end: () => jump(p.duration),
    back: () => hear(time - 1 / fps),
    on: () => hear(time + 1 / fps),
    backFar: () => hear(time - step / fps),
    onFar: () => hear(time + step / fps),
    previousCut: () => next(-1),
    nextCut: () => next(1),
    previousMarker: () => toMarker(-1),
    nextMarker: () => toMarker(1),
    undo: () => history(true),
    redo: () => history(false),
    cut: () => copy(true),
    copy: () => copy(),
    paste: () => paste(),
    duplicate: () => paste(true),
    remove: () => remove(),
    copyAttributes: () => perform(commands.copyAttributes),
    pasteAttributes: () => perform(commands.pasteAttributes),
    split,
    splitAll: () => commands.splitAll.run(),
    freeze: () => perform(commands.freeze),
    scenes: () => perform(commands.scenes),
    sync: () => perform(commands.sync),
    trimStart: () => trim('start'),
    trimEnd: () => trim('end'),
    rippleStart: () => trim('start', true),
    rippleEnd: () => trim('end', true),
    // The command itself reports a locked item.
    disable: () => some.length && commands.disable.run(),
    lock: () => perform(commands.lock),
    all: () => perform(commands.all),
    group: () => some.length > 1 && commands.group.run(),
    ungroup: () => commands.ungroup.run(),
    makeCompound: () => perform(commands.makeCompound),
    makeMulticam: () => perform(commands.makeMulticam),
    angles: () => multicam && setAngleView(angleView === 'on' ? 'off' : 'on'),
    ...(Object.fromEntries(Array.from({ length: 9 }, (_, i) => [
      [`angle${i + 1}`, () => chooseAngle(cameras[i]?.id)], [`cutAngle${i + 1}`, () => chooseAngle(cameras[i]?.id, true)],
    ]).flat()) as Record<`${'angle' | 'cutAngle'}${1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9}`, () => void>),
    openCompound: () => perform(commands.openCompound),
    breakApart: () => perform(commands.breakApart),
    nudgeBack: (e) => nudge(e, -1),
    nudgeOn: (e) => nudge(e, 1),
    nudgeBackFar: (e) => nudge(e, -step),
    nudgeOnFar: (e) => nudge(e, step),
    trackUp: () => toTrack(1),
    trackDown: () => toTrack(-1),
    select: () => setBlade(false),
    blade: () => setBlade(true),
    zoomIn: () => view.zoomBy(1),
    zoomOut: () => view.zoomBy(-1),
    zoomFit: () => view.zoomTo(1),
    hover: () => setHovering(hovering === 'on' ? 'off' : 'on'),
    beat: () => (p.song ? beat() : marker()),
    marker,
    renderTimeline: () => perform(commands.renderTimeline),
    renderSelected: () => perform(commands.renderSelected),
    save: () => void saveCopy(),
    itemMenu: (e) => {
      const focused = (e.target as HTMLElement).closest<HTMLElement>('[data-item]')
      const anchor = focused ?? document.querySelector(`[data-item="${CSS.escape(targets.at(-1) ?? '')}"]`) ?? document.querySelector('.timeline')!
      openMenu(anchor.getBoundingClientRect(), focused?.dataset.item)
    },
    // These two only keep their keys. Escape is handled below, and Tab by the browser.
    escape: () => {},
    tab: () => {},
    tabBack: () => {},
  }
  useEffect(() => {
    function key(e: KeyboardEvent) {
      if (e.key === 'Tab') keyboardFocus.current = true
      if (e.key === 'Escape') {
        setBlade(false)
        if (switches.length) {
          setSwitches([])
          stop()
        }
        close()
        return
      }
      if (modal || busy || typing(e.target) || e.key === 'Tab') return
      let id = commandAt(e, currentShortcuts())
      // Without the angles a digit key keeps what it types, which is not a digit on every keyboard.
      if (id && /^(cutA|a)ngle\d$/.test(id) && !shownAngles) id = commandAt(e, currentShortcuts(), undefined, false)
      if (!id || (id === 'itemMenu' && (e.target as HTMLElement).closest('.flag'))) return
      // Enter opens the compound shot that has the focus. Elsewhere it presses the button.
      if (id === 'openCompound' && e.key === 'Enter' && (!single || (e.target as HTMLElement).closest<HTMLElement>('[data-item]')?.dataset.item !== single.id)) return
      // Space and Enter press the button that has the focus.
      if (id !== 'openCompound' && e.target instanceof HTMLButtonElement && keyboardFocus.current && [' ', 'Enter'].includes(e.key) && !e.ctrlKey && !e.metaKey && !e.altKey) return
      e.preventDefault()
      if (!e.repeat || !shortcuts.find((command) => command.id === id)!.once) actions[id](e)
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  })
  const guides = useGuides({
    p, edit, visible, playing, area: view.area, full: view.full,
    startKeys: () => {
      gesture.current = 'start'
    },
  })
  const zoomKeys = [
    ['in', keyOf('zoomIn')],
    ['out', keyOf('zoomOut')],
    ['fit', keyOf('zoomFit')],
  ].flatMap(([name, key]) => (key ? `${name} ${key}` : []))
  const [rw, rh] = p.ratio.split(':').map(Number)
  const { width, height } = previewDimensions(p.ratio, p.resolution ?? 720, quality)
  const frameCode = (t: number) => {
    // Repeated jumps can end a hair before a whole second.
    const frame = Math.floor(t * fps + 1e-6)
    return clock(Math.floor(frame / fps)) + ':' + String(frame % fps).padStart(2, '0')
  }
  const upload = () =>
    document.querySelector<HTMLInputElement>('[aria-label="Import footage and music"]')?.click()
  const viewer = (
    <section className="viewer" key="viewer">
      <header className="panelhead">
        <h2>Preview</h2>
        <div className="grow" />
        <select
          aria-label="Preview quality"
          title="Preview quality. Export always uses its own resolution."
          value={quality}
          onChange={(e) => setQuality(e.target.value as PreviewQuality)}
        >
          {Object.entries(previewQualities).map(([value, name]) => (
            <option key={value} value={value}>
              {name}
            </option>
          ))}
        </select>
        <select
          aria-label="Preview zoom"
          title={'Preview zoom' + (zoomKeys.length ? ` (${zoomKeys.join(', ')})` : '')}
          value={view.zoom}
          disabled={view.full}
          onChange={(e) => view.zoomTo(Number(e.target.value))}
        >
          {!zoomChoices.includes(view.zoom) && <option value={view.zoom}>{zoomLabel(view.zoom)}</option>}
          {[1, ...zoomChoices.filter((one) => one !== 1)].map((one) => (
            <option key={one} value={one}>
              {zoomLabel(one)}
            </option>
          ))}
        </select>
        <select
          aria-label="Canvas aspect ratio"
          value={p.ratio}
          onChange={(e) => edit({ ...p, ratio: e.target.value as Project['ratio'] })}
        >
          {ratios.map((r) => (
            <option key={r}>{r}</option>
          ))}
        </select>
        {multicam && (
          <button
            type="button"
            title={hint('Angles', 'angles')}
            aria-label="Angles"
            aria-pressed={angleView === 'on'}
            className={angleView === 'on' ? 'lit' : ''}
            onClick={() => setAngleView(angleView === 'on' ? 'off' : 'on')}
          >
            <Grid2x2 />
          </button>
        )}
        <SmoothPlayback
          p={p}
          commands={[commands.renderTimeline, ...(chosen.length ? [commands.renderSelected] : [])]}
          copy={() => void makeCopies(withoutCopy(cacheState(), p.clips), say)}
        />
        {guides.control}
      </header>
      <div className="preview" data-rulers={guides.rulers ? '' : undefined} data-angles={shownAngles ? '' : undefined}>
        {shownAngles && <AngleGrid shot={shownAngles} angles={cameras} ratio={p.ratio} draw={showAngles} choose={chooseAngle} />}
        <div className="program">
          {guides.rulers}
          <div
            className="preview-area"
            ref={view.area}
            {...view.handlers}
            {...(view.zoom > 1 && { role: 'region', 'aria-label': 'Enlarged preview', tabIndex: 0 })}
            hidden={!visible || !!problem}
          >
            <div className="preview-stage">
              <div
                className="frame"
                style={{ '--zoom': view.zoom, '--ratio': rw / rh } as CSSProperties}
              >
                <canvas
                  ref={canvas}
                  width={width}
                  height={height}
                  onClick={() => void play()}
                  aria-label="Video preview"
                  style={{ aspectRatio: rw + '/' + rh }}
                  hidden={!visible}
                />
                {guides.lines}
                {tool === 'Clip' &&
                  !playing &&
                  selected &&
                  !selected.locked &&
                  (isLayer || !mainLocked(p)) &&
                  time >= selected.start &&
                  time < selected.end && (
                    <Placement segment={selected} time={time} clip={selectedClip} onChange={change} />
                  )}
              </div>
            </div>
          </div>
          {problem && (
            <p className="preview-problem" role="alert">
              {problem}
            </p>
          )}
          {!visible && (
            <button className="none" onClick={upload}>
              <FileVideo size={32} />
              <b>Add footage to your edit</b>
              <span>Choose local files</span>
            </button>
          )}
        </div>
      </div>
      <div className="transport">
        <div className="mono times">
          {frameCode(time)} <span>/ {frameCode(p.duration)}</span>
        </div>
        <div className="transport-buttons">
          <button title={hint('Previous cut', 'previousCut')} onClick={() => next(-1)}>
            <SkipBack size={15} fill="currentColor" />
          </button>
          <button
            className="play"
            title={hint(playing ? 'Pause' : 'Play', 'play')}
            disabled={!p.duration}
            onClick={() => void play()}
          >
            {playing ? <Pause size={17} fill="currentColor" /> : <Play size={17} fill="currentColor" />}
          </button>
          <button title={hint('Next cut', 'nextCut')} onClick={() => next(1)}>
            <SkipForward size={15} fill="currentColor" />
          </button>
        </div>
        <div className="playerActions">
          <button title="Toggle audio" onClick={toggleMute}>
            {mute ? <VolumeX /> : <Volume2 />}
          </button>
          <button
            title="Full screen"
            onClick={() => {
              if (document.fullscreenElement) void document.exitFullscreen()
              else {
                view.remember()
                void document.querySelector('.viewer')?.requestFullscreen?.().catch(error)
              }
            }}
          >
            <Expand />
          </button>
        </div>
      </div>
    </section>
  )
  const inspector = (
    <Inspector
      key="tools"
      previewCut={(shot) => {
        tab('preview')
        seek(Math.max(0, shot.start - 0.5))
        void play(Math.min(shot.end - 0.001, shot.start + (shot.transitionDuration ?? 0.21) + 0.5))
      }}
      {...{
        p,
        edit,
        selected,
        generate,
        tool,
        switchTool,
        time,
        activeId,
        seek,
        change,
        isLayer,
        trim,
        move,
        tools: [
          ...(single ? [{ ...commands.openCompound, label: 'Open' }, { ...commands.breakApart, label: 'Break apart' }] : []),
          commands.freeze, commands.scenes,
        ],
      }}
      lock={() => selected && lock([selected.id])}
      select={select}
      report={say}
      fail={setProblems}
      remove={() => selected && remove([selected.id])}
      duplicate={() => paste(true)}
      selection={
        chosen.length > 1 && (
          <SelectionBar
            count={chosen.length}
            commands={[
              commands.group, commands.ungroup, commands.makeCompound, commands.makeMulticam, commands.disable, commands.lock, commands.duplicate, commands.remove,
              commands.copyAttributes, commands.pasteAttributes, commands.sync,
            ]}
          />
        )
      }
    />
  )
  return (
    <div
      className={'app mobile-' + mobile}
      data-layout={layout}
      onPointerDownCapture={(e) => {
        gesture.current = (e.target as HTMLElement).closest('.visual-placement,input[type="range"]')
          ? 'start'
          : 'idle'
        keyboardFocus.current = false
      }}
      onDragOver={(e) => {
        e.preventDefault()
        if (e.dataTransfer.types.includes('Files')) dragging(true)
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) dragging(false)
      }}
      onDrop={(e) => {
        e.preventDefault()
        dragging(false)
        void add(Array.from(e.dataTransfer.files))
      }}
    >
      <div className="top">
        <div className="brand">
          <img width="27" src="/mattcut/mark.svg" alt="" />
          MattCut
        </div>
        <i className="divider" />
        <button className="projectname" title="Projects and file options" onClick={openProjects}>
          <span>{p.name || 'Untitled edit'}</span>
          <ChevronDown size={15} />
        </button>
        <div className="saved" title="Stored in this browser on this device">
          <HardDrive size={14} />
          {saved}
        </div>
        <div className="grow" />
        {newVersion ? (
          <button
            className="update-ready"
            aria-label="Update ready"
            title="Open update details"
            onClick={() => {
              stop()
              open('help')
            }}
          >
            <Download size={15} />
            <span>Update ready</span>
          </button>
        ) : (
          !isDesktop && (
            <a
              className="download-desktop"
              aria-label="Download MattCut for Mac or Windows"
              title="Download MattCut for Mac or Windows"
              href={releasePage}
              rel="noopener noreferrer"
              target="_blank"
            >
              <Download size={16} />
            </a>
          )
        )}
        <button className="project-access" onClick={openProjects} title="Open, save or duplicate a project">
          <FolderOpen size={16} />
          Projects
        </button>
        <button title={hint('Undo', 'undo')} disabled={!past.current.length} onClick={() => history(true)}>
          <Undo2 />
        </button>
        <button title={`Redo (${allKeysOf('redo')})`} disabled={!future.current.length} onClick={() => history(false)}>
          <Redo2 />
        </button>
        <i className="divider" />
        <LayoutMenu layout={layout} choose={chooseLayout} />
        <button
          title="Settings"
          // Playback goes on, so that a change of the output device can be heard.
          onClick={() => open('settings')}
        >
          <Gear />
        </button>
        <button
          title="Keyboard shortcuts and help"
          className="help"
          onClick={() => {
            stop()
            open('help')
          }}
        >
          <CircleHelp />
        </button>
        <button
          className="primary export"
          disabled={!visible && !p.audio?.length && !p.song}
          onClick={() => {
            stop()

            open('export')
          }}
        >
          <Download size={16} />
          Export
        </button>
      </div>
      <nav className="mobiletabs">
        {['media', 'preview', 'beat'].map((x) => (
          <button key={x} className={x === mobile ? 'active' : ''} onClick={() => tab(x)}>
            {x === 'beat' ? 'Tools' : x === 'media' ? 'Media' : 'Preview'}
          </button>
        ))}
      </nav>
      <main>
        <Library
          p={p}
          slots={
            <>
              <Capture key={p.id} add={add} pause={stop} />
              <LinkedMedia p={p} edit={edit} report={say} fail={setProblems} add={addLinked} />
              <Slots
                p={p}
                edit={edit}
                report={say}
                fail={setProblems}
                frame={(id, t) => {
                  seek(t)
                  setIds([id])
                  setTool('Clip')
                  tab('beat')
                }}
              />
            </>
          }
          add={add}
          insert={insert}
          overlay={overlay}
          relink={relink}
          report={say}
          remove={removeSource}
          removeSong={() => edit({ ...p, song: null, beats: [], duration: p.segments.at(-1)?.end ?? 0 })}
        />
        {layout === 'tall' ? [inspector, viewer] : [viewer, inspector]}
        {msg && (
          <div className="notice" role="status">
            <span>{msg}</span>
            <button title="Dismiss" onClick={() => say('')}>
              <X size={14} />
            </button>
          </div>
        )}
      </main>
      <Timeline
        key={p.id + ':' + currentSequence(p).id}
        report={say}
        {...{
          p,
          time,
          playing,
          selected,
          chosen,
          choose,
          seek,
          jump,
          edit,
          editMain,
          move,
          beat,
          replace,
          openMenu,
          leave,
          openCompound: openShot,
          switches,
        }}
        split={commands.split}
        {...{ blade, setBlade, cut, peek, hear, layout }}
        hovering={hovering === 'on'}
        setHovering={(on) => setHovering(on ? 'on' : 'off')}
        lock={commands.lock}
        remove={commands.remove}
        menu={
          <ItemMenu
            ref={itemMenu}
            groups={[
              [commands.split, commands.splitAll, commands.freeze, commands.scenes, commands.sync],
              [commands.cut, commands.copy, commands.paste, commands.duplicate, commands.copyAttributes, commands.pasteAttributes],
              [commands.group, commands.ungroup, commands.makeCompound, commands.makeMulticam, commands.openCompound, commands.breakApart, commands.disable, commands.lock],
              [commands.all, commands.before, commands.after],
              [commands.hide, commands.mute, commands.lockTrack],
              [commands.remove],
            ]}
          />
        }
      />
      {scenes && (
        <ScenesDialog
          clip={clipOf(scenes)}
          shot={scenes}
          split={(cuts) => safe(() => edit(splitAtScenes(p, scenes, cuts)) && setIds([scenes.id]))}
          close={() => setScenes(undefined)}
        />
      )}
      {problems.length > 0 && <ImportProblems problems={problems} close={() => setProblems([])} />}
      {compared && <SyncDialog items={compared} clips={p.clips} done={placeCompared} close={() => compare(undefined)} />}
      {angles && (
        <MulticamDialog
          angles={angles}
          clips={p.clips}
          done={(sound, lags) => safe(() => {
            const { project, id } = makeMulticam(p, angles, sound, lags)
            if (!editMain(project, time, [...angles.map(({ id }) => id), id])) return
            setIds([id])
            setTool('Clip')
          })}
          close={() => setAngles(undefined)}
        />
      )}
      {offered && attributes && (
        <AttributesDialog
          groups={offered}
          apply={(groups) => safe(() => editMain(pasteAttributes(p, targets, attributes, groups)))}
          close={() => offer(null)}
        />
      )}
      <footer>
        <span>
          {p.segments.length} {p.segments.length === 1 ? 'shot' : 'shots'}
        </span>
        <span>
          {footage(p).length} {footage(p).length === 1 ? 'source' : 'sources'}
        </span>
        <span>{p.ratio}</span>
        <div className="grow" />
        {([['play', 'Play'], ['marker', 'Marker'], ['split', 'Split']] as const).map(([id, name]) =>
          keyOf(id) && <span key={id}>{keyOf(id)} · {name}</span>)}
        <button
          onClick={() => {
            stop()
            open('help')
          }}
        >
          Shortcuts
        </button>
      </footer>
      {modal && (
        <div
          className="shade"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) close()
          }}
        >
          <section
            className="modal"
            role="dialog"
            aria-modal="true"
            aria-label={{ export: 'Export video', files: 'Projects', help: 'Editor help', settings: 'Settings' }[modal]}
          >
            <header>
              <h2>
                {{ export: 'Export video', files: 'Projects', help: 'Editing in MattCut', settings: 'Settings' }[modal]}
              </h2>
              <button title="Close" onClick={close}>
                <X />
              </button>
            </header>
            {modal === 'files' && (
              <>
                <label>
                  Project name
                  <input
                    aria-label="Project name"
                    value={p.name}
                    maxLength={80}
                    onChange={(e) => set({ ...p, name: e.target.value })}
                  />
                </label>
                <div className="filetools">
                  <label>
                    Canvas resolution
                    <select
                      value={p.resolution ?? 720}
                      onChange={(e) => edit({ ...p, resolution: Number(e.target.value) as Resolution })}
                    >
                      {resolutions.map((size) => {
                        const dimensions = exportDimensions(p.ratio, size)
                        return (
                          <option key={size} value={size}>
                            {dimensions.width} × {dimensions.height}
                          </option>
                        )
                      })}
                    </select>
                  </label>
                  <label>
                    Timeline frame rate
                    <select value={fps} onChange={(e) => edit({ ...p, fps: Number(e.target.value) })}>
                      {frameRates.map((rate) => (
                        <option key={rate} value={rate}>
                          {rate} fps
                        </option>
                      ))}
                    </select>
                  </label>
                </div>
                <div className="filetools timeline-prefs">
                  <NumberSetting label="Still duration (s)" value={p.stillSeconds ?? 5} limits={stillLimits} change={(stillSeconds) => edit({ ...p, stillSeconds })} />
                  <NumberSetting label="Frame jump" value={p.frameStep ?? 5} limits={jumpLimits} change={(frameStep) => edit({ ...p, frameStep })} />
                </div>
                <div className="filetools">
                  <button className="primary" onClick={() => project(newProject())}>
                    <Plus />
                    New project
                  </button>
                  <button
                    className="soft"
                    onClick={() => void run('Opening sample…', async () => project(await demo()))}
                  >
                    <Clapperboard />
                    Open sample
                  </button>
                </div>
                <div className="filetools projectActions">
                  <button
                    className="soft"
                    onClick={() => project({ ...p, id: uid(), upgradedFrom: undefined, name: p.name + ' copy' })}
                  >
                    <Copy />
                    Duplicate
                  </button>
                  <button className="soft" onClick={() => openFile.current?.click()}>
                    <OpenFile />
                    Open file
                  </button>
                  <input
                    ref={openFile}
                    type="file"
                    hidden
                    aria-label="Open MattCut project"
                    accept=".mattcut"
                    onChange={(e) => {
                      const f = e.target.files?.[0]
                      e.target.value = ''
                      if (f) void run('Opening project…', async () => project(await unpackProject(f)))
                    }}
                  />
                  <button className="soft" onClick={saveCopy}>
                    <Save />
                    Save file
                  </button>
                </div>
                <p className="tip">
                  Drafts stay in this browser. Save a .mattcut file to move the edit to another computer. It
                  includes all original media, even unused clips.
                </p>
                {draftFolder.panel}
                <Templates p={p} project={project} report={say} />
                <ProjectList
                  drafts={recent}
                  current={p.id}
                  inFolder={draftFolder.connected}
                  open={(id) => void run('Opening draft…', async () => project(await restore(id)))}
                  leave={leaveDeleted}
                  refresh={async () => list(await projects())}
                />
              </>
            )}
            {modal === 'settings' && (
              <Settings>
                <PlaybackSettings scrub={scrubSound === 'on'} setScrub={(on) => setScrubSound(on ? 'on' : 'off')} output={output} />
                <PerformanceSettings {...copies} />
                <NewProjectSettings open={p} />
              </Settings>
            )}
            {modal === 'help' && (
              <>
                {!isDesktop && (
                  <div className="editor-distribution">
                    {newVersion && (
                      <div className="version-ready" role="status">
                        <strong>A new version is ready.</strong>
                        <button
                          className="soft"
                          disabled={saved !== 'Saved locally' || !!busy}
                          onClick={() => window.location.reload()}
                        >
                          Reload editor
                        </button>
                        {saved !== 'Saved locally' && <small>Save your project before reloading.</small>}
                      </div>
                    )}
                    <a href={releasePage} rel="noopener noreferrer" target="_blank">
                      <Download size={15} /> Get MattCut for Mac or Windows <ArrowUpRight size={14} />
                    </a>
                    <small>Checks for updates every 30 minutes. Your open edit stays in place.</small>
                      {privateSite && (
                        <div className="version-ready">
                          <button
                            className="soft"
                            disabled={!!busy || saved === 'Saving…'}
                            onClick={() => void signOut().catch(error)}
                          >
                            Log out
                          </button>
                          <small>Signs out of the editor and review. Local drafts stay on this device.</small>
                        </div>
                      )}
                  </div>
                )}
                <p>
                  Import footage, select a shot and open <b>Clip</b> to trim or transform it. Use the layers
                  button on a thumbnail to add picture-in-picture. Mix sound in <b>Audio</b> and add titles or
                  automatic captions in <b>Text</b>. Click the timeline name for independent cuts using the
                  same media.
                </p>
                <p>
                  Drag items along the timeline or to another track, and drag their edges to trim them. The
                  buttons beside a track hide, mute or lock it. The main track closes its gaps while the
                  magnet is on. Linked items chooses what moves with it. Right-click an item or choose{' '}
                  <b>More</b> for every command.
                </p>
                <p>
                  Drag media onto a shot to replace it. Adjust cuts by dragging the boundary between two
                  shots. Beat Cut rearranges unlocked shots to match the music. Use the project menu to save
                  or open a .mattcut file.
                </p>
                <p>
                  Zoom the preview or place guides above the picture. Freeze a frame, split a shot at its scene
                  changes, or select several recordings and sync them by sound. <b>Layout</b> gives one panel
                  more room, and <b>Settings</b> has your shortcuts, playback, performance and new projects.
                  Deleted projects stay in <b>Projects</b> for 30 days.
                </p>
                <p>
                  For a heavy project make a <b>preview copy</b> of a large video with the button on its
                  thumbnail. Other editors call it a proxy. <b>Smooth playback</b> above the picture renders the
                  timeline ahead, and a line on the ruler shows what is ready. Export always reads your
                  originals. Copies and rendered parts stay on this device up to the limit in Settings.
                </p>
                <p>
                  Make several items one <b>compound clip</b> and trim, move and style it like a shot.
                  Double-click it to edit what is inside, or break it apart again. Background blur and beat
                  zoom treat a compound clip as one picture, and the incoming transition applies to the whole
                  picture of the compound. Make several cameras a <b>multicamera clip</b>, show its{' '}
                  <b>Angles</b> and click one or press its number to switch, also during playback. Escape
                  throws the switches of this playback away.
                </p>
                <div className="keys">
                  {[
                    ...shortcuts.map(({ id, label }) => [allKeysOf(id), label]),
                    [clickKey + '+Click', 'Add an item or take it out'],
                    ['Shift+Click', 'Select everything between two items'],
                    [clickKey + '+Wheel', 'Zoom the timeline'],
                    ['Shift+Wheel', 'Scroll in time'],
                    [clickKey + '+Wheel on the preview', 'Zoom the preview'],
                    ['Drag out of a ruler', 'Add a guide'],
                  ].filter(([key]) => key).map(([key, label]) => (
                    <div key={label}>
                      {label}
                      <kbd>{key}</kbd>
                    </div>
                  ))}
                </div>
                {!isDesktop && (
                  <a target="_blank" rel="noopener" href="/mattcut/?check=1">
                    Browser check <ArrowUpRight size={14} />
                  </a>
                )}
                <a target="_blank" rel="noopener" href="/mattcut/demo/credits.txt">
                  Sample credits <ArrowUpRight size={14} />
                </a>
                <a target="_blank" rel="noopener" href="/mattcut/speech/notices.txt">
                  Speech model credits <ArrowUpRight size={14} />
                </a>
                <a target="_blank" rel="noopener" href="/mattcut/speakers/NOTICE.txt">
                  Speaker model credits <ArrowUpRight size={14} />
                </a>
                <a target="_blank" rel="noopener" href="/mattcut/translation/credits.txt">
                  Translation credits <ArrowUpRight size={14} />
                </a>
              </>
            )}
            {modal === 'export' && <ExportPanel p={p} edit={edit} report={say} abort={abort} close={close} />}
          </section>
        </div>
      )}
      {(busy || drag) && (
        <div className="shade wait">
          {busy ? (
            <>
              <LoaderCircle />
              {busy}
            </>
          ) : (
            <>
              <Plus />
              Drop to import
            </>
          )}
        </div>
      )}
    </div>
  )
}
