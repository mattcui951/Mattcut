import assert from 'node:assert/strict'
import { test } from 'node:test'
import { defaultVideoBitrate, exportDimensions, resolutions } from '../src/model'
import { packageProject, unpackProject } from '../src/portable'
import { blank } from '../src/project'

async function manifestOf(blob: Blob) {
  const length = new DataView(await blob.slice(8, 12).arrayBuffer()).getUint32(0)
  return JSON.parse(await blob.slice(12, 12 + length).text())
}
function projectBlob(manifest: unknown) {
  const data = new TextEncoder().encode(JSON.stringify(manifest))
  const size = new DataView(new ArrayBuffer(4))
  size.setUint32(0, data.length)
  return new Blob(['MattCut1', size, data])
}

test('a project without a format version opens as version 1', async () => {
  const { formatVersion, ...legacy } = await manifestOf(await packageProject({ ...blank(), name: 'Old', resolution: 1080 }))
  assert.equal(formatVersion, 2)
  const restored = await unpackProject(projectBlob(legacy))
  assert.deepEqual([restored.name, restored.resolution], ['Old', 1080])
})

test('version 2 keeps the MattCut1 header and round-trips each resolution', async () => {
  for (const resolution of [undefined, ...resolutions]) {
    const packed = await packageProject({ ...blank(), resolution })
    assert.equal(await packed.slice(0, 8).text(), 'MattCut1')
    assert.equal((await unpackProject(packed)).resolution, resolution)
  }
  const manifest = await manifestOf(await packageProject(blank()))
  manifest.scene.resolution = 900
  await assert.rejects(unpackProject(projectBlob(manifest)), /unsupported format/)
})

test('a newer version asks for an update, even when its data is unknown', async () => {
  const message = 'This project was saved by a newer version of MattCut. Update MattCut to open it.'
  const manifest = await manifestOf(await packageProject(blank()))
  await assert.rejects(unpackProject(projectBlob({ ...manifest, formatVersion: 3 })), { message })
  await assert.rejects(unpackProject(projectBlob({ formatVersion: 3, tracks: [] })), { message })
  for (const formatVersion of ['2', 0, 1.5, null])
    await assert.rejects(unpackProject(projectBlob({ ...manifest, formatVersion })), /unsupported format/)
})

test('export dimensions are even whole numbers for every size and ratio', () => {
  const long = { 480: 854, 720: 1280, 1080: 1920, 1440: 2560, 2160: 3840 }
  for (const size of resolutions) {
    assert.deepEqual(exportDimensions('16:9', size), { width: long[size], height: size })
    assert.deepEqual(exportDimensions('9:16', size), { width: size, height: long[size] })
    assert.deepEqual(exportDimensions('1:1', size), { width: size, height: size })
  }
  assert.deepEqual(resolutions.map(defaultVideoBitrate), [2_000_000, 4_000_000, 8_000_000, 16_000_000, 35_000_000])
})
