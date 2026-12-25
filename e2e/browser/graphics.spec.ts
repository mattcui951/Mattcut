import { test, expect } from '@playwright/test'

test('the page and its workers draw on the graphics card', async ({ page }) => {
  const renderers = await page.evaluate(async () => {
    const renderer = (canvas: HTMLCanvasElement | OffscreenCanvas) => {
      const gl = canvas.getContext('webgl2') as WebGL2RenderingContext
      return String(gl.getParameter(gl.getExtension('WEBGL_debug_renderer_info')!.UNMASKED_RENDERER_WEBGL))
    }
    const code = `postMessage((${renderer})(new OffscreenCanvas(8, 8)))`
    const worker = new Worker(URL.createObjectURL(new Blob([code])))
    const inWorker = await new Promise<string>((done, fail) => {
      worker.onmessage = (event) => done(event.data)
      worker.onerror = (event) => fail(new Error(event.message))
    })
    return { page: renderer(document.createElement('canvas')), worker: inWorker }
  })
  console.log(renderers)
  for (const [where, name] of Object.entries(renderers)) expect(name, where).not.toMatch(/SwiftShader|Basic Render|llvmpipe|software/i)
})
