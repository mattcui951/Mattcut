const pieces = 16
const pieceSize = 64 * 1024
const keys = new WeakMap<File, Promise<string>>()
const known = new WeakMap<File, string>()

/** Tells a file by its size and pieces of its content, so that the same video in two projects counts as one. */
async function hash(file: File) {
  const data = new Uint8Array(8 + pieces * pieceSize)
  new DataView(data.buffer).setBigUint64(0, BigInt(file.size))
  await Promise.all(Array.from({ length: pieces }, async (_, i) => {
    const from = Math.round((Math.max(0, file.size - pieceSize) * i) / (pieces - 1))
    data.set(new Uint8Array(await file.slice(from, from + pieceSize).arrayBuffer()), 8 + i * pieceSize)
  }))
  const digest = await crypto.subtle.digest('SHA-256', data)
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('')
}
export function fileKey(file: File) {
  let key = keys.get(file)
  if (!key) {
    key = hash(file)
    keys.set(file, key)
    key.then((value) => known.set(file, value), () => keys.delete(file))
  }
  return key
}
/** The key of a file that was read before. */
export const knownKey = (file: File) => known.get(file)
