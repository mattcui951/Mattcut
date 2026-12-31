import { useEffect, useMemo, useRef, useState, useSyncExternalStore, type CSSProperties } from 'react'
import { flushSync } from 'react-dom'
import { beforeReload, isDesktop, privateSite, releasePage, signOut, subscribeUpdates, updateReady } from './updates'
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
import { Placement } from './visual'
import { CommandError, type Values } from './commands/command'
import { append, isMusic, replacesSample, withoutSample } from './commands/media'
import { nameLimit } from './commands/project'
import { ExportPanel } from './ExportPanel'
import { LinkedMedia } from './LinkedMedia'
import { Capture } from './Capture'
import { useDraftFolder } from './DraftFolder'
import { LeaveDialog, type Leaving } from './LeaveDialog'
import { MissingFiles, noProjectFile, notDuplicated, notSaved } from './not-saved'
import { forProjectFile } from './originals'
import { followMain, patchShot, stepLayer } from './editing'
import { AngleGrid } from './AngleGrid'
import { angleList, applySwitches, hasMulticam, multicamAt, setAngle, type Switch } from './angles'
import { anglesOf, breakApart, canMulticam, footage, isCompound, leaveCompound, makeCompound, makeMulticam, openCompound, openToDo } from './compounds'
import { copiedWith, copyItems, duplicateItems, pasteAttributes, pasteItems, sharedGroups, type AttributeGroup, type Copied } from './clipboard'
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
import { currentSequence, restAt, stepFrom, switchSequence, withSequenceTime } from './sequences'
import { canSplit, splitItem, underPlayhead } from './items'
import type { Trim } from './TrimButtons'
import type { EditMain } from './dragging'
import { Inspector, Library } from './Panels'
import {
  atTime,
  clamp,
  clock,
  demo,
  loadMedia,
  projects,
  recut,
  removeExpired,
  startVersions,
  removeForGood,
  restore,
  sampleSong,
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
import { Session, type Cursor, type Result } from './session'
import { usePlayer } from './player'
import { freeze, freezeName, sourceTime, videoUnder } from './freeze'
import { readFrame } from './export-client'
import { usePreviewZoom, zoomChoices, zoomLabel } from './preview-zoom'
import { useStoredChoice } from './choice'
import { ItemMenu, type Command, type ItemMenuHandle } from './ItemMenu'
import {
  allItems, groupItems, isShot, isText, selectAll, toggleItems, ungroupItems, wholeGroups, type AnyItem,
} from './selection'
import { SelectionBar } from './SelectionBar'
import { ImportProblems } from './ImportProblems'
import { importMedia } from './import-problems'
import { ProjectList } from './ProjectList'
import { UnreadProjects } from './UnreadProjects'
import { Desk } from './desk'
import { Kept } from './owner'
import { host } from './commands/host'
import { canHide, canMute } from './TrackLabel'
import { isLocked, mainLocked, patchTrack, protect, tolerance } from './tracks'
import { cacheState } from './cache'
import { makeCopies, useCopies, withoutCopy } from './copies'
import { renderParts, useParts } from './parts'
import { SmoothPlayback } from './SmoothPlayback'
import { previewDimensions, previewQualities, type PreviewQuality } from './render'

import { exportDimensions, pictureAt, resolutions, type Segment } from './model'

const offlineMedia = 'Video unavailable here. Relink it in Media or try Chrome. Only a still preview is shown.'
const clickKey = isMac ? '⌘' : 'Ctrl'

export default function App() {
  const newVersion = useSyncExternalStore(subscribeUpdates, updateReady)
  useShortcuts()
  const [session] = useState(() => new Session())
  /** The waiting text of what runs now. */
  const working = useRef('')
  /** A button of the mouse or a finger is down, so a drag can be going on that the session learns about only at its end. */
  const pressed = useRef(false)
  /** Only in the desktop app, where a command can have a project open. */
  const [desk] = useState(() => (isDesktop ? new Desk(session, (text) => wait(text ?? working.current), new BroadcastChannel('mattcut-projects'), navigator.locks) : undefined))
  const p = useSyncExternalStore(session.subscribe, () => session.project)
  const ready = useSyncExternalStore(session.subscribe, () => session.ready)
  /** The search for the last project failed, so nothing is open. */
  const [unread, setUnread] = useState(false)
  const saved = useSyncExternalStore(session.subscribe, () => session.status)
  const trouble = useSyncExternalStore(session.subscribe, () => session.trouble)
  /** The open questions about changes that are not saved. The one before the window closes can come on top of another. */
  const [questions, setQuestions] = useState<{ way: Leaving; done: (lose?: boolean) => void }[]>([])
  const closing = useRef<Promise<boolean>>(undefined)
  /** The page goes now, and the person wants that without the last changes. */
  const givenUp = useRef(false)
  const [loggingOut, setLoggingOut] = useState(false)
  // Selected items in the order they were selected. The last one is the primary item, which the panels edit.
  const [ids, setIds] = useState<string[]>([]),
    [tool, setTool] = useState('Clip'),
    [blade, setBlade] = useState(false)
  const [clipboard, setClipboard] = useState<Copied | null>(null)
  /** The item whose attributes were copied, and the groups to choose from while the dialog is open. */
  const [attributes, setAttributes] = useState<AnyItem | null>(null)
  const [offered, offer] = useState<AttributeGroup[] | null>(null)
  const itemMenu = useRef<ItemMenuHandle>(null)
  const openFile = useRef<HTMLInputElement>(null)

  const [busy, wait] = useState('Opening your studio…'),
    [msg, say] = useState('')
  const [modal, open] = useState<'export' | 'files' | 'help' | 'settings' | ''>('')
  const [recent, list] = useState<Awaited<ReturnType<typeof projects>>>([]), [unlisted, setUnlisted] = useState(false)
  const readList = async () => {
    try {
      list(await projects())
      setUnlisted(false)
    } catch {
      setUnlisted(true)
    }
  }
  const draftFolder = useDraftFolder(p, ready, modal === 'files', recent, say)
  const [drag, dragging] = useState(false),
    [mobile, tab] = useState('preview')
  const abort = useRef<AbortController | null>(null)
  const [layout, chooseLayout] = useLayout()
  const [hovering, setHovering] = useStoredChoice<'on' | 'off'>('mattcut-hover-preview', { on: '', off: '' }, 'off')
  const [quality, setQuality] = useStoredChoice<PreviewQuality>('mattcut-preview-quality', previewQualities, 'auto')
  const [scrubSound, setScrubSound] = useStoredChoice<'on' | 'off'>('mattcut-scrub-sound', { on: '', off: '' }, 'off')
  /** What the output device says before the first project is open, because opening one clears the notice. */
  const early = useRef<string | undefined>('')
  const output = useOutputDevice((message) => {
    if (early.current === undefined) say(message)
    else early.current = message
  })
  const copies = useCopies(p, say)
  const [angleView, setAngleView] = useStoredChoice<'on' | 'off'>('mattcut-angles', { on: '', off: '' }, 'off')
  /** Switches of the angle during playback. They become cuts when it stops. */
  const [switches, setSwitches] = useState<Switch[]>([])
  /** The project as it plays. The angle of a switch goes on until the next one. */
  const live = useMemo(() => (switches.length ? applySwitches(p, switches, Infinity) : p), [p, switches])
  const playhead = useRef(0)
  useParts(live, playhead)
  const { canvas, showAngles, backward, play, reverse, stop, seek, scrub, peek, time, playing, mute, toggleMute, problem } = usePlayer(live, quality, output, (e) => {
    error(e)
    checkFiles()
  }, checkFiles)
  /** Brings back what cannot be read any more. What has no copy is told by the next save. */
  function checkFiles() {
    session.checkFiles().catch(() => {})
  }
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
  /** Moves the playhead, also right after an edit, when the player does not have the new project yet. */
  const goTo = (t: number) => { seek(t, session.project) }
  /** Moves the playhead. A single shot of the main track gives way to the one at the new time. */
  const jump = (t: number, move: (t: number) => void = goTo) => {
    const next = restAt(p, t)
    if (chosen.length === 1 && primary && isShot(primary) && !primary.track)
      setIds([atTime(p.segments, next)?.id ?? ''])
    move(next)
  }
  /** The playhead and the selection as the session asks for them, also right after a change and before the next render. */
  const cursor = useRef<Cursor>({ time, ids })
  cursor.current = { time, ids }
  /** Moves the playhead with a change of the project. */
  const place = (t: number) => {
    cursor.current = { ...cursor.current, time: seek(t, session.project) }
  }
  session.view = {
    cursor: () => cursor.current,
    report: say,
    replaced: (copies, withCopies) => setClipboard((copied) => copied && copiedWith(copied, copies, withCopies)),
    // An edit during playback ends it. The switches until then are a step of their own.
    cuts(previous, next, t) {
      if (!playing || !switches.length) return
      setSwitches([])
      const own = currentSequence(previous).id, { activeSequence } = next
      return {
        step: withCuts(previous),
        project: own === currentSequence(next).id ? withCuts(next)
          : { ...switchSequence(withCuts(switchSequence(next, own, t)), currentSequence(next).id, time), activeSequence },
      }
    },
  }
  /** Dragging the playhead and stepping by frames can be heard. */
  const hear = (t: number) => {
    let settled = true
    jump(t, scrubSound === 'on' ? (at) => { settled = scrub(at) } : goTo)
    return settled
  }
  const keyboardFocus = useRef(false)
  /** Every edit goes through here. Returns false when it would change something locked. */
  function edit(n: Project, t = time, removed = 0): boolean {
    if (n === p) return true
    try {
      removed += session.edit(p, n, t).removed
    } catch (e) {
      error(e)
      return false
    }
    if (currentSequence(n).id !== currentSequence(p).id) {
      setIds([])
      setTool('Clip')
    }
    place(Math.min(t, session.project.duration))
    tellRemoved(removed)
    return true
  }
  function tellRemoved(removed: number) {
    if (removed) say(`Removed ${removed} linked ${removed === 1 ? 'item' : 'items'}.`)
  }
  /** Runs a command for a button, a key or a panel. `then` shows what follows from the result, together with the change itself. */
  const act = (name: string, values: Values, then?: (result: Result) => void) =>
    session.run(name, values, 'person', (result) => {
      if (result.changed) place(Math.min(result.time ?? time, session.project.duration))
      tellRemoved(result.removed)
      then?.(result)
    }).catch(error)
  const editMain: EditMain = (n, t, own, trimmed) => {
    const { project, removed } = followMain(p, n, own, trimmed)
    return edit(project, t, removed)
  }
  function history(undo: boolean) {
    if (playing && switches.length) {
      // Taking back switches that are not cuts yet. Redo makes them.
      if (undo) session.offer(withCuts(p))
      setSwitches([])
      stop()
      return
    }
    if (!(undo ? session.canUndo : session.canRedo)) return
    void session.run(undo ? 'undo' : 'redo', {}, 'person', ({ cursor }) => {
      const next = session.project, chosen = cursor?.ids ?? []
      if (currentSequence(next).id !== currentSequence(p).id) setTool('Clip')
      place(Math.min(cursor?.time ?? time, next.duration))
      setIds(chosen)
      showPanel(allItems(next).find((item) => item.id === chosen.at(-1)))
    }).catch(error)
  }
  const ask = (way: Leaving) => new Promise<boolean | undefined>((done) => setQuestions((all) => [...all, { way, done }]))
    .finally(() => setQuestions((all) => all.filter((one) => one.way !== way)))
  /** Saves the open project before another one opens or a person logs out. When that fails the person decides. Says whether the changes are given up. */
  async function mayLeave(way: 'open' | 'logout' = 'open'): Promise<boolean> {
    if (!session.ready || (await session.saved().then(() => true, () => false))) return false
    const lose = await ask(way)
    // The project stays, and there is nothing to say.
    if (lose === undefined) throw Error('')
    return lose
  }
  /** Makes at once an edit of what is one already for the person: a number still being typed, and the angle switches of a playback. */
  const settle = useRef(() => {})
  settle.current = () => {
    if (document.activeElement instanceof HTMLInputElement) document.activeElement.blur()
    if (playing && switches.length) flushSync(stop)
  }
  /** Saves the open project before the window closes, and says whether it may. A question that came for a moment would only flicker. */
  const mayClose = () => (closing.current ??= Promise.race([session.saved().then(() => true, () => false), new Promise<void>((late) => setTimeout(late, 300))])
    .then(async (saved) => saved || (await ask('close')) !== undefined)
    .finally(() => { closing.current = undefined }))
  async function logOut() {
    setLoggingOut(true)
    try {
      const lose = await mayLeave('logout')
      await signOut(() => { givenUp.current = lose })
    } catch (e) {
      error(e)
    }
    setLoggingOut(false)
  }
  /** Saves the open project, or throws what the notice says. */
  const saveNow = () => session.saved().catch((e) => { throw session.trouble ? Error(session.trouble.text) : e })
  /** Opens a project in place of the present one, which is saved before. In the desktop app a command has finished with the new one. */
  async function project(n: Project, revision?: number, panel: typeof modal = '', lose?: boolean) {
    lose ??= await mayLeave()
    if (desk) return desk.open(n.id, () => show(n, revision, panel), lose)
    if (session.ready && !lose) await saveNow()
    show(n, revision, panel)
  }
  function show(n: Project, revision?: number, panel: typeof modal = '') {
    session.open(n, revision)
    setUnread(false)
    place(currentSequence(session.project).playhead)
    setIds([])
    setTool('Clip')
    setClipboard(null)
    setAttributes(null)
    say(
      n.clips.some((c) => c.offline)
        ? offlineMedia
        : '',
    )
    open(panel)
    tab('preview')
  }
  function error(e: unknown) {
    if (e instanceof CommandError && e.problems) setProblems(e.problems)
    else say(e instanceof Error ? e.message : 'Could not complete this action.')
  }
  async function run(name: string, fn: () => Promise<unknown>) {
    stop()
    working.current = name
    wait(name)
    try {
      await fn()
    } catch (e) {
      error(e)
    } finally {
      working.current = ''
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
  /** Opens the last project, or the sample when there is none. Without an answer to that nothing is opened, saved or removed. */
  async function start(asked?: string) {
    await run('Opening your studio…', async () => {
      let last = asked
      try {
        last ??= (await latestDraft())?.id
      } catch {
        setUnread(true)
        return
      }
      void removeExpired(removeAll).catch(() => {}).then(startVersions).catch(() => {})
      try {
        if (last) await openDraft(last)
        else await project(await demo())
      } catch (e) {
        await project(newProject())
        say(
          e instanceof Kept || (e instanceof Error && e.message === newerVersion)
            ? e.message
            : 'Could not load the last edit. Import media or reopen a saved project.',
        )
      }
    })
    if (session.ready) tellEarly()
  }
  /** Goes on with an empty project after the search failed. What a start removes for good stays then. */
  async function startEmpty() {
    await run('Opening your studio…', () => project(newProject()))
    tellEarly()
  }
  function tellEarly() {
    const message = early.current
    early.current = undefined
    if (message) say((shown) => (shown ? shown + ' ' + message : message))
  }
  useEffect(() => {
    // The desktop app was started for this project.
    const asked = desk && new URLSearchParams(location.search).get('project')
    if (asked) window.history.replaceState(null, '', location.pathname)
    if (desk) host.attach({ session, busy: () => desk.busy || pressed.current || !!working.current, open: (id) => openAsked.current(id), settle: () => settle.current(), mayClose })
    beforeReload(() => (settle.current(), session.saved()).catch(() => session.until((state) => state === 'saved')))
    void start(asked || undefined)
  }, [])
  useEffect(() => {
    // In the desktop app this would keep the window open without a word.
    if (isDesktop) return
    const keep = (e: BeforeUnloadEvent) => {
      settle.current()
      if (session.saveState !== 'saved' && !givenUp.current) e.preventDefault()
    }
    addEventListener('beforeunload', keep)
    return () => removeEventListener('beforeunload', keep)
  }, [])
  const read = (id: string, lose?: boolean) => (desk ? desk.read(id, restore, lose) : restore(id))
  async function openDraft(id: string, panel?: typeof modal, may = mayLeave) {
    const lose = await may(), draft = await read(id, lose)
    await project(draft.project, draft.revision, panel, lose)
  }
  /** Opens a project for a command, which gets the error too. Nobody is asked, so changes that cannot be saved keep the present one open. */
  const openAsked = useRef(async (_id: string) => {})
  openAsked.current = async (id) => {
    let failed: unknown
    await run('Opening draft…', () => openDraft(id, '', async () => false).catch((e) => {
      failed = e
      throw e
    }))
    if (failed) throw failed
  }
  const own = (id: string, work: () => Promise<void>) => (desk ? desk.own(id, work) : work())
  const removeAll = async (ids: string[]) => {
    if (!desk) return removeForGood(ids)
    for (const id of ids) await own(id, () => removeForGood([id]))
  }
  /** Puts a version back in the window. When that fails the Projects dialog stays open and says why. */
  async function restoreVersion(id: string, version: string, at: string) {
    if (session.project.id !== id) await openDraft(id, 'files')
    stop()
    await session.restore(version)
    place(Math.min(session.view.cursor().time, session.project.duration))
    setIds([])
    open('')
    say(`Version of ${at} restored. Undo takes it back.`)
  }
  const latestDraft = async () => (await projects()).find(({ original, deleted }) => !original && !deleted)
  /** After the open project was deleted. The dialog stays open. */
  async function leaveDeleted() {
    try {
      const last = await latestDraft(), next = last ? await read(last.id) : { project: newProject(), revision: 0 }
      // The list is read right after this, and has to find the new project.
      if (!last) await saveProject(next.project)
      await project(next.project, next.revision, 'files', true)
    } catch (e) {
      await project(newProject(), 0, 'files', true)
      error(e)
    }
  }
  useEffect(() => {
    if (!msg) return
    const timer = setTimeout(() => say(''), 5200)
    return () => clearTimeout(timer)
  }, [msg])
  useEffect(() => {
    // An edit of the person sets the playhead itself. A command moves it only when the project ends before it.
    if (session.origin === 'command' && !playing && time > p.duration) place(p.duration)
  }, [p])
  useEffect(() => (playing ? undefined : session.savePlayhead()), [p, ready, time, playing])
  useEffect(() => {
    const finish = () => session.endGesture()
    const press = ({ type, target }: Event) => {
      // A drag begins with the blur of another element.
      if (type !== 'blur' || target === window) pressed.current = type === 'pointerdown'
    }
    const presses = ['pointerdown', 'pointerup', 'pointercancel', 'blur']
    for (const name of presses) window.addEventListener(name, press, true)
    window.addEventListener('pointerup', finish, true)
    window.addEventListener('pointercancel', finish, true)
    window.addEventListener('keyup', finish)
    window.addEventListener('blur', finish)
    const retry = () => session.retry()
    window.addEventListener('focus', retry)
    return () => {
      window.removeEventListener('focus', retry)
      for (const name of presses) window.removeEventListener(name, press, true)
      window.removeEventListener('keyup', finish)
      window.removeEventListener('blur', finish)
      window.removeEventListener('pointerup', finish, true)
      window.removeEventListener('pointercancel', finish, true)
    }
  }, [])
  function addLinked(items: Media[]) {
    if (!items.length) return
    void run('Reading footage…', async () => {
      const base = replacesSample(p, await sampleSong(p)) ? withoutSample(p) : p
      const next = { ...base, clips: [...base.clips, ...items] }
      if (!edit(mainLocked(p) ? next : append(next, items))) return
      setTool('Clip')
      setIds([])
    })
  }
  async function add(files: File[]) {
    if (busy || modal || unread) return
    if (!files.length) {
      say('No supported videos or photos in this folder.')
      return
    }
    const packaged = files.find((f) => /\.mattcut$/i.test(f.name))
    if (packaged) {
      await run('Opening project…', async () => project(await unpackProject(packaged)))
      return
    }
    await run(files.some(isMusic) ? 'Detecting beats…' : 'Reading footage…', () => {
      const { song } = p
      return act('import', { files }, ({ changed, ids, notes, problems }) => {
        setProblems(problems)
        if (!changed) return
        const next = session.project, added = new Set(ids), cue = next.texts?.find(({ id }) => added.has(id))
        setIds(cue ? [cue.id] : [])
        setTool(cue ? 'Text' : next.song && next.song !== song ? 'Beat Cut' : 'Clip')
        say(notes.join(' ') || 'Media imported')
      })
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
    void act('split', { item: targets, at: time }, ({ ids }) => {
      // Those too close to an edge stay whole.
      const rights = [...ids]
      setIds(targets.map((id) => (canSplit(items.get(id)!, time) && rights.shift()) || id))
    })
  }
  /** Cuts one item, or everything that is not locked. */
  function cut(at: number, id?: string) {
    if (id && !canSplit(items.get(id)!, at)) return
    void act('split', id ? { item: id, at } : { all: true, at })
  }
  const trim: Trim = (edge, ripple) => {
    const item = primary ?? selected
    if (!item) return
    // The command can also make an item longer, which these buttons do not.
    if (time < item.start || time > item.end) say(`Move the playhead inside the selected ${isShot(item) ? 'shot' : 'item'}.`)
    else void act('trim', { item: item.id, [edge]: time, ripple })
  }
  function remove(ids = targets) {
    if (ids.length) void act('delete', { item: ids }, () => setIds([]))
  }
  const removeSource = (media: string) => void act('media remove', { media }, () => setIds([]))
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
  const insert = (media: string) => void act('add', { media }, ({ ids }) => {
    setIds(ids)
    setTool('Clip')
  })
  const overlay = (media: string) => void act('add', { media, overlay: true, at: time >= p.duration ? 0 : time }, ({ ids }) => {
    setIds(ids)
    setTool('Clip')
    tab('preview')
  })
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
    const other = p.segments[p.segments.indexOf(selected) + n]
    if (other && !other.locked) void act('move', { item: selected.id, swap: n > 0 ? 'next' : 'previous' })
  }
  /** Moves the selection by some frames. */
  function nudge(e: KeyboardEvent, frames: number) {
    if (!targets.length) return
    // While the key is held, only the first step goes into the history.
    if (!e.repeat) session.startGesture()
    // The command refuses to go before 0. With the keys the items stop there.
    const by = Math.max(frames / fps, -Math.min(...targets.map((id) => items.get(id)!.start)))
    void act('move', { item: targets, by }, () => setIds(targets))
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
  /** Marks go on the timeline without a stop of the playback. */
  const mark = (n: Project) => safe(() => session.mark(p, n))
  function marker() {
    const markers = p.markers ?? [],
      near = markerNear(markers, time, fps)
    const next = {
      ...p,
      markerDetails: p.markerDetails?.filter((m) => m.time !== near),
      markers:
        near === undefined ? [...markers, time].sort((a, b) => a - b) : markers.filter((t) => t !== near),
    }
    if (playing) mark(next)
    else edit(next)
  }
  const some = targets.map((id) => items.get(id)!)
  const inCompounds = some.some((item) => isShot(item) && isCompound(p, item))
  const blocked = !some.length || some.some((item) => isLocked(p, item))
  const ownTrack = p.tracks.find(({ id }) => some.length && id === (some.at(-1)!.track ?? 'main'))
  const flip = (key: 'hidden' | 'muted' | 'locked') => () => edit(patchTrack(p, ownTrack!.id, { [key]: !ownTrack![key] }))
  function freezeFrame() {
    const shot = videoUnder(p, primary && isShot(primary) ? primary : undefined, time)
    if (!shot) return say('Move the playhead over a video shot to freeze a frame.')
    const clip = clipOf(shot)
    if (clip.offline) return say(offlineMedia)
    const { revision } = session
    safe(() => {
      // Finds a lock before the reading starts.
      protect(p, freeze(p, shot, time, clip).project)
      void run('Freezing the frame…', async () => {
        const picture = await readFrame(clip, sourceTime(clip, shot, time))
        const still = await loadMedia(new File([picture], freezeName(clip.name, time, fps), { type: 'image/png' }))
        if (session.project.id !== p.id || session.revision !== revision) return URL.revokeObjectURL(still.url)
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
    if (playing) mark({ ...p, beats })
    else edit({ ...p, beats })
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
  async function saveFile() {
    // A download reads the files only later, and nobody hears when it breaks off.
    const { now, whole } = await session.checkFiles().catch((e) => { if (!(e instanceof MissingFiles)) throw e })
      .then(async () => ({ now: session.project, whole: await forProjectFile(session.project, true) }))
      .catch((e: Error) => { throw Error(noProjectFile(e.message)) })
    downloadBlob(
      await packageProject(withSequenceTime(withCuts(whole), time)),
      (now.name.trim() || 'MattCut') + '.mattcut',
    )
  }
  /** The project with stored copies in place of files that cannot be read any more. */
  const readable = () => session.checkFiles().then(() => session.project, () => session.project)
  const saveCopy = () => run('Packaging media…', saveFile)
  async function duplicate() {
    // The copy has no record yet in which its files could be found, so they are looked after here.
    await session.checkFiles().then(() => session.saved()).catch(() => { throw Error(notDuplicated) })
    const { project: now } = session
    await project({ ...now, id: uid(), upgradedFrom: undefined, name: now.name + ' copy' })
  }
  function openProjects() {
    stop()
    open('files')
    void readList()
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
  function toTrack(track: 'up' | 'down') {
    if (targets.length) void act('move', { item: targets, track }, () => setIds(targets))
  }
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
    back: () => hear(stepFrom(fps, time, -1)),
    on: () => hear(stepFrom(fps, time, 1)),
    backFar: () => hear(stepFrom(fps, time, -step)),
    onFar: () => hear(stepFrom(fps, time, step)),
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
    trackUp: () => toTrack('up'),
    trackDown: () => toTrack('down'),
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
      if (modal || busy || unread || typing(e.target) || e.key === 'Tab') return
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
    startKeys: () => session.startGesture(),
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
    const frame = pictureAt(fps, t)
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
          onChange={(e) => void act('project set', { ratio: e.target.value })}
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
        goTo(Math.max(0, shot.start - 0.5))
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
        seek: goTo,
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
        if ((e.target as HTMLElement).closest('.visual-placement,input[type="range"]')) session.startGesture()
        else session.endGesture()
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
        <div className={saved === notSaved ? 'saved not-saved' : 'saved'} title="Stored in this browser on this device">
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
        <button title={hint('Undo', 'undo')} disabled={!session.canUndo} onClick={() => history(true)}>
          <Undo2 />
        </button>
        <button title={`Redo (${allKeysOf('redo')})`} disabled={!session.canRedo} onClick={() => history(false)}>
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
              <LinkedMedia p={p} edit={edit} report={say} fail={setProblems} add={addLinked} unreadable={draftFolder.unreadable} relinked={draftFolder.relinked} />
              <Slots
                p={p}
                edit={edit}
                report={say}
                fail={setProblems}
                frame={(id, t) => {
                  goTo(t)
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
        <div className="notices">
          {/* A panel is not covered for as long as the trouble lasts. */}
          {trouble && !modal && (
            <div className="notice" role="status">
              <span>{trouble.text}</span>
              <button className="soft" onClick={() => session.retry()}>
                Try again
              </button>
              {trouble.asFile && (
                <button className="soft" onClick={() => void saveCopy()}>
                  Save as file
                </button>
              )}
            </div>
          )}
          {msg && (
            <div className="notice" role="status">
              <span>{msg}</span>
              <button title="Dismiss" onClick={() => say('')}>
                <X size={14} />
              </button>
            </div>
          )}
        </div>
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
          seek: goTo,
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
                    maxLength={nameLimit}
                    onChange={({ target: { value: name } }) => (name ? void session.run('project rename', { name }).catch(error) : session.rename(name))}
                  />
                </label>
                <div className="filetools">
                  <label>
                    Canvas resolution
                    <select
                      value={p.resolution ?? 720}
                      onChange={(e) => void act('project set', { resolution: e.target.value })}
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
                    <select value={fps} onChange={(e) => void act('project set', { fps: e.target.value })}>
                      {frameRates.map((rate) => (
                        <option key={rate} value={rate}>
                          {rate} fps
                        </option>
                      ))}
                    </select>
                  </label>
                </div>
                <div className="filetools timeline-prefs">
                  <NumberSetting label="Still duration (s)" value={p.stillSeconds ?? 5} limits={stillLimits} change={(stillSeconds) => void act('project set', { stillSeconds })} />
                  <NumberSetting label="Frame jump" value={p.frameStep ?? 5} limits={jumpLimits} change={(frameStep) => void act('project set', { frameStep })} />
                </div>
                <div className="filetools">
                  <button className="primary" onClick={() => void project(newProject()).catch(error)}>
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
                    onClick={() => void duplicate().catch(error)}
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
                <Templates p={p} project={project} readable={readable} report={say} />
                <ProjectList
                  drafts={recent}
                  unread={unlisted}
                  current={p.id}
                  inFolder={draftFolder.connected}
                  open={(id) => void run('Opening draft…', () => openDraft(id))}
                  own={own}
                  removeForGood={removeAll}
                  restoreVersion={restoreVersion}
                  leave={leaveDeleted}
                  save={saveNow}
                  refresh={readList}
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
                            disabled={!!busy || loggingOut}
                            onClick={() => void logOut()}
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
                <a target="_blank" rel="noopener" href="/mattcut/THIRD-PARTY-NOTICES.txt">
                  Licences <ArrowUpRight size={14} />
                </a>
              </>
            )}
            {modal === 'export' && <ExportPanel p={p} setFps={(fps) => void act('project set', { fps })} report={say} abort={abort} close={close} readable={readable} />}
          </section>
        </div>
      )}
      {unread && <UnreadProjects busy={!!busy} retry={() => void start()} startEmpty={() => void startEmpty()} />}
      {questions.map(({ way, done }) => <LeaveDialog key={way} way={way} name={p.name || 'Untitled edit'} session={session} saveFile={saveFile} done={done} />)}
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
