import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { test } from 'node:test'
import { acceptLinkedFile, findLinkedFiles, isMissing, mediaForStorage, restoreMedia } from '../src/links'
import type { Media } from '../src/project'

const original = new File(['original'], 'clip.mp4', { type: 'video/mp4' })
const changed = new File(['switched'], 'clip.mp4', { type: 'video/mp4' })
const digest = createHash('sha256').update(createHash('sha256').update('original').digest()).digest('hex')

function handle(getFile: () => Promise<File>): FileSystemFileHandle {
  return { kind: 'file', name: original.name, getFile } as FileSystemFileHandle
}

function clip(linked: FileSystemFileHandle): Media {
  return {
    id: 'clip', name: original.name, kind: 'video', duration: 5, url: 'blob:existing', thumb: 'data:image/jpeg;base64,AA==',
    width: 720, height: 480, file: original, linked,
    linkedIdentity: { name: original.name, size: original.size, digest },
  }
}

test('local draft persistence stores the media handle and poster without the linked file', async () => {
  const media = clip(handle(async () => original))
  const stored = mediaForStorage(media)
  assert.equal(stored.file, undefined)
  assert.equal(stored.url, '')
  assert.equal(stored.linked, media.linked)
  assert.equal(stored.thumb, media.thumb)
  const copied = { ...media, linked: undefined }
  assert.equal(mediaForStorage(copied), copied)

  const restored = await restoreMedia(stored)
  assert.equal(restored.file, original)
  assert.equal(restored.offline, false)
  assert.match(restored.url, /^blob:/)
  URL.revokeObjectURL(restored.url)
})

test('loading an unavailable link retains the poster without requesting permission', async () => {
  const linked = {
    ...handle(async () => { throw new DOMException('Denied', 'NotAllowedError') }),
    requestPermission: () => assert.fail('Restore must not prompt for permission'),
  }
  const media = clip(linked)
  const result = await restoreMedia(media)
  assert.equal(result.offline, true)
  assert.equal(result.file, undefined)
  assert.equal(result.thumb, media.thumb)
})

test('a linked clip is missing when it is offline or its file could not be read since, and no other clip is', () => {
  const linked = clip(handle(async () => original)), none = new Set<string>(), found = new Set([linked.id])
  assert.equal(isMissing(linked, none), false)
  assert.equal(isMissing(linked, new Set(['other'])), false)
  assert.equal(isMissing(linked, found), true)
  assert.equal(isMissing({ ...linked, offline: true }, none), true)
  assert.equal(isMissing({ ...linked, linked: undefined }, found), false)
  assert.equal(isMissing({ ...linked, linked: undefined, offline: true }, none), false)
})

test('folder search finds identical originals in subdirectories and rejects same-size lookalikes', async () => {
  const real = handle(async () => original)
  const impostor = handle(async () => changed)
  const directory = (name: string, contents: object[]) => ({
    kind: 'directory',
    name,
    async *values() { yield* contents },
  })
  const root = directory('Originals', [directory('A', [real]), directory('B', [impostor]), directory('C', [real])])
  const oldWindow = Object.getOwnPropertyDescriptor(globalThis, 'window')
  Object.defineProperty(globalThis, 'window', { configurable: true, value: { showDirectoryPicker: async () => root } })
  try {
    const media = clip(real)
    const matches = await findLinkedFiles([media], new AbortController().signal)
    assert.deepEqual(matches.get(media.id)?.map((candidate) => candidate.path).sort(), ['Originals/A/clip.mp4', 'Originals/C/clip.mp4'])
    const rejected = await acceptLinkedFile(media, impostor)
    assert.equal(rejected.offline, true)
    assert.equal(rejected.file, undefined)
  } finally {
    if (oldWindow) Object.defineProperty(globalThis, 'window', oldWindow)
    else Reflect.deleteProperty(globalThis, 'window')
  }
})
