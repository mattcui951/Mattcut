import { useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { isDesktop, privateSite, releasePage, signOut, subscribeUpdates, updateReady } from './updates'
import {
  ArrowUpRight,
  Check,
  ChevronDown,
  CircleHelp,
  Download,
  Expand,
  FolderOpen,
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
  Clapperboard,
  Copy,
  Save,
  FolderOpen as OpenFile,
  ChevronRight,
} from 'lucide-react'
import { Placement, pipDefaults } from './visual'
import { readCaptions } from './caption-files'
import { ExportPanel } from './ExportPanel'
import { LinkedMedia } from './LinkedMedia'
import { Capture } from './Capture'
import { useDraftFolder } from './DraftFolder'
import { followMain, timed, assertEditable, patchShot, stepLayer } from './editing'
import { copyItems, duplicateItems, pasteAttributes, pasteItems, sharedGroups, type AttributeGroup, type Copied } from './clipboard'
import { AttributesDialog } from './AttributesDialog'
import { downloadBlob, newerVersion, packageProject, unpackProject } from './portable'
import { Timeline } from './Timeline'
import { adjacentMarker, markerNear } from './markers'
import { Templates, Slots } from './TemplatePicker'
import { templateSlots } from './templates'
import { currentSequence, withSequenceTime, usesClipInOtherSequence } from './sequences'
import { canSplit, nudgeItems, splitItems, stepItems, swapShots, trimTo, underPlayhead } from './items'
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
  restore,
  saveProject,
  uid,
  type Project,
  type Media,
} from './project'
import { usePlayer } from './player'
import { useStoredChoice } from './choice'
import { ItemMenu, type Command, type ItemMenuHandle } from './ItemMenu'
import { isMac } from './popover'
import {
  allItems, groupItems, isShot, isText, removeItems, selectAll, toggleItems, ungroupItems, wholeGroups, type AnyItem,
} from './selection'
import { SelectionBar } from './SelectionBar'
import { canHide, canMute } from './TrackLabel'
import { isLocked, mainLocked, patchTrack, protect, settle } from './tracks'
import { previewDimensions, previewQualities, type PreviewQuality } from './render'

