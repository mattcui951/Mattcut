/** How long a deleted project is kept. */
export const keptFor = 30 * 24 * 60 * 60 * 1000

let opening: Promise<IDBDatabase> | undefined
/** Its own database, so that an older MattCut still opens the one with the projects. */
function database() {
  opening ??= new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open('mattcut-trash', 1)
    request.onupgradeneeded = () => request.result.createObjectStore('deleted')
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  }).catch((error) => {
    opening = undefined
    throw error
  })
  return opening
}
async function change(act: (store: IDBObjectStore) => void) {
  const base = await database()
  return new Promise<void>((resolve, reject) => {
    const tx = base.transaction('deleted', 'readwrite')
    tx.oncomplete = () => resolve()
    tx.onabort = () => reject(tx.error)
    act(tx.objectStore('deleted'))
  })
}
export const throwAway = (id: string) => change((store) => store.put(Date.now(), id))
export const takeBack = (id: string) => change((store) => store.delete(id))

/** When each deleted project was deleted. Without a readable list nothing counts as deleted. */
export async function deletedAt(): Promise<Map<string, number>> {
  try {
    const base = await database()
    return await new Promise((resolve, reject) => {
      const found = new Map<string, number>()
      const request = base.transaction('deleted').objectStore('deleted').openCursor()
      request.onsuccess = () => {
        const cursor = request.result
        if (!cursor) return resolve(found)
        if (Number.isFinite(cursor.value)) found.set(String(cursor.key), cursor.value)
        cursor.continue()
      }
      request.onerror = () => reject(request.error)
    })
  } catch {
    return new Map()
  }
}
