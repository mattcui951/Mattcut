import { useSyncExternalStore } from 'react'
import { isDesktop, isMac } from './popover'

type Shortcut = {
  id: string
  label: string
  group: string
  /** Modifiers in the order ctrl, meta, alt, shift, then the key. Ctrl also stands for Command. */
  keys: string[]
  /** The desktop Edit menu or the browser owns these. */
  fixed?: boolean
  /** Holding the key down does not repeat the command. */
  once?: boolean
}
const nine = [1, 2, 3, 4, 5, 6, 7, 8, 9] as const
const groups = {
  Playback: [
    { id: 'play', label: 'Play or pause', keys: ['space'], once: true },
    { id: 'reverse', label: 'Play backward', keys: ['j'], once: true },
    { id: 'pause', label: 'Pause', keys: ['k'], once: true },
    { id: 'forward', label: 'Play forward', keys: ['p'], once: true },
    { id: 'start', label: 'Go to the start', keys: ['home', 'command+arrowleft'] },
    { id: 'end', label: 'Go to the end', keys: ['end', 'command+arrowright'] },
    { id: 'back', label: 'Back one frame', keys: ['arrowleft'] },
    { id: 'on', label: 'Forward one frame', keys: ['arrowright'] },
    { id: 'backFar', label: 'Jump back', keys: ['alt+arrowleft'] },
    { id: 'onFar', label: 'Jump forward', keys: ['alt+arrowright'] },
    { id: 'previousCut', label: 'Previous cut', keys: ['shift+arrowleft'] },
    { id: 'nextCut', label: 'Next cut', keys: ['shift+arrowright'] },
    { id: 'previousMarker', label: 'Previous marker', keys: ['alt+arrowup'] },
    { id: 'nextMarker', label: 'Next marker', keys: ['alt+arrowdown'] },
    { id: 'zoomIn', label: 'Zoom preview in', keys: ['='] },
    { id: 'zoomOut', label: 'Zoom preview out', keys: ['-'] },
    { id: 'zoomFit', label: 'Fit preview', keys: ['0'] },
  ],
  Editing: [
    { id: 'undo', label: 'Undo', keys: ['ctrl+z'], fixed: true },
    { id: 'redo', label: 'Redo', keys: ['control+y', 'ctrl+shift+z'], fixed: true },
    { id: 'cut', label: 'Cut', keys: ['ctrl+x'], fixed: true },
    { id: 'copy', label: 'Copy', keys: ['ctrl+c'], fixed: true },
    { id: 'paste', label: 'Paste', keys: ['ctrl+v'], fixed: true },
    { id: 'duplicate', label: 'Duplicate', keys: ['ctrl+d'] },
    { id: 'remove', label: 'Delete', keys: ['delete', 'backspace'], fixed: true },
    { id: 'copyAttributes', label: 'Copy attributes', keys: ['ctrl+alt+c'] },
    { id: 'pasteAttributes', label: 'Paste attributes', keys: ['ctrl+alt+v'] },
    { id: 'split', label: 'Split', keys: ['b', 'ctrl+b'] },
    { id: 'splitAll', label: 'Split all tracks', keys: ['ctrl+shift+b'] },
    { id: 'freeze', label: 'Freeze frame', keys: ['shift+f'], once: true },
    { id: 'scenes', label: 'Split at scene changes', keys: [], once: true },
    { id: 'sync', label: 'Sync by sound', keys: [], once: true },
    { id: 'trimStart', label: 'Trim start', keys: ['['] },
    { id: 'trimEnd', label: 'Trim end', keys: [']'] },
    { id: 'rippleStart', label: 'Ripple trim start', keys: ['q'] },
    { id: 'rippleEnd', label: 'Ripple trim end', keys: ['w'] },
    { id: 'disable', label: 'Disable or enable', keys: ['v'], once: true },
    { id: 'lock', label: 'Lock or unlock', keys: ['l'], once: true },
  ],
  'Selecting and moving': [
    { id: 'all', label: 'Select all', keys: ['ctrl+a'], fixed: true },
    { id: 'group', label: 'Group', keys: ['ctrl+g'] },
    { id: 'ungroup', label: 'Ungroup', keys: ['ctrl+shift+g'] },
    { id: 'makeCompound', label: 'Make compound clip', keys: ['alt+g'], once: true },
    { id: 'makeMulticam', label: 'Make multicamera clip', keys: [], once: true },
    { id: 'openCompound', label: 'Open compound clip', keys: ['enter'], once: true },
    { id: 'breakApart', label: 'Break apart compound clip', keys: ['alt+shift+g'], once: true },
    { id: 'nudgeBack', label: 'Move back one frame', keys: [','] },
    { id: 'nudgeOn', label: 'Move forward one frame', keys: ['.'] },
    { id: 'nudgeBackFar', label: 'Move back several frames', keys: ['shift+,'] },
    { id: 'nudgeOnFar', label: 'Move forward several frames', keys: ['shift+.'] },
    { id: 'trackUp', label: 'Move to the track above', keys: ['alt+shift+arrowup'] },
    { id: 'trackDown', label: 'Move to the track below', keys: ['alt+shift+arrowdown'] },
  ],
  Multicamera: [
    { id: 'angles', label: 'Show or hide the angles', keys: [], once: true },
    ...nine.map((n) => ({ id: `angle${n}` as const, label: `Switch to angle ${n}`, keys: [String(n)], once: true })),
    ...nine.map((n) => ({ id: `cutAngle${n}` as const, label: `Cut to angle ${n}`, keys: [`shift+${n}`], once: true })),
  ],
  'Tools and markers': [
    { id: 'select', label: 'Select tool', keys: ['a'] },
    { id: 'blade', label: 'Blade', keys: ['c'] },
    { id: 'hover', label: 'Preview under pointer', keys: ['s'], once: true },
    { id: 'beat', label: 'Add or remove a beat', keys: ['m'], once: true },
    { id: 'marker', label: 'Add or remove a marker', keys: ['shift+m'], once: true },
    { id: 'renderTimeline', label: 'Render the timeline', keys: [], once: true },
    { id: 'renderSelected', label: 'Render the selected part', keys: [], once: true },
    { id: 'save', label: 'Save the project as a file', keys: ['ctrl+s'] },
  ],
  General: [
    { id: 'itemMenu', label: 'Open the item menu', keys: ['contextmenu', 'shift+f10'], fixed: true },
    { id: 'escape', label: 'Close or cancel', keys: ['escape'], fixed: true },
    { id: 'tab', label: 'Go to the next control', keys: ['tab'], fixed: true },
    { id: 'tabBack', label: 'Go to the previous control', keys: ['shift+tab'], fixed: true },
  ],
} as const satisfies Record<string, Omit<Shortcut, 'group'>[]>
export type CommandId = (typeof groups)[keyof typeof groups][number]['id']
/** Every keyboard command. The key handler, tooltips, menus, Help and Settings read from here. */
export const shortcuts = Object.entries(groups).flatMap(([group, list]) =>
  list.map((command) => ({ group, ...command }) as Shortcut & { id: CommandId }))
