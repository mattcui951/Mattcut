import assert from 'node:assert/strict'
import { test } from 'node:test'
import { editorFiles, preloadEditor } from '../vite.config'

const chunk = (id: string, imports: string[] = [], css: string[] = []) =>
  ({ type: 'chunk', moduleIds: ['C:/web/src/' + id], imports, dynamicImports: ['assets/lazy.js'], viteMetadata: { importedCss: new Set(css) } })
const bundle = {
  'assets/index.js': chunk('start.ts'),
  'assets/main.js': chunk('main.tsx', ['assets/shared.js', 'assets/index.js'], ['assets/main.css', 'assets/shared.css']),
  'assets/shared.js': chunk('shared.ts', ['assets/deep.js'], ['assets/shared.css']),
  'assets/deep.js': chunk('deep.ts', ['assets/shared.js'], ['assets/deep.css']),
  'assets/lazy.js': chunk('BrowserCheck.tsx', [], ['assets/lazy.css']),
  'assets/main.css': { type: 'asset' },
}

test('the editor needs its file, all static imports and their style sheets, each once', () => {
  assert.deepEqual(editorFiles(bundle), {
    scripts: ['assets/main.js', 'assets/shared.js', 'assets/deep.js', 'assets/index.js'],
    styles: ['assets/deep.css', 'assets/shared.css', 'assets/main.css'],
  })
  const { 'assets/main.js': _, ...without } = bundle
  assert.throws(() => editorFiles(without), /src\/main\.tsx/)
})

test('the page names what it does not name yet, under the base, and only in a build', () => {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const plugin = preloadEditor() as any
  assert.equal(plugin.apply, 'build')
  assert.equal(plugin.transformIndexHtml.order, 'post')
  plugin.configResolved({ base: '/mattcut/' })
  const html = '<script type="module" crossorigin src="/mattcut/assets/index.js"></script><link rel="stylesheet" crossorigin href="/mattcut/assets/deep.css">'
  const link = (rel: string, file: string) => ({ tag: 'link', attrs: { rel, crossorigin: true, href: '/mattcut/assets/' + file }, injectTo: 'head' })
  assert.deepEqual(plugin.transformIndexHtml.handler(html, { bundle }), [
    link('modulepreload', 'main.js'), link('modulepreload', 'shared.js'), link('modulepreload', 'deep.js'),
    link('stylesheet', 'shared.css'), link('stylesheet', 'main.css'),
  ])
})
