import assert from 'node:assert/strict'
import { test } from 'node:test'
import { commandAt, conflict, keyName, keysOf, pressedKey, readShortcuts, shortcuts, type CommandId } from '../src/shortcuts'

const press = (key: string, code = '', held: Partial<Record<'ctrlKey' | 'altKey' | 'shiftKey' | 'metaKey', boolean>> = {}) =>
  ({ key, code, ctrlKey: false, altKey: false, shiftKey: false, metaKey: false, ...held })
const at = (e: ReturnType<typeof press>, custom = {}, mac = false) => commandAt(e, keysOf(custom, mac), mac)

test('no two commands share a default key, on any system', () => {
  for (const mac of [false, true]) {
    const all = Object.values(keysOf({}, mac)).flat()
    assert.equal(new Set(all).size, all.length)
  }
})
test('modifiers match exactly, and Caps Lock changes nothing', () => {
  assert.equal(at(press('b', 'KeyB')), 'split')
  assert.equal(at(press('B', 'KeyB')), 'split')
  assert.equal(at(press('B', 'KeyB', { shiftKey: true })), undefined)
  assert.equal(at(press('b', 'KeyB', { ctrlKey: true, shiftKey: true })), 'splitAll')
  assert.equal(at(press('Home', 'Home', { shiftKey: true })), undefined)
})
test('with Alt, and for comma and period, the place of the key counts', () => {
  assert.equal(at(press('ç', 'KeyC', { metaKey: true, altKey: true }), {}, true), 'copyAttributes')
  assert.equal(at(press('<', 'Comma', { shiftKey: true })), 'nudgeBackFar')
  assert.equal(at(press(':', 'Period', { shiftKey: true })), 'nudgeOnFar')
  assert.equal(pressedKey(press('Dead', 'BracketLeft', { altKey: true }), true), 'alt+[')
})
test('digits count by their place on the keyboard, and what they type still works where no digit is used', () => {
  assert.equal(at(press('1', 'Digit1')), 'angle1')
  assert.equal(at(press('!', 'Digit1', { shiftKey: true })), 'cutAngle1')
  // A French keyboard types & for 1, and - for 6.
  assert.equal(at(press('&', 'Digit1')), 'angle1')
  assert.equal(at(press('à', 'Digit0')), 'zoomFit')
  assert.equal(commandAt(press('-', 'Digit6'), keysOf({}), false, false), 'zoomOut')
  assert.equal(at(press('-', 'Digit6'), { angle6: '' }), 'zoomOut')
  assert.equal(at(press('!', 'Digit1', { shiftKey: true }), { cutAngle1: '', split: 'shift+!' }), 'split')
})
test('Command works like Ctrl, and only redo and the ends tell them apart', () => {
  for (const mac of [false, true])
    for (const held of [{ ctrlKey: true }, { metaKey: true }]) assert.equal(at(press('g', 'KeyG', held), {}, mac), 'group')
  assert.equal(at(press('y', 'KeyY', { ctrlKey: true }), {}, true), 'redo')
  assert.equal(at(press('y', 'KeyY', { metaKey: true }), {}, true), undefined)
  assert.equal(at(press('ArrowLeft', 'ArrowLeft', { metaKey: true }), {}, true), 'start')
  assert.equal(at(press('ArrowLeft', 'ArrowLeft', { metaKey: true })), 'start')
  assert.equal(at(press('ArrowLeft', 'ArrowLeft', { ctrlKey: true })), undefined)
})
test('a changed key replaces all defaults, and a removed one leaves nothing', () => {
  const custom = { split: 'x', lock: '' }
  assert.equal(at(press('x', 'KeyX'), custom), 'split')
  assert.equal(at(press('b', 'KeyB'), custom), undefined)
  assert.equal(at(press('b', 'KeyB', { ctrlKey: true }), custom), undefined)
  assert.equal(at(press('l', 'KeyL'), custom), undefined)
  // Another command that took a default key keeps it.
  assert.equal(at(press('b', 'KeyB'), { lock: 'b' }), 'lock')
  assert.deepEqual(keysOf({ lock: 'b' }).split, ['ctrl+b'])
})
test('damaged storage counts as the default, field by field', () => {
  assert.deepEqual(readShortcuts('no json'), {})
  assert.deepEqual(readShortcuts('[1]'), {})
  assert.deepEqual(readShortcuts('null'), {})
  assert.deepEqual(readShortcuts(JSON.stringify({ split: 'x', lock: 5, nothing: 'y', undo: 'u', blade: '', group: 'ctrl+', beat: 'escape', marker: 'hyper+k', trimEnd: 'x', duplicate: 'ctrl+t' })),
    { split: 'x', blade: '' })
})
test('keys in use, fixed keys and keys of the browser are recognized', () => {
  assert.deepEqual(conflict('q', 'split', keysOf({})), { id: 'rippleStart' })
  assert.equal(conflict('b', 'split', keysOf({})), undefined)
  assert.deepEqual(conflict('ctrl+z', 'split', keysOf({})), { id: 'undo', fixed: true })
  assert.deepEqual(conflict('shift+f10', 'split', keysOf({})), { id: 'itemMenu', fixed: true })
  for (const key of ['ctrl+t', 'ctrl+shift+n', 'ctrl+w', 'ctrl+tab', 'ctrl+shift+tab']) {
    assert.deepEqual(conflict(key, 'split', keysOf({})), { browser: true })
    assert.equal(conflict(key, 'split', keysOf({}), true), undefined)
  }
})
test('a modifier alone is not a key', () => {
  for (const key of ['Shift', 'Control', 'Alt', 'Meta', 'AltGraph', 'CapsLock']) assert.equal(pressedKey(press(key, key + 'Left')), undefined)
})
test('keys read like the rest of the interface', () => {
  assert.equal(keyName('ctrl+alt+c'), 'Ctrl+Alt+C')
  assert.equal(keyName('ctrl+shift+b', true), '⇧⌘B')
  assert.equal(keyName('ctrl+alt+c', true), '⌥⌘C')
  assert.equal(keyName('shift+arrowleft'), 'Shift+Left')
  assert.equal(keyName('shift++'), 'Shift++')
  assert.equal(keyName('space'), 'Space')
  for (const { id } of shortcuts) for (const key of keysOf({})[id as CommandId]) assert.ok(keyName(key))
})
