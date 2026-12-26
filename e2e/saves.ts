import type { Page } from '@playwright/test'

type Stopped = { release: (fail?: boolean) => void }
/** Every save of a project waits from now on, as with a source of some GB, until `release`. The transaction stays open, so the browser drops the save when the page ends. */
export const holdSaves = (page: Page) => page.evaluate(() => {
  const { put } = IDBObjectStore.prototype
  let held = true, fail = false
  Object.assign(window, { release: (failing = false) => { [held, fail] = [false, failing]; if (!failing) IDBObjectStore.prototype.put = put } })
  IDBObjectStore.prototype.put = function (...values) {
    if (this.name === 'projects') {
      const hold = () => {
        if (held) this.get('none').onsuccess = hold
        else if (fail) this.transaction.abort()
      }
      this.get('none').onsuccess = hold
    }
    return put.apply(this, values)
  }
})
/** Every save of a project fails from now on, until `release`. */
export const failSaves = (page: Page, name = 'UnknownError') => page.evaluate((name) => {
  const { put } = IDBObjectStore.prototype
  Object.assign(window, { release: () => { IDBObjectStore.prototype.put = put } })
  IDBObjectStore.prototype.put = function (...values) {
    if (this.name === 'projects') throw new DOMException('Made up.', name)
    return put.apply(this, values)
  }
}, name)
/** With `fail` the waiting save fails, and so do those after it. */
export const release = (page: Page, fail = false) => page.evaluate((fail) => (window as unknown as Stopped).release(fail), fail)
