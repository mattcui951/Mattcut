import { createHash } from 'node:crypto'
import { readdir, readFile, writeFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
process.chdir(fileURLToPath(new URL('../', import.meta.url)))
const files = [
  'index.html',
  'mark.svg',
  'speakers/identify.js',
  'speakers/diarization.js',
  'translation/translate.js',
  'translation/models.js',
  ...(await readdir('dist/assets')).map((name) => 'assets/' + name),
  ...(await readdir('dist/demo')).map((name) => 'demo/' + name),
]
const code = await readFile('scripts/offline-worker.js', 'utf8')
const hash = createHash('sha256').update(code)
for (const file of [...files, 'speech/recognize.js']) hash.update(await readFile('dist/' + file))
const manifest = {
  files,
  build: hash.digest('hex').slice(0, 16),
  html: await readFile('dist/index.html', 'utf8'),
}
await writeFile('dist/offline.js', 'const manifest=' + JSON.stringify(manifest) + '\n' + code)
