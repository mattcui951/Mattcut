import assert from 'node:assert/strict'
import { test } from 'node:test'
import { openExportFile } from '../src/export-file'

/** Private storage in memory. `write` says how many bytes a write stores, or throws. */
function storage(t: { after: (act: () => void) => void }, quota: number, usage: number, write: (length: number) => number = (length) => length) {
  const names = new Set<string>(), folder = {
    getDirectoryHandle: async () => folder,
    async getFileHandle(name: string) {
      names.add(name)
      return { createSyncAccessHandle: async () => ({ write: ({ byteLength }: Uint8Array) => write(byteLength), close() {} }), getFile: async () => new Blob(['x']) }
    },
    async removeEntry(name: string) { names.delete(name) },
  }
  const before = Object.getOwnPropertyDescriptor(navigator, 'storage')
  Object.defineProperty(navigator, 'storage', { configurable: true, value: { getDirectory: async () => folder, estimate: async () => ({ quota, usage }) } })
  t.after(() => (before ? Object.defineProperty(navigator, 'storage', before) : Reflect.deleteProperty(navigator, 'storage')))
  return names
}
const text = 'Not enough free space for this export. It needs about 5 MB.'
async function writing(sizes: number[]) {
  const file = (await openExportFile('a.mp4', 5e6))!, writer = file.writable.getWriter()
  let position = 0
  try {
    for (const size of sizes) {
      await writer.write({ type: 'write', data: new Uint8Array(size), position })
      position += size
    }
  } finally {
    await file.remove()
  }
}

test('too little space is found before the first write, and says how much is left', async (t) => {
  const names = storage(t, 10e6, 7e6)
  await assert.rejects(openExportFile('a.mp4', 5e6), { message: text, cause: 'MattCut can still use 3 MB.' })
  storage(t, 10e6, 12e6)
  await assert.rejects(openExportFile('a.mp4', 5e6), { message: text, cause: 'MattCut can still use 0 MB.' })
  await assert.rejects(openExportFile('a.mp4', 5e6, 'cache'), { message: 'Not enough free space for this. It needs about 5 MB.' })
  assert.equal(names.size, 0)
})

test('a write that stores less than it should ends the export', async (t) => {
  const names = storage(t, 1e9, 0, (length) => (length > 3e6 ? 2e6 : length))
  await assert.rejects(writing([1e6, 4e6]), { message: text, cause: 'A write stored only 2 MB of 4 MB.' })
  assert.equal(names.size, 0)
})

test('full storage says how much was written until then', async (t) => {
  let left = 4e6
  storage(t, 1e9, 0, (length) => {
    if ((left -= length) < 0) throw new DOMException('Full.', 'QuotaExceededError')
    return length
  })
  await assert.rejects(writing([1e6, 2e6, 2e6]), { message: text, cause: 'The storage was full after 3 MB.' })
})

test('other errors of a write stay as they are', async (t) => {
  storage(t, 1e9, 0, () => { throw Error('Gone.') })
  await assert.rejects(writing([1]), (error: Error) => error.message === 'Gone.' && !('cause' in error))
})