const byId = new Map<string, Shortcut>(shortcuts.map((command) => [command.id, command]))

export type Custom = Partial<Record<CommandId, string>>
export type Keys = Record<CommandId, string[]>

/** Keys that tell Ctrl from Command: `control` is Ctrl on a Mac, `meta` is the Windows key. */
function forSystem(key: string, mac: boolean) {
  if (key.startsWith('command+')) return key.replace('command', mac ? 'ctrl' : 'meta')
  return mac ? key : key.replace('control', 'ctrl')
}
/** The keys of every command. A key someone chose wins over the same key as a default. */
export function keysOf(custom: Custom, mac = isMac): Keys {
  const taken = new Set(Object.values(custom))
  return Object.fromEntries(shortcuts.map(({ id, keys }) => {
    const own = custom[id]
    if (own !== undefined) return [id, own ? [own] : []]
    return [id, keys.map((key) => forSystem(key, mac)).filter((key) => !taken.has(key))]
  })) as Keys
}

type Press = Pick<KeyboardEvent, 'key' | 'code' | 'ctrlKey' | 'metaKey' | 'altKey' | 'shiftKey'>
const places: Record<string, string> = {
  Comma: ',', Period: '.', Minus: '-', Equal: '=', BracketLeft: '[', BracketRight: ']', Semicolon: ';', Quote: "'",
  Backquote: '`', Backslash: '\\', Slash: '/',
}
/** The key with its modifiers, or nothing for a modifier alone. Digits count by their place, unless `digits` is off. */
export function pressedKey({ key, code, ctrlKey, metaKey, altKey, shiftKey }: Press, digits = true): string | undefined {
  if (/^(Control|Shift|Alt|Meta|OS|AltGraph|CapsLock|NumLock|Fn|Dead|Process|Unidentified)$/.test(key) && !(altKey && key === 'Dead')) return
  // With Alt the letter itself can differ from the key, and Shift changes comma and period.
  const byPlace = altKey || code === 'Comma' || code === 'Period' || (digits && code.startsWith('Digit'))
  const name = byPlace && code ? (places[code] ?? code.replace(/^(Key|Digit)/, '').toLowerCase()) : key === ' ' ? 'space' : key.toLowerCase()
  return (ctrlKey || metaKey ? 'ctrl+' : '') + (altKey ? 'alt+' : '') + (shiftKey ? 'shift+' : '') + name
}
export function commandAt(e: Press, keys: Keys, mac = isMac, digits = true): CommandId | undefined {
  const key = pressedKey(e, digits)
  if (!key) return
  const find = (wanted: string) => shortcuts.find(({ id }) => keys[id].includes(wanted))?.id
  const other = mac ? e.ctrlKey && !e.metaKey : e.metaKey && !e.ctrlKey
  return (other && find(key.replace('ctrl', mac ? 'control' : 'meta'))) || find(key) || (digits && /^Digit/.test(e.code) ? commandAt(e, keys, mac, false) : undefined)
}

