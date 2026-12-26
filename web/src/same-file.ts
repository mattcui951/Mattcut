// Tells whether two files have the same contents, and reads them only when it does not know yet.

type Content = { same?: Content; different: Set<Content>; linked?: boolean }
const contents = new WeakMap<Blob, Content>()
function contentOf(file: Blob): Content {
  let found = contents.get(file)
  if (!found) contents.set(file, (found = { different: new Set() }))
  while (found.same) found = found.same
  return found
}
/** Notes that one file is a copy of the other. */
export function link(one: Blob, other: Blob) {
  const from = contentOf(one), to = contentOf(other)
  if (from === to) return
  from.same = to
  to.linked = true
  for (const far of from.different) {
    to.different.add(far)
    far.different.add(to)
  }
}
export const isKnownCopy = (one: Blob, other: Blob) => contentOf(one) === contentOf(other)
/** Whether it is known of any file that it has the same contents. */
export const isLinked = (file: Blob) => !!contentOf(file).linked
/** Each file once, however many copies of it are known. */
export const distinct = <T extends Blob>(files: T[]) => files.filter((file, i) => files.findIndex((other) => isKnownCopy(file, other)) === i)

const pieceSize = 4 * 1024 * 1024
async function compare(one: Blob, other: Blob, signal?: AbortSignal) {
  for (let from = 0; from < one.size; from += pieceSize) {
    signal?.throwIfAborted()
    const [a, b] = (await Promise.all([one, other].map((file) => file.slice(from, from + pieceSize).arrayBuffer()))).map((data) => new Uint8Array(data))
    if (a.length !== b.length) return false
    for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false
  }
  return true
}
/**
 * Compares two files piece by piece. When that cannot be finished they count as different, and the next call tries again.
 * With `again` they are read also when they are known to be the same.
 */
export async function isSame(one: Blob, other: Blob, { signal, again = false }: { signal?: AbortSignal; again?: boolean } = {}): Promise<boolean> {
  if (one.size !== other.size || contentOf(one).different.has(contentOf(other))) return false
  if (isKnownCopy(one, other) && !again) return true
  try {
    if (await compare(one, other, signal)) {
      link(one, other)
      return true
    }
  } catch {
    return false
  }
  if (!isKnownCopy(one, other)) {
    contentOf(one).different.add(contentOf(other))
    contentOf(other).different.add(contentOf(one))
  }
  return false
}
