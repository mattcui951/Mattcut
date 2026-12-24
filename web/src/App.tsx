import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'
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
import { timed, arrange, assertEditable, patchShot, pasteShot, splitShot, stepLayer, trimSource } from './editing'
import { downloadBlob, newerVersion, packageProject, unpackProject } from './portable'
import { Timeline } from './Timeline'
import { adjacentMarker, markerNear } from './markers'
import { Templates, Slots } from './TemplatePicker'
import { templateSlots } from './templates'
import { currentSequence, withSequenceTime, usesClipInOtherSequence } from './sequences'
import { retimeVisualKeyframes } from './editing'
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
import { mainLocked, protect, settle } from './tracks'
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
function offset(clip: Media, t: number) {
  return clip.kind === 'image' ? 0 : ((t % clip.duration) + clip.duration) % clip.duration
}

export default function App() {
  const newVersion = useSyncExternalStore(subscribeUpdates, updateReady)
  const [p, set] = useState<Project>(blank),
    [ready, init] = useState(false),
    [id, select] = useState(''),
    [tool, setTool] = useState('Clip'),
    [activeId, active] = useState('')
  const draftFolder = useDraftFolder(p, ready)
  const clipboard = useRef<{ shot: Segment; overlay: boolean } | null>(null)
  const cursors = useRef(new WeakMap<Project, { time: number; id: string }>())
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
  const [quality, setQuality] = useStoredChoice<PreviewQuality>('mattcut-preview-quality', previewQualities, 'auto')
  const { canvas, play, reverse, stop, seek, time, playing, mute, toggleMute, problem } = usePlayer(p, quality, error)
  const selected =
    p.overlays?.find((s) => s.id === id) ?? p.segments.find((s) => s.id === id) ?? atTime(p.segments, time)
  const isLayer = !!selected && !!p.overlays?.includes(selected)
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
    active('')
  }
  function pickLane(kind: string, id: string, t: number) {
    seek(t)
    if (kind === 'Clip') {
      select(id)
      active('')
    } else {
      active(id)
      select('')
    }
    setTool(kind)
  }
  const jump = (t: number) => {
    const next = clamp(t, 0, p.duration)
    select(atTime(p.segments, next)?.id ?? '')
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
      select('')
      switchTool('Clip')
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
      cursors.current.set(p, { time, id })
      past.current = [...past.current.slice(-39), p]
    }
    if (gesture.current === 'start') gesture.current = 'moving'
    future.current = []
    set(n)
    return true
  }
  function history(undo: boolean) {
    const source = undo ? past : future,
      dest = undo ? future : past
    const next = source.current.pop()
    if (!next) return
    if (currentSequence(next).id !== currentSequence(p).id) {
      gesture.current = 'idle'
      switchTool('Clip')
    }
    cursors.current.set(p, { time, id })
    dest.current.push(p)
    const cursor = cursors.current.get(next)
    seek(Math.min(cursor?.time ?? time, next.duration))
    // Renaming is not an edit, so undo and redo keep the current name.
    set({ ...next, name: p.name })
    select(cursor?.id ?? '')
  }
  function project(n: Project) {
    seek(currentSequence(n).playhead)
    past.current = []
    future.current = []
    set(n)
    select('')
    switchTool('Clip')
    clipboard.current = null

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
    return () => {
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
    switchTool('Clip')
    select('')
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
      select('')
      switchTool(cues.length ? 'Text' : replaced ? 'Beat Cut' : 'Clip')
      if (cues.length) active(cues[0].id)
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
        edit(next, clamp(time, v.start, v.end - 0.001))
      })
  }
  function lock() {
    if (selected) change({ locked: !selected.locked })
  }
  function split() {
    const s = isLayer ? selected : atTime(p.segments, time)
    if (s)
      safe(() => {
        const result = splitShot(p, s, time)
        if (edit(result.project)) select(result.right.id)
      })
  }
  function trim(edge: 'in' | 'out') {
    if (selected)
      safe(() =>
        edit(trimSource(p, selected, edge, time), edge === 'in' && !isLayer ? selected.start : time - 0.001),
      )
  }
  function remove(clipId?: string) {
    if (clipId && usesClipInOtherSequence(p, clipId)) {
      say('This source is still in use on another timeline.')
      return
    }
    const matches = (s: Segment) => (clipId ? s.clipId === clipId : s === selected)
    safe(() => {
      for (const s of [...p.segments, ...(p.overlays ?? [])]) if (matches(s)) assertEditable(p, s)
      const clips = clipId ? p.clips.filter((c) => c.id !== clipId) : p.clips
      const next = arrange(
        { ...p, clips, overlays: p.overlays?.filter((s) => !matches(s)) },
        p.segments.filter((s) => !matches(s)),
      )
      if (edit(next)) select('')
    })
  }
  function copy(cut = false) {
    if (!selected) return
    clipboard.current = { shot: selected, overlay: isLayer }
    if (cut) remove()
    else say('Shot copied')
  }
  function paste(direct = false) {
    const value = direct && selected ? { shot: selected, overlay: isLayer } : clipboard.current
    if (!value) {
      say('Copy a shot first.')
      return
    }
    safe(() => {
      const { project, copy } = pasteShot(p, value.shot, selected, time, value.overlay)
      if (!edit(project, copy.start)) return
      select(copy.id)
      switchTool('Clip')
    })
  }
  function insert(clipId: string) {
    safe(() => {
      assertEditable(p)
      const next = append(p, [p.clips.find((c) => c.id === clipId)!])
      const added = next.segments.at(-1)!
      if (!edit(next, added.start)) return
      select(added.id)
      switchTool('Clip')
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
    select(item.id)
    switchTool('Clip')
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
    const items = p.segments.slice()
    const i = items.indexOf(selected),
      other = items[i + n]
    if (!other || other.locked) return
    items[i] = other
    items[i + n] = selected
    safe(() => {
      assertEditable(p)
      const next = arrange(p, items)
      edit(next, next.segments[i + n].start)
    })
  }
  function resize(i: number, t: number) {
    const segs = p.segments.slice(),
      a = segs[i],
      b = segs[i + 1]
    if (!a || !b || a.locked || b.locked || mainLocked(p)) return
    segs[i] = { ...a, end: t, visualKeyframes: retimeVisualKeyframes(a, a.start, t) }
    segs[i + 1] = {
      ...b,
      visualKeyframes: retimeVisualKeyframes(b, t, b.end),
      start: t,
      offset: offset(
        p.clips.find((c) => c.id === b.clipId)!,
        b.offset + (t - b.start) * (b.speed ?? 1),
      ),
    }
    if (edit({ ...p, segments: segs }, t)) select(b.id)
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
  function discard() {
    if (tool === 'Text' && p.texts?.some((x) => x.id === activeId)) {
      if (edit({ ...p, texts: p.texts.filter((x) => x.id !== activeId) })) active('')
      return
    }
    if (tool === 'Audio' && p.audio?.some((x) => x.id === activeId)) {
      if (edit({ ...p, audio: p.audio.filter((x) => x.id !== activeId) })) active('')
      return
    }
    remove()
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
    select('')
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
        delete: discard,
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
        const target = adjacentMarker(
          (p.markers ?? []).filter((m) => m <= p.duration),
          time,
          k === 'arrowup' ? -1 : 1,
        )
        if (target !== undefined) jump(target)
        return
      }
      if (e.ctrlKey || e.metaKey) {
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
          split()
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
      if (k === 'm' && !e.repeat) {
        if (e.shiftKey || !p.song) marker()
        else beat()
      }
      if (k === '[') trim('in')
      if (k === ']') trim('out')
      if (k === 'b') split()
      if (k === 'l') lock()
      if (k === 'delete' || k === 'backspace') discard()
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
                  pickLane('Clip', id, t)
                  tab('beat')
                }}
              />
            </>
          }
          add={add}
          insert={insert}
          overlay={overlay}
          relink={relink}
          remove={(id) => remove(id)}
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
            lock,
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
          select={active}
          report={say}
          remove={() => remove()}
          duplicate={() => paste(true)}
        />
      </main>
      <Timeline
        key={p.id + ':' + currentSequence(p).id}
        report={say}
        {...{
          p,
          time,
          playing,
          selected,
          seek,
          select,
          split,
          edit,
          pickLane,
          activeId,
          tool,
          lock,
          move,
          beat,
          resize,
          replace,
          mute,
          toggleMute,
        }}
        remove={discard}
      />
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
                    ['Shift + M', 'Add or remove marker'],
                    ['Ctrl / ⌘ + C, X, V, D', 'Copy, cut, paste, duplicate'],
                    ['Ctrl / ⌘ + S', 'Save portable project'],
                    ['M', 'Add or remove a beat'],
                    ['B', 'Split at the playhead'],
                    ['L', 'Lock or unlock a shot'],
                    ['←  →', 'Move by one frame'],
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
      {msg && (
        <div className="notice" role="status">
          <span>{msg}</span>
          <button title="Dismiss" onClick={() => say('')}>
            <X size={14} />
          </button>
        </div>
      )}
    </div>
  )
}
