import assert from 'node:assert/strict'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'

/** Compares with a saved text. UPDATE_SAVED=1 writes it anew, and the change shows in git. */
export function sameAsSaved(name: string, text: string) {
  const file = new URL('./saved/' + name, import.meta.url)
  if (process.env.UPDATE_SAVED) {
    mkdirSync(new URL('.', file), { recursive: true })
    writeFileSync(file, text)
  }
  assert.ok(existsSync(file), `${name} is missing. Run the tests with UPDATE_SAVED=1.`)
  assert.equal(text, readFileSync(file, 'utf8').replaceAll('\r\n', '\n'))
}