import { exportDimensions, resolutions, type Resolution, type Segment } from './model'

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
  const [modal, open] = useState<'export' | 'files' | 'help' | ''>('')
  const [recent, list] = useState<Awaited<ReturnType<typeof projects>>>([])
  const [drag, dragging] = useState(false),
    [mobile, tab] = useState('preview')
  const past = useRef<Project[]>([]),
    future = useRef<Project[]>([]),
    abort = useRef<AbortController | null>(null)
  const [hovering, setHovering] = useStoredChoice<'on' | 'off'>('mattcut-hover-preview', { on: '', off: '' }, 'off')
  const [quality, setQuality] = useStoredChoice<PreviewQuality>('mattcut-preview-quality', previewQualities, 'auto')
  const { canvas, play, reverse, stop, seek, peek, time, playing, mute, toggleMute, problem } = usePlayer(p, quality, error)
  const items = useMemo(() => new Map(allItems(p).map((item) => [item.id, item])), [p.segments, p.overlays, p.texts, p.audio])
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
  const jump = (t: number) => {
    const next = clamp(t, 0, p.duration)
    if (chosen.length === 1 && primary && isShot(primary) && !primary.track)
      setIds([atTime(p.segments, next)?.id ?? ''])
    seek(next)
  }
  // Drafts that were saved at least once since the page was opened.
  const stored = useRef(new Set<string>())
  const changed = useRef(0),
    keyboardFocus = useRef(false)
  /** Every edit goes through here. Returns false when it would change something locked. */
  function edit(n: Project, t = time): boolean {
    if (n === p) return true
    if (currentSequence(n).id !== currentSequence(p).id) {
      gesture.current = 'idle'
      setIds([])
      setTool('Clip')
    } else {
      try {
        protect(p, n)
      } catch (e) {
        error(e)
        return false
      }
      n = settle(p, n)
    }
    n = timed(n)
    seek(Math.min(t, n.duration))
    if (gesture.current !== 'moving') {
      cursors.current.set(p, { time, ids })
      past.current = [...past.current.slice(-39), p]
    }
    if (gesture.current === 'start') gesture.current = 'moving'
    future.current = []
    set(n)
    return true
  }
  const editMain: EditMain = (n, t, own, trimmed) => {
    const { project, removed } = followMain(p, n, own, trimmed)
    if (!edit(project, t)) return false
    if (removed) say(`Removed ${removed} linked ${removed === 1 ? 'item' : 'items'}.`)
    return true
  }
  function history(undo: boolean) {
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
        ? 'Video unavailable here. Relink it in Media or try Chrome. Only a still preview is shown.'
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
    void run('Opening your studio…', async () => {
      const last = (await projects().catch(() => [])).find(({ original }) => !original)
      try {
        project(last ? await restore(last.id) : await demo())
      } catch (e) {
        project(blank())
        say(
          e instanceof Error && e.message === newerVersion
            ? newerVersion
            : 'Could not load the last edit. Import media or reopen a saved project.',
        )
      }
    })
  }, [])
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
        if (!/^(video|image)\//.test(f.type) && !f.name.match(/\.(mp4|mov|mkv|webm|png|jpe?g|webp)$/i)) {
          bad.push(f.name)
          continue
        }
        try {
          loaded.push(await loadMedia(f))
        } catch {
          bad.push(f.name)
        }
      }
      let song = p.song
      if (music.length) {
        try {
          song = await loadSong(music[0])
        } catch {
          bad.push(music[0].name)
        }
      }
      const cues = []
      for (const sub of subtitles) {
        try {
          cues.push(...(await readCaptions(sub)))
        } catch {
          bad.push(sub.name)
        }
      }
      if (!loaded.length && song === p.song && !cues.length)
        throw Error('No playable files found. Try H.264 MP4, JPEG, MP3 or WAV.')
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
        bad.length ? 'Skipped ' + bad.join(', ') : '',
        music.length > 1 ? 'Only the first song was used. Add more tracks from Audio.' : '',
        sample ? 'Sample footage replaced. Undo to restore.' : '',
        loaded.length && mainLocked(p) ? 'Video track locked. Footage added to Media.' : '',
        replaced && !next.beats.length
          ? 'No beats found. Use M to mark beats.'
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
    if (seg && p.clips.some((c) => c.id === clipId))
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
  function nudge(e: KeyboardEvent, direction: 1 | -1) {
    e.preventDefault()
    if (!targets.length) return
    // While the key is held, only the first step goes into the history.
    if (!e.repeat) gesture.current = 'start'
    const dt = (direction * (e.shiftKey ? (p.frameStep ?? 5) : 1)) / fps
    safe(() => editMain(nudgeItems(p, targets, dt), time, targets) && setIds(targets))
  }

  function relink(id: string, file: File) {
    void run('Relinking media…', async () => {
      const source = await loadMedia(file)
      const clips = p.clips.map((c) => (c.id === id ? { ...source, id } : c))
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
  const blocked = !some.length || some.some((item) => isLocked(p, item))
  const ownTrack = p.tracks.find(({ id }) => some.length && id === (some.at(-1)!.track ?? 'main'))
  const flip = (key: 'hidden' | 'muted' | 'locked') => () => edit(patchTrack(p, ownTrack!.id, { [key]: !ownTrack![key] }))
  const ctrl = isMac ? '⌘' : 'Ctrl+'
  const commands = {
    split: { label: 'Split', keys: 'B', off: !some.some((item) => canSplit(item, time)) || some.some((item) => isLocked(p, item) && canSplit(item, time)), run: split },
    splitAll: {
      label: 'Split all tracks', keys: (isMac ? '⇧⌘' : 'Ctrl+Shift+') + 'B', off: !underPlayhead(p, time).length, run: () => cut(time),
    },
    cut: { label: 'Cut', keys: ctrl + 'X', off: blocked, run: () => copy(true) },
    copy: { label: 'Copy', keys: ctrl + 'C', off: !some.length, run: () => copy() },
    paste: { label: 'Paste', keys: ctrl + 'V', off: !clipboard, run: () => paste() },
    duplicate: { label: 'Duplicate', keys: ctrl + 'D', off: !some.length, run: () => paste(true) },
    copyAttributes: { label: 'Copy attributes', keys: (isMac ? '⌥⌘' : 'Ctrl+Alt+') + 'C', off: !some.length, run: copyAttributes },
    pasteAttributes: {
      label: 'Paste attributes', keys: (isMac ? '⌥⌘' : 'Ctrl+Alt+') + 'V', off: blocked || !attributes || !sharedGroups(p, attributes, targets).length,
      run: () => offer(sharedGroups(p, attributes!, targets)),
    },
    group: {
      label: 'Group', keys: ctrl + 'G',
      off: blocked || some.length < 2 || (!!some[0].group && some.every(({ group }) => group === some[0].group)),
      run: () => edit(groupItems(p, targets)),
    },
    ungroup: {
      label: 'Ungroup', keys: (isMac ? '⇧⌘' : 'Ctrl+Shift+') + 'G', off: blocked || !some.some(({ group }) => group),
      run: () => edit(ungroupItems(p, targets)),
    },
    disable: {
      label: some.length && some.every(({ disabled }) => disabled) ? 'Enable' : 'Disable', keys: 'V', off: blocked,
      run: () => edit(toggleItems(p, targets, 'disabled')),
    },
    lock: { label: some.length && some.every(({ locked }) => locked) ? 'Unlock' : 'Lock', keys: 'L', off: !some.length, run: () => lock() },
    all: { label: 'Select all', keys: ctrl + 'A', off: !items.size, run: () => choose(selectAll(p)) },
    before: { label: 'Select everything before the playhead', off: !items.size, run: () => choose(selectAll(p, 'before', time)) },
    after: { label: 'Select everything after the playhead', off: !items.size, run: () => choose(selectAll(p, 'after', time)) },
    hide: { label: ownTrack?.hidden ? 'Show track' : 'Hide track', off: !ownTrack || !canHide(ownTrack), run: flip('hidden') },
    mute: { label: ownTrack?.muted ? 'Unmute track' : 'Mute track', off: !ownTrack || !canMute(ownTrack), run: flip('muted') },
    lockTrack: { label: ownTrack?.locked ? 'Unlock track' : 'Lock track', off: !ownTrack, run: flip('locked') },
    remove: { label: 'Delete', keys: 'Delete', off: blocked, run: () => remove() },
  } satisfies Record<string, Command>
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
        await packageProject(withSequenceTime(p, time)),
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
  useEffect(() => {
    function key(e: KeyboardEvent) {
      if (e.key === 'Tab') keyboardFocus.current = true
      if (e.key === 'Escape') {
        setBlade(false)
        close()
        return
      }
      if (modal || busy || typing(e.target)) return
      const k = e.key.toLowerCase()
      if (k === 'home' || k === 'end' || (e.metaKey && (k === 'arrowleft' || k === 'arrowright'))) {
        e.preventDefault()
        jump(k === 'home' || k === 'arrowleft' ? 0 : p.duration)
        return
      }
      if (e.altKey && (k === 'arrowup' || k === 'arrowdown')) {
        e.preventDefault()
        if (e.shiftKey) {
          if (targets.length) safe(() => editMain(stepItems(p, targets, k === 'arrowup' ? 1 : -1), time, targets) && setIds(targets))
          return
        }
        const target = adjacentMarker(
          (p.markers ?? []).filter((m) => m <= p.duration),
          time,
          k === 'arrowup' ? -1 : 1,
        )
        if (target !== undefined) jump(target)
        return
      }
      if (k === 'contextmenu' || (k === 'f10' && e.shiftKey)) {
        const target = e.target as HTMLElement
        if (target.closest('.flag')) return
        e.preventDefault()
        const focused = target.closest<HTMLElement>('[data-item]')
        const anchor = focused ?? document.querySelector(`[data-item="${CSS.escape(targets.at(-1) ?? '')}"]`) ?? document.querySelector('.timeline')!
        openMenu(anchor.getBoundingClientRect(), focused?.dataset.item)
        return
      }
      if (e.ctrlKey || e.metaKey) {
        if (k === 'a' || k === 'g') {
          e.preventDefault()
          // The command itself reports a locked item.
          if (k === 'a') perform(commands.all)
          else if (e.shiftKey) commands.ungroup.run()
          else if (some.length > 1) commands.group.run()
          return
        }
        // With Alt the letter itself can differ from the key.
        if (e.altKey && (e.code === 'KeyC' || e.code === 'KeyV')) {
          e.preventDefault()
          perform(e.code === 'KeyC' ? commands.copyAttributes : commands.pasteAttributes)
          return
        }
        if (['x', 'c', 'v', 'd', 's'].includes(k)) {
          e.preventDefault()
          if (k === 's') void saveCopy()
          else if (k === 'x' || k === 'c') copy(k === 'x')
          else paste(k === 'd')
          return
        }
        if (k === 'z' || (k === 'y' && e.ctrlKey)) {
          e.preventDefault()
          history(k === 'z' && !e.shiftKey)
        } else if (k === 'b') {
          e.preventDefault()
          if (e.shiftKey) commands.splitAll.run()
          else split()
        }
        return
      }
      if (k === ' ') {
        if (e.target instanceof HTMLButtonElement && keyboardFocus.current) return
        e.preventDefault()
        if (!e.repeat) void play()
      }
      if (k === 'arrowleft' || k === 'arrowright') {
        e.preventDefault()
        const d = k === 'arrowleft' ? -1 : 1
        if (e.shiftKey) next(d)
        else jump(time + (d * (e.altKey ? (p.frameStep ?? 5) : 1)) / fps)
      }
      if (!e.repeat && !e.altKey) {
        if (k === 'j') reverse()
        if (k === 'k') stop()
        if (k === 'p') {
          stop()
          void play()
        }
      }
      if (!e.altKey && (e.code === 'Comma' || e.code === 'Period')) nudge(e, e.code === 'Comma' ? -1 : 1)
      if (k === 'm' && !e.repeat) {
        if (e.shiftKey || !p.song) marker()
        else beat()
      }
      if (k === '[' || k === 'q') trim('start', k === 'q')
      if (k === ']' || k === 'w') trim('end', k === 'w')
      if (k === 'a') setBlade(false)
      if (k === 'c') setBlade(true)
      if (k === 's' && !e.repeat) setHovering(hovering === 'on' ? 'off' : 'on')
      if (k === 'b') split()
      if (k === 'l' && !e.repeat) perform(commands.lock)
      if (k === 'v' && !e.repeat && some.length) commands.disable.run()
      if (k === 'delete' || k === 'backspace') remove()
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  })
  const [rw, rh] = p.ratio.split(':').map(Number)
  const { width, height } = previewDimensions(p.ratio, p.resolution ?? 720, quality)
  const frameCode = (t: number) => {
    // Repeated jumps can end a hair before a whole second.
    const frame = Math.floor(t * fps + 1e-6)
    return clock(Math.floor(frame / fps)) + ':' + String(frame % fps).padStart(2, '0')
  }
  const draft = (r: (typeof recent)[number]) => (
    <button key={r.id} onClick={() => void run('Opening draft…', async () => project(await restore(r.id)))}>
      <FolderOpen />
      <span>{r.name || 'Untitled edit'}</span>
      {r.id === p.id ? <Check /> : <ChevronRight />}
    </button>
  )
  const upload = () =>
    document.querySelector<HTMLInputElement>('[aria-label="Import footage and music"]')?.click()
  return (
    <div
      className={'app mobile-' + mobile}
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
        <button title="Undo (Ctrl+Z)" disabled={!past.current.length} onClick={() => history(true)}>
          <Undo2 />
        </button>
        <button title="Redo (Ctrl+Y or Ctrl+Shift+Z)" disabled={!future.current.length} onClick={() => history(false)}>
          <Redo2 />
        </button>
        <i className="divider" />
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
              <LinkedMedia p={p} edit={edit} report={say} add={addLinked} />
              <Slots
                p={p}
                edit={edit}
                report={say}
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
          remove={removeSource}
          removeSong={() => edit({ ...p, song: null, beats: [], duration: p.segments.at(-1)?.end ?? 0 })}
        />
        <section className="viewer">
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
              aria-label="Canvas aspect ratio"
              value={p.ratio}
              onChange={(e) => edit({ ...p, ratio: e.target.value as Project['ratio'] })}
            >
              {['16:9', '9:16', '1:1'].map((r) => (
                <option key={r}>{r}</option>
              ))}
            </select>
          </header>
          <div className="preview">
            <div
              className="frame"
              style={{ width: 'min(100cqw, ' + (100 * rw) / rh + 'cqh)', aspectRatio: rw + '/' + rh }}
              hidden={!visible || !!problem}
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
          <div className="transport">
            <div className="mono times">
              {frameCode(time)} <span>/ {frameCode(p.duration)}</span>
            </div>
            <div className="transport-buttons">
              <button title="Previous cut (Shift+Left)" onClick={() => next(-1)}>
                <SkipBack size={15} fill="currentColor" />
              </button>
              <button
                className="play"
                title={playing ? 'Pause (Space)' : 'Play (Space)'}
                disabled={!p.duration}
                onClick={() => void play()}
              >
                {playing ? <Pause size={17} fill="currentColor" /> : <Play size={17} fill="currentColor" />}
              </button>
              <button title="Next cut (Shift+Right)" onClick={() => next(1)}>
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
                  else void document.querySelector('.viewer')?.requestFullscreen?.().catch(error)
                }}
              >
                <Expand />
              </button>
            </div>
          </div>
        </section>
        <Inspector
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
          }}
          lock={() => selected && lock([selected.id])}
          select={select}
          report={say}
          remove={() => selected && remove([selected.id])}
          duplicate={() => paste(true)}
          selection={
            chosen.length > 1 && (
              <SelectionBar
                count={chosen.length}
                commands={[
                  commands.group, commands.ungroup, commands.disable, commands.lock, commands.duplicate, commands.remove,
                  commands.copyAttributes, commands.pasteAttributes,
                ]}
              />
            )
          }
        />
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
        }}
        split={commands.split}
        {...{ blade, setBlade, cut, peek }}
        hovering={hovering === 'on'}
        setHovering={(on) => setHovering(on ? 'on' : 'off')}
        lock={commands.lock}
        remove={commands.remove}
        menu={
          <ItemMenu
            ref={itemMenu}
            groups={[
              [commands.split, commands.splitAll],
              [commands.cut, commands.copy, commands.paste, commands.duplicate, commands.copyAttributes, commands.pasteAttributes],
              [commands.group, commands.ungroup, commands.disable, commands.lock],
              [commands.all, commands.before, commands.after],
              [commands.hide, commands.mute, commands.lockTrack],
              [commands.remove],
            ]}
          />
        }
      />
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
          {p.clips.length} {p.clips.length === 1 ? 'source' : 'sources'}
        </span>
        <span>{p.ratio}</span>
        <div className="grow" />
        <span>Space · Play</span>
        <span>Shift+M · Marker</span>
        <span>B · Split</span>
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
            aria-label={modal === 'export' ? 'Export video' : modal === 'files' ? 'Projects' : 'Editor help'}
          >
            <header>
              <h2>
                {modal === 'export' ? 'Export video' : modal === 'files' ? 'Projects' : 'Editing in MattCut'}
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
                      {[24, 25, 30, 60].map((rate) => (
                        <option key={rate} value={rate}>
                          {rate} fps
                        </option>
                      ))}
                    </select>
                  </label>
                </div>
                <div className="filetools timeline-prefs">
                  <label>
                    Still duration (s)
                    <input
                      type="number"
                      min="0.1"
                      max="600"
                      step="0.1"
                      key={p.id + 'still'}
                      defaultValue={p.stillSeconds ?? 5}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') e.currentTarget.blur()
                      }}
                      onBlur={(e) => {
                        const value = e.currentTarget.valueAsNumber
                        if (!Number.isFinite(value) || value < 0.1 || value > 600)
                          e.currentTarget.value = String(p.stillSeconds ?? 5)
                        else if (value !== (p.stillSeconds ?? 5)) edit({ ...p, stillSeconds: value })
                      }}
                    />
                  </label>
                  <label>
                    Frame jump
                    <input
                      type="number"
                      min="1"
                      max="120"
                      step="1"
                      key={p.id + 'jump'}
                      defaultValue={p.frameStep ?? 5}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') e.currentTarget.blur()
                      }}
                      onBlur={(e) => {
                        const value = e.currentTarget.valueAsNumber
                        if (!Number.isInteger(value) || value < 1 || value > 120)
                          e.currentTarget.value = String(p.frameStep ?? 5)
                        else if (value !== (p.frameStep ?? 5)) edit({ ...p, frameStep: value })
                      }}
                    />
                  </label>
                </div>
                <div className="filetools">
                  <button className="primary" onClick={() => project(blank())}>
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
                {draftFolder}
                <Templates p={p} project={project} report={say} />
                <div className="recent">{recent.filter((r) => !r.original).map(draft)}</div>
                {recent.some((r) => r.original) && (
                  <details className="recent originals">
                    <summary>Originals from before the update</summary>
                    {recent.filter((r) => r.original).map(draft)}
                  </details>
                )}
              </>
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
                <div className="keys">
                  {[
                    ['Space', 'Play or pause'],
                    ['J / K / P', 'Reverse silently, pause, play'],
                    ['Home / End', 'Start or end of timeline'],
                    ['⌥ or Alt + ← / →', 'Jump ' + (p.frameStep ?? 5) + ' frames'],
                    ['⌥ or Alt + ↑ / ↓', 'Previous or next marker'],
                    ['[ / ]', 'Trim start / end to playhead'],
                    ['Q / W', 'Ripple trim start / end'],
                    ['Shift + M', 'Add or remove marker'],
                    ['Ctrl / ⌘ + C, X, V, D', 'Copy, cut, paste, duplicate'],
                    ['Ctrl / ⌘ + ⌥ or Alt + C, V', 'Copy, paste attributes'],
                    ['Ctrl / ⌘ + A', 'Select all'],
                    ['Ctrl / ⌘ + Click', 'Add an item or take it out'],
                    ['Shift + Click', 'Select everything between two items'],
                    ['Ctrl / ⌘ + G', 'Group'],
                    ['Ctrl / ⌘ + Shift + G', 'Ungroup'],
                    ['Menu key or Shift + F10', 'Open the item menu'],
                    ['Delete', 'Delete the selection'],
                    ['Ctrl / ⌘ + S', 'Save portable project'],
                    ['M', 'Add or remove a beat'],
                    ['B', 'Split at the playhead'],
                    ['Ctrl / ⌘ + Shift + B', 'Split all tracks'],
                    ['A / C', 'Select tool, blade'],
                    ['L', 'Lock or unlock'],
                    ['V', 'Disable or enable'],
                    [', / .', 'Move the selection by one frame'],
                    ['Shift + , / .', 'Move the selection by ' + (p.frameStep ?? 5) + ' frames'],
                    ['⌥ or Alt + Shift + ↑ / ↓', 'Move the selection to the next track'],
                    ['S', 'Preview under pointer'],
                    ['Ctrl / ⌘ + Wheel', 'Zoom the timeline'],
                    ['Shift + Wheel', 'Scroll in time'],
                    ['←  →', 'Step one frame'],
                    ['Shift + ←  →', 'Previous or next cut'],
                    ['Ctrl / ⌘ + Z', 'Undo'],
                    ['Ctrl + Y or Ctrl / ⌘ + Shift + Z', 'Redo'],
                  ].map(([key, label]) => (
                    <div key={key}>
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
