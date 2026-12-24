const software = /swiftshader|llvmpipe|softpipe|basic render|software|warp\b/i

/** What a WebGL renderer name says for a person: the name of the graphics card, or that there is none. Nothing where the browser hides it. */
export function shortRenderer(raw: string | null | undefined): { name: string; software: boolean } | undefined {
  if (!raw || /^(webkit webgl|mozilla|generic renderer)$/i.test(raw.trim())) return
  if (software.test(raw)) return { name: 'the processor', software: true }
  // ANGLE (maker, card (id) and driver, version), with "ANGLE Metal Renderer:" before the card on a Mac.
  const inside = /^ANGLE \((.*)\)/.exec(raw)?.[1].split(/, (?![^(]*\))/)
  const card = (inside ? (inside[1] ?? inside[0]) : raw)
    .replace(/^ANGLE Metal Renderer: /, '').replace(/^Mesa (DRI )?/, '').replace(/\((R|TM|C)\)/gi, '').replace(/\s*\([^)]*\)/g, '')
    .replace(/\s+(Direct3D|OpenGL|Vulkan|D3D|vs_|ps_|\/PCI).*$/i, '').replace(/\/PCI.*$/i, '').replace(/, or similar$/, '').replace(/\s+/g, ' ').trim()
  return card ? { name: card, software: false } : undefined
}

let found: ReturnType<typeof shortRenderer> | null = null
/** What draws the video here. */
export function drawnBy() {
  if (found === null) {
    const gl = document.createElement('canvas').getContext('webgl2', { powerPreference: 'high-performance' })
    const info = gl?.getExtension('WEBGL_debug_renderer_info')
    found = shortRenderer(gl && gl.getParameter(info ? info.UNMASKED_RENDERER_WEBGL : gl.RENDERER))
    // Browsers allow only a few of these at a time.
    gl?.getExtension('WEBGL_lose_context')?.loseContext()
  }
  return found
}
