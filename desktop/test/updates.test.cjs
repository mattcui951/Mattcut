const assert = require('node:assert/strict')
const test = require('node:test')
const { createUpdateChecker, newerRelease, updateInterval } = require('../updates.cjs')

test('compares stable semver and derives the release URL from the trusted repo', () => {
  assert.deepEqual(newerRelease('1.9.9', { tag_name: 'v1.10.0', html_url: 'https://example.com/' }), {
    version: '1.10.0',
    url: 'https://github.com/mattcui951/Mattcut/releases/tag/v1.10.0',
  })
  for (const release of [
    { tag_name: '10.0.0-beta.2' },
    { tag_name: '20.0.0', draft: true },
    { tag_name: 'v20.0.0', prerelease: true },
    { tag_name: 'v1.1.0' },
    { tag_name: '1.0.999' },
    { tag_name: '20.0.0/../../evil' },
    { tag_name: 20 },
  ]) assert.equal(newerRelease('1.1.0', release), null)
  assert.equal(updateInterval, 30 * 60 * 1000)
})

test('prompts once automatically, with explicit approval before opening release', async () => {
  const prompts = []
  const links = []
  const checker = createUpdateChecker({
    version: '1.1.0',
    getWindow: () => ({}),
    showMessageBox: async (_, prompt) => {
      prompts.push(prompt)
      return { response: prompts.length === 1 ? 1 : 0 }
    },
    openExternal: async (url) => links.push(url),
    fetchRelease: async (url, options) => {
      assert.equal(url, 'https://api.github.com/repos/mattcui951/Mattcut/releases/latest')
      assert.equal(options.redirect, 'error')
      assert.equal(typeof options.signal.aborted, 'boolean')
      return Response.json({ tag_name: 'v1.2.0' })
    },
  })
  await checker.check()
  await checker.check()
  assert.equal(prompts.length, 1)
  assert.deepEqual(links, [])
  await checker.check(true)
  assert.equal(prompts.length, 2)
  assert.deepEqual(links, ['https://github.com/mattcui951/Mattcut/releases/tag/v1.2.0'])
})

test('silences background failure, coalesces overlapping checks, and respects rate limits', async () => {
  let requests = 0
  const messages = []
  const checker = createUpdateChecker({
    version: '1.1.0',
    getWindow: () => ({}),
    showMessageBox: async (_, prompt) => messages.push(prompt.message),
    openExternal: async () => assert.fail('Unexpected external URL'),
    fetchRelease: async () => {
      requests++
      if (requests === 1) throw Error('Offline')
      return new Response(null, { status: 429, headers: { 'retry-after': '90' } })
    },
  })
  await checker.check()
  assert.deepEqual(messages, [])
  await Promise.all([checker.check(), checker.check(true)])
  assert.equal(requests, 2)
  assert.deepEqual(messages, ['Could not check for updates. Try again later.'])
  await checker.check()
  assert.equal(requests, 2)
})
