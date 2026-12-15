import { createHash } from 'node:crypto'
import { readdir, readFile, writeFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
process.chdir(fileURLToPath(new URL('../', import.meta.url)))
const files = [
  'index.html',
  'mark.svg',
  'speech/recognize.js',
  'speakers/identify.js',
  'speakers/diarization.js',
  'translation/translate.js',
  'translation/models.js',
  ...(await readdir('dist/assets')).map((name) => 'assets/' + name),
  ...(await readdir('dist/demo')).map((name) => 'demo/' + name),
]
const code = await readFile('scripts/offline-worker.js', 'utf8')
const hash = createHash('sha256').update(code)
for (const file of files) hash.update(await readFile('dist/' + file))
const html = await readFile('dist/index.html', 'utf8')
const entry = html.match(/<script[^>]*src="(\/mattcut\/assets\/index-[\w-]+\.js)"/)?.[1]
if (!entry) throw Error('Missing bundled editor entry point')
const manifest = {
  entry,
  files,
  build: hash.digest('hex').slice(0, 16),
  html,
}
await writeFile('dist/offline.js', 'const manifest=' + JSON.stringify(manifest) + '\n' + code)