const browserKeys = /^ctrl\+(shift\+)?(t|n|w|tab)$/
/** What stands against giving this key to a command. */
export function conflict(key: string, id: CommandId, keys: Keys, desktop = isDesktop): { id: CommandId; fixed?: true } | { browser: true } | undefined {
  if (!desktop && browserKeys.test(key)) return { browser: true }
  const other = shortcuts.find((command) => command.id !== id && keys[command.id].includes(key))
  return other && { id: other.id, ...(other.fixed && { fixed: true }) }
}

const names: Record<string, string> = {
  arrowleft: 'Left', arrowright: 'Right', arrowup: 'Up', arrowdown: 'Down', contextmenu: 'Menu key', pageup: 'Page Up', pagedown: 'Page Down',
}
function parts(key: string) {
  const [, held, name] = /^((?:(?:ctrl|control|meta|alt|shift)\+)*)(.+)$/s.exec(key)!
  return { held: held.split('+').filter(Boolean), name }
}
/** A key as people read it, such as Ctrl+Shift+B, or ⇧⌘B on a Mac. */
export function keyName(key: string, mac = isMac) {
  const { held, name } = parts(key)
  const last = names[name] ?? (name.length === 1 ? name.toUpperCase() : name[0].toUpperCase() + name.slice(1))
  if (!mac) return [...held.map((one) => one[0].toUpperCase() + one.slice(1)), last].join('+')
  const signs: Record<string, string> = { control: '⌃', alt: '⌥', shift: '⇧', ctrl: '⌘' }
  return ['control', 'alt', 'shift', 'ctrl'].filter((one) => held.includes(one)).map((one) => signs[one]).join('') + last
}

const binding = /^(ctrl\+)?(alt\+)?(shift\+)?([^\sA-Z]|[a-z][a-z0-9]+)$/
/** Chosen keys from storage. Anything damaged, unknown or used twice counts as the default. */
export function readShortcuts(saved: string | null): Custom {
  let stored: unknown
  try {
    stored = JSON.parse(saved ?? '{}')
  } catch {
    return {}
  }
  if (typeof stored !== 'object' || !stored || Array.isArray(stored)) return {}
  const custom: Custom = {}, defaults = keysOf({})
  const taken = new Set(shortcuts.filter(({ fixed }) => fixed).flatMap(({ id }) => defaults[id]))
  for (const [id, key] of Object.entries(stored)) {
    if (!byId.has(id) || byId.get(id)!.fixed || typeof key !== 'string') continue
    if (key) {
      if (!binding.test(key) || taken.has(key) || (!isDesktop && browserKeys.test(key))) continue
      taken.add(key)
    }
    custom[id as CommandId] = key
  }
  return custom
}

const storage = 'mattcut-shortcuts'
const listeners = new Set<() => void>()
function load(): Custom {
  try {
    return readShortcuts(localStorage.getItem(storage))
  } catch {
    // Storage can be blocked. A choice then lasts until the page closes.
    return {}
  }
}
let current = load()
let currentKeys = keysOf(current)
export function saveShortcuts(next: Custom) {
  current = next
  currentKeys = keysOf(next)
  try {
    localStorage.setItem(storage, JSON.stringify(next))
  } catch {
    // As above.
  }
  for (const listener of listeners) listener()
}
const subscribe = (listener: () => void) => {
  listeners.add(listener)
  return () => listeners.delete(listener)
}
/** The chosen keys. The component renders again when one changes. */
export const useShortcuts = () => useSyncExternalStore(subscribe, () => current)
export const currentShortcuts = () => currentKeys

/** The first key of a command, as in the item menu. */
export const keyOf = (id: CommandId) => {
  const [key] = currentKeys[id]
  return key && keyName(key)
}
export const allKeysOf = (id: CommandId) =>
  // Windows itself uses the Windows key with an arrow.
  currentKeys[id].filter((key) => !key.startsWith('meta+')).map((key) => keyName(key)).join(' or ')
/** A tooltip with the key behind it, if the command has one. */
export const hint = (text: string, id: CommandId) => (keyOf(id) ? `${text} (${keyOf(id)})` : text)
