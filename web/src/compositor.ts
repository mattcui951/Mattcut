import { colorGrade, hueMatrix, type Grade } from './color'
import { exportDimensions, type BlendMode, type CanvasPatternName, type Visual } from './model'
import {
  BACKGROUND,
  between,
  clamp,
  dimensions,
  visualDefaults,
  visualGeometry,
  type Frame,
  type Layer,
  type Picture,
  type VisualSettings,
} from './render-composition'
import { drawTitles, visibleTitles, type TextCue } from './titles'

/** `scale` is below 1 when the picture was scaled down to fit the card. Width and height stay the original ones. */
type Texture = { texture: WebGLTexture; width: number; height: number; scale?: number; mipmaps?: boolean }
type Upload = Texture & { source?: string }
type Target = Texture & { framebuffer: WebGLFramebuffer }
type Rect = { x: number; y: number; width: number; height: number }
type Quad = {
  /** The part of the texture to draw, in fractions of its size. The whole texture when left out. */
  source?: Rect
  /** Centre and size in output pixels. The whole output when left out. */
  x?: number
  y?: number
  width?: number
  height?: number
  rotation?: number
  mirrorX?: boolean
  mirrorY?: boolean
  opacity?: number
  grade?: ReturnType<typeof colorGrade>
  blendMode?: BlendMode
  repeat?: boolean
  /** Fade over to this picture, also where it is transparent, instead of laying it on top. */
  replace?: boolean
}
type Program = { program: WebGLProgram; uniform: (name: string) => WebGLUniformLocation | null }
type Resources = ReturnType<typeof build>

const shapes = { '16:9': 16 / 9, '9:16': 9 / 16, '1:1': 1 }
const whole: Rect = { x: 0, y: 0, width: 1, height: 1 }
const blendIndex: Record<BlendMode, number> = {
  normal: 0, lighten: 1, screen: 2, darken: 3, multiply: 4, overlay: 5, 'soft-light': 6, difference: 7,
}

// Row 0 of every texture and framebuffer is the top row. Only the final copy to the canvas is flipped.
const quadVertex = `#version 300 es
uniform vec2 output_size, center, size, mirror;
uniform vec4 source;
uniform vec2 turn;
uniform float flip;
out vec2 local, uv;
void main() {
  vec2 corner = vec2(gl_VertexID & 1, gl_VertexID >> 1);
  // One extra pixel on each side leaves room for the smooth edge.
  local = corner * (size + 2.0) - 1.0;
  uv = source.xy + local / size * source.zw;
  vec2 point = (local - size * 0.5) * mirror;
  point = center + vec2(point.x * turn.x - point.y * turn.y, point.x * turn.y + point.y * turn.x);
  gl_Position = vec4((point / output_size * 2.0 - 1.0) * vec2(1.0, flip), 0.0, 1.0);
}`

const quadFragment = `#version 300 es
precision highp float;
uniform sampler2D picture, below;
uniform vec2 size;
uniform vec4 bounds;
uniform float opacity;
uniform int blend;
// x: saturation, y: sepia, z: contrast, w: brightness
uniform vec4 grades[2];
uniform mat3 hues[2];
uniform bool graded;
uniform float amount;
in vec2 local, uv;
out vec4 color;

vec3 grade(vec3 rgb, vec4 settings, mat3 hue) {
  float gray = dot(rgb, vec3(0.213, 0.715, 0.072));
  rgb = clamp(gray + (rgb - gray) * settings.x, 0.0, 1.0);
  vec3 sepia = vec3(
    dot(rgb, vec3(0.393, 0.769, 0.189)),
    dot(rgb, vec3(0.349, 0.686, 0.168)),
    dot(rgb, vec3(0.272, 0.534, 0.131)));
  rgb = clamp(rgb + settings.y * (sepia - rgb), 0.0, 1.0);
  rgb = clamp(hue * rgb, 0.0, 1.0);
  rgb = clamp(settings.z * (rgb - 0.5) + 0.5, 0.0, 1.0);
  return clamp(settings.w * rgb, 0.0, 1.0);
}

vec3 mixed(vec3 b, vec3 s) {
  if (blend == 1) return max(b, s);
  if (blend == 2) return b + s - b * s;
  if (blend == 3) return min(b, s);
  if (blend == 4) return b * s;
  if (blend == 5) return mix(2.0 * b * s, 1.0 - 2.0 * (1.0 - b) * (1.0 - s), step(0.5, b));
  if (blend == 6) {
    vec3 d = mix(((16.0 * b - 12.0) * b + 4.0) * b, sqrt(b), step(0.25, b));
    return mix(b - (1.0 - 2.0 * s) * b * (1.0 - b), b + (2.0 * s - 1.0) * (d - b), step(0.5, s));
  }
  return abs(b - s);
}

void main() {
  // How much of this output pixel the picture covers, measured along its own axes.
  vec2 inside = clamp(min(local + 0.5, size) - max(local - 0.5, 0.0), 0.0, 1.0);
  float coverage = inside.x * inside.y;
  if (coverage <= 0.0) discard;
  color = textureGrad(picture, clamp(uv, bounds.xy, bounds.zw), dFdx(uv), dFdy(uv));
  if (graded && color.a > 0.0) {
    vec3 rgb = min(color.rgb / color.a, 1.0);
    vec3 first = grade(rgb, grades[0], hues[0]);
    color.rgb = (amount > 0.0 ? mix(first, grade(rgb, grades[1], hues[1]), amount) : first) * color.a;
  }
  color *= opacity * coverage;
  if (blend > 0 && color.a > 0.0) {
    vec4 b = texelFetch(below, ivec2(gl_FragCoord.xy), 0);
    vec3 base = b.a > 0.0 ? min(b.rgb / b.a, 1.0) : vec3(0.0);
    // Normal blending adds what stays visible below.
    color.rgb = color.rgb * (1.0 - b.a) + color.a * b.a * mixed(base, min(color.rgb / color.a, 1.0));
  }
}`

const blurVertex = `#version 300 es
out vec2 uv;
void main() {
  uv = vec2(gl_VertexID & 1, gl_VertexID >> 1);
  gl_Position = vec4(uv * 2.0 - 1.0, 0.0, 1.0);
}`

const blurFragment = `#version 300 es
precision highp float;
uniform sampler2D picture;
uniform vec2 direction;
uniform float radius;
in vec2 uv;
out vec4 color;
void main() {
  int reach = int(ceil(3.0 * radius));
  float total = 0.0;
  color = vec4(0.0);
  for (int i = -reach; i <= reach; i++) {
    float weight = exp(-0.5 * float(i * i) / (radius * radius));
    color += weight * textureLod(picture, uv + float(i) * direction, 0.0);
    total += weight;
  }
  color /= total;
}`

function compile(gl: WebGL2RenderingContext, vertex: string, fragment: string): Program {
  const program = gl.createProgram()
  for (const [type, source] of [[gl.VERTEX_SHADER, vertex], [gl.FRAGMENT_SHADER, fragment]] as const) {
    const shader = gl.createShader(type)!
    gl.shaderSource(shader, source)
    gl.compileShader(shader)
    gl.attachShader(program, shader)
    // The program keeps it until the program itself is deleted.
    gl.deleteShader(shader)
  }
  gl.linkProgram(program)
  if (!gl.getProgramParameter(program, gl.LINK_STATUS) && !gl.isContextLost()) {
    const log = (gl.getAttachedShaders(program) ?? []).map((shader) => gl.getShaderInfoLog(shader)).join('\n')
    throw new Error(`The video shaders could not start. ${gl.getProgramInfoLog(program)} ${log}`)
  }
  const locations = new Map<string, WebGLUniformLocation | null>()
  return {
    program,
    uniform(name) {
      let location = locations.get(name)
      if (location === undefined) locations.set(name, (location = gl.getUniformLocation(program, name)))
      return location
    },
  }
}

function build(gl: WebGL2RenderingContext) {
  gl.disable(gl.DITHER)
  gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true)
  return {
    quad: compile(gl, quadVertex, quadFragment),
    blur: compile(gl, blurVertex, blurFragment),
    targets: new Map<string, Target>(),
    uploads: new Map<Picture, Upload>(),
    solids: new Map<string, Texture>(),
    pattern: undefined as (Texture & { key: string }) | undefined,
    /** The drawn texts, by the target they belong to. */
    titles: new Map<string, Texture & { cues: TextCue[]; fonts: number }>(),
  }
}

function canvas2d(width: number, height: number, willReadFrequently = false) {
  return new OffscreenCanvas(width, height).getContext('2d', { willReadFrequently })!
}

export class Compositor {
  private readonly gl: WebGL2RenderingContext
  private readonly fonts: FontFaceSet | undefined
  private resources: Resources
  private lostContext = false
  private fontLoads = 0
  private width = 0
  private height = 0
  /** Compounds drawn so far in this paint, and the targets that it used. */
  private compounds = 0
  private readonly drawn = new Set<string>()
  private textCanvas: OffscreenCanvasRenderingContext2D | undefined
  private colorCanvas: OffscreenCanvasRenderingContext2D | undefined
  private readonly colors = new Map<string, [number, number, number]>()

  constructor(
    private readonly canvas: HTMLCanvasElement | OffscreenCanvas,
    private readonly onRestored?: () => void,
  ) {
    const gl = canvas.getContext('webgl2', {
      alpha: false,
      antialias: false,
      premultipliedAlpha: true,
      preserveDrawingBuffer: true,
      powerPreference: 'high-performance',
    }) as WebGL2RenderingContext | null
    if (!gl)
      throw new Error(
        'MattCut needs WebGL 2 to draw video. Turn on graphics acceleration in your browser settings, or update your browser.',
      )
    this.gl = gl
    this.resources = build(gl)
    // Workers keep their fonts on the global scope.
    this.fonts = typeof document === 'undefined' ? (globalThis as { fonts?: FontFaceSet }).fonts : document.fonts
    this.fonts?.addEventListener('loadingdone', this.onFonts)
    canvas.addEventListener('webglcontextlost', this.onLost)
    canvas.addEventListener('webglcontextrestored', this.onContextRestored)
  }

  get lost(): boolean {
    return this.lostContext || this.gl.isContextLost()
  }

  private onFonts = () => {
    this.fontLoads++
  }

  private onLost = (event: Event) => {
    event.preventDefault()
    this.lostContext = true
  }

  private onContextRestored = () => {
    this.resources = build(this.gl)
    this.width = this.height = 0
    this.lostContext = false
    this.onRestored?.()
  }

  private resize(): void {
    const { gl, canvas } = this
    const { width, height } = canvas
    if (width === this.width && height === this.height) return
    const limit = gl.getParameter(gl.MAX_TEXTURE_SIZE) as number
    const viewport = gl.getParameter(gl.MAX_VIEWPORT_DIMS) as Int32Array
    if (
      width > Math.min(limit, viewport[0]) ||
      height > Math.min(limit, viewport[1]) ||
      gl.drawingBufferWidth !== width ||
      gl.drawingBufferHeight !== height
    )
      throw new Error(
        "This computer's graphics card cannot draw video at this size. Choose a lower resolution.",
      )
    this.width = width
    this.height = height
  }

  private createTexture(): WebGLTexture {
    const { gl } = this
    const texture = gl.createTexture()
    gl.activeTexture(gl.TEXTURE0)
    gl.bindTexture(gl.TEXTURE_2D, texture)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
    return texture
  }

  private upload(texture: WebGLTexture, source: TexImageSource): void {
    const { gl } = this
    gl.activeTexture(gl.TEXTURE0)
    gl.bindTexture(gl.TEXTURE_2D, texture)
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source)
  }

  /** The picture as a texture, uploaded once per paint. Still pictures stay until a paint does without them. */
  private texture(picture: Picture, used: Set<Picture>): Upload | undefined {
    const [width, height] = dimensions(picture)
    if (!width || !height) return undefined
    const { uploads } = this.resources
    let entry = uploads.get(picture)
    if (entry && used.has(picture)) return entry
    used.add(picture)
    const image = 'naturalWidth' in picture
    const still = image || !('getContext' in picture || 'videoWidth' in picture)
    const source = image ? picture.currentSrc : undefined
    const pixels = 'frame' in picture ? picture.frame : picture
    if (!pixels) return undefined
    if (entry && still && entry.source === source) return entry
    entry ??= { texture: this.createTexture(), width, height }
    const limit = this.gl.getParameter(this.gl.MAX_TEXTURE_SIZE) as number
    const scale = Math.min(1, limit / width, limit / height)
    Object.assign(entry, { width, height, source, scale, mipmaps: false })
    if (scale < 1) {
      // Positions are fractions of the picture, so the entry keeps the original size.
      const small = canvas2d(Math.max(1, Math.floor(width * scale)), Math.max(1, Math.floor(height * scale)))
      small.imageSmoothingQuality = 'high'
      small.drawImage(pixels, 0, 0, small.canvas.width, small.canvas.height)
      this.upload(entry.texture, small.canvas)
    } else this.upload(entry.texture, pixels)
    uploads.set(picture, entry)
    return entry
  }

  private solid(value: 0 | 255): Texture {
    const { gl } = this
    const key = String(value)
    let entry = this.resources.solids.get(key)
    if (!entry) {
      entry = { texture: this.createTexture(), width: 1, height: 1 }
      gl.texImage2D(
        gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([value, value, value, 255]),
      )
      this.resources.solids.set(key, entry)
    }
    return entry
  }

  private target(name: string, width = this.width, height = this.height): Target {
    const { gl, resources } = this
    this.drawn.add(name)
    let entry = resources.targets.get(name)
    if (entry?.width !== width || entry.height !== height) {
      const texture = entry?.texture ?? this.createTexture()
      const framebuffer = entry?.framebuffer ?? gl.createFramebuffer()
      gl.activeTexture(gl.TEXTURE0)
      gl.bindTexture(gl.TEXTURE_2D, texture)
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, width, height, 0, gl.RGBA, gl.UNSIGNED_BYTE, null)
      gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer)
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0)
      entry = { texture, framebuffer, width, height }
      resources.targets.set(name, entry)
    }
    return entry
  }

  /** The name of a working target, which compounds of another shape have for themselves. */
  private sized(name: string): string {
    const { width, height } = this.canvas
    return this.width === width && this.height === height ? name : `${name}:${this.width}x${this.height}`
  }

  private quad(target: Target | null, texture: Texture, quad: Quad = {}): void {
    const { gl } = this
    const { program, uniform } = this.resources.quad
    const outputWidth = target?.width ?? this.width
    const outputHeight = target?.height ?? this.height
    const {
      source = whole, x = outputWidth / 2, y = outputHeight / 2, width = outputWidth, height = outputHeight,
      rotation = 0, opacity = 1, grade, blendMode = 'normal', repeat,
    } = quad
    if (!(width > 0 && height > 0) || opacity <= 0) return
    const sourceWidth = source.width * texture.width
    const sourceHeight = source.height * texture.height
    const reduction = Math.max(sourceWidth / width, sourceHeight / height)
    const mipmaps = reduction > 2 && !repeat

    gl.activeTexture(gl.TEXTURE1)
    const blend = blendIndex[blendMode] ?? 0
    if (blend && target) {
      const below = this.target(this.sized('below'), outputWidth, outputHeight)
      gl.bindFramebuffer(gl.READ_FRAMEBUFFER, target.framebuffer)
      gl.activeTexture(gl.TEXTURE1)
      gl.bindTexture(gl.TEXTURE_2D, below.texture)
      gl.copyTexSubImage2D(gl.TEXTURE_2D, 0, 0, 0, 0, 0, outputWidth, outputHeight)
    } else gl.bindTexture(gl.TEXTURE_2D, null)

    gl.activeTexture(gl.TEXTURE0)
    gl.bindTexture(gl.TEXTURE_2D, texture.texture)
    if (mipmaps && !texture.mipmaps) {
      gl.generateMipmap(gl.TEXTURE_2D)
      texture.mipmaps = true
    }
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, mipmaps ? gl.LINEAR_MIPMAP_LINEAR : gl.LINEAR)

    gl.bindFramebuffer(gl.FRAMEBUFFER, target?.framebuffer ?? null)
    gl.viewport(0, 0, outputWidth, outputHeight)
    gl.enable(gl.BLEND)
    gl.blendFunc(gl.ONE, quad.replace ? gl.ONE_MINUS_CONSTANT_ALPHA : gl.ONE_MINUS_SRC_ALPHA)
    if (quad.replace) gl.blendColor(0, 0, 0, clamp(opacity))
    gl.useProgram(program)
    gl.uniform1i(uniform('picture'), 0)
    gl.uniform1i(uniform('below'), 1)
    gl.uniform2f(uniform('output_size'), outputWidth, outputHeight)
    gl.uniform2f(uniform('center'), x, y)
    gl.uniform2f(uniform('size'), width, height)
    gl.uniform2f(uniform('mirror'), quad.mirrorX ? -1 : 1, quad.mirrorY ? -1 : 1)
    gl.uniform4f(uniform('source'), source.x, source.y, source.width, source.height)
    const angle = (rotation * Math.PI) / 180
    gl.uniform2f(uniform('turn'), Math.cos(angle), Math.sin(angle))
    gl.uniform1f(uniform('flip'), target ? 1 : -1)
    // Keep neighbouring pixels outside a crop from bleeding in, also from the smaller mipmap levels.
    const inset = Math.max(reduction, 1 / (texture.scale ?? 1)) / 2
    const insetX = Math.min(inset / texture.width, source.width / 2)
    const insetY = Math.min(inset / texture.height, source.height / 2)
    if (repeat) gl.uniform4f(uniform('bounds'), -1e6, -1e6, 1e6, 1e6)
    else
      gl.uniform4f(
        uniform('bounds'),
        source.x + insetX, source.y + insetY, source.x + source.width - insetX, source.y + source.height - insetY,
      )
    gl.uniform1f(uniform('opacity'), clamp(opacity))
    gl.uniform1i(uniform('blend'), blend)
    gl.uniform1i(uniform('graded'), grade ? 1 : 0)
    if (grade) {
      const looks = grade.amount === 1 ? [grade.graded] : grade.amount > 0 ? [grade.baseline, grade.graded] : [grade.baseline]
      gl.uniform1f(uniform('amount'), looks.length > 1 ? grade.amount : 0)
      looks.forEach((look: Grade, index) => {
        gl.uniform4f(uniform(`grades[${index}]`), look.saturation, look.sepia, look.contrast, look.brightness)
        // GLSL stores matrices by column.
        gl.uniformMatrix3fv(uniform(`hues[${index}]`), true, hueMatrix(look.hue).flat())
      })
    }
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4)
  }

  private layer(target: Target, texture: Texture | undefined, visual: VisualSettings = visualDefaults, zoom = 1, overlay = false) {
    if (!texture) return
    const geometry = visualGeometry(texture.width, texture.height, this.width, this.height, visual)
    const grade = colorGrade(visual)
    const look = grade.amount === 0 ? grade.baseline : grade.graded
    const plain = look.brightness === 1 && look.contrast === 1 && look.saturation === 1 && !look.sepia && !look.hue
    this.quad(target, texture, {
      source: {
        x: geometry.sourceX / texture.width,
        y: geometry.sourceY / texture.height,
        width: geometry.cropWidth / texture.width,
        height: geometry.cropHeight / texture.height,
      },
      x: (0.5 + visual.x) * this.width,
      y: (0.5 + visual.y) * this.height,
      width: Math.abs(geometry.width * zoom),
      height: Math.abs(geometry.height * zoom),
      rotation: visual.rotation,
      mirrorX: visual.mirrorX,
      mirrorY: visual.mirrorY,
      opacity: visual.opacity,
      grade: plain && (grade.amount === 0 || grade.amount === 1) ? undefined : grade,
      blendMode: overlay ? visual.blendMode : 'normal',
    })
  }

  private cover(target: Target, texture: Texture, margin = 0): void {
    const scale = Math.max((target.width + margin * 2) / texture.width, (target.height + margin * 2) / texture.height)
    this.quad(target, texture, { width: texture.width * scale, height: texture.height * scale })
  }

  private blur(target: Target, texture: Texture, strength: number): void {
    const { gl } = this
    const scale = Math.min(1, 384 / Math.max(this.width, this.height))
    const w = Math.max(1, Math.round(this.width * scale))
    const h = Math.max(1, Math.round(this.height * scale))
    const radius = Math.min(w, h) * (0.002 + 0.048 * (between(strength, 1, 100) / 100) ** 1.5)
    const margin = Math.ceil(3 * radius)
    const width = w + margin * 2
    const height = h + margin * 2
    const first = this.target('blur', width, height)
    const second = this.target('blurred', width, height)
    this.clear(first, [0, 0, 0], 0)
    this.cover(first, texture)
    const { program, uniform } = this.resources.blur
    for (const [from, to, x, y] of [[first, second, 1 / width, 0], [second, first, 0, 1 / height]] as const) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, to.framebuffer)
      gl.viewport(0, 0, width, height)
      gl.disable(gl.BLEND)
      gl.useProgram(program)
      gl.activeTexture(gl.TEXTURE1)
      gl.bindTexture(gl.TEXTURE_2D, null)
      gl.activeTexture(gl.TEXTURE0)
      gl.bindTexture(gl.TEXTURE_2D, from.texture)
      gl.uniform1i(uniform('picture'), 0)
      gl.uniform2f(uniform('direction'), x, y)
      gl.uniform1f(uniform('radius'), radius)
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4)
    }
    this.quad(target, first, {
      source: { x: margin / width, y: margin / height, width: w / width, height: h / height },
    })
  }

  private pattern(name: CanvasPatternName): Texture {
    const { gl, resources } = this
    const size = Math.max(8, Math.round(Math.min(this.width, this.height) / 18 / 2) * 2)
    const key = `${name}:${size}`
    if (resources.pattern?.key === key) return resources.pattern
    const brush = canvas2d(size, size)
    brush.fillStyle = '#292a2d'
    brush.fillRect(0, 0, size, size)
    brush.fillStyle = brush.strokeStyle = '#43454a'
    if (name === 'checker') {
      const half = size / 2
      brush.fillRect(0, 0, half, half)
      brush.fillRect(half, half, half, half)
    } else if (name === 'stripes') {
      brush.lineWidth = size / 5
      brush.beginPath()
      for (let offset = -size; offset <= size; offset += size) {
        brush.moveTo(offset, 0)
        brush.lineTo(offset + size, size)
      }
      brush.stroke()
    } else {
      brush.beginPath()
      brush.arc(size / 2, size / 2, size * 0.12, 0, Math.PI * 2)
      brush.fill()
    }
    const texture = resources.pattern?.texture ?? this.createTexture()
    this.upload(texture, brush.canvas)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.REPEAT)
    resources.pattern = { texture, width: size, height: size, key }
    return resources.pattern
  }

  /** Any CSS colour as numbers. An invalid one gives the default background. */
  private color(css: string): [number, number, number] {
    let color = this.colors.get(css)
    if (!color) {
      const context = (this.colorCanvas ??= canvas2d(1, 1, true))
      context.fillStyle = '#000'
      context.fillRect(0, 0, 1, 1)
      context.fillStyle = BACKGROUND
      context.fillStyle = css
      context.fillRect(0, 0, 1, 1)
      const [red, green, blue] = context.getImageData(0, 0, 1, 1).data
      color = [red / 255, green / 255, blue / 255]
      this.colors.set(css, color)
    }
    return color
  }

  private clear(target: Target, [red, green, blue]: readonly [number, number, number], alpha = 1): void {
    const { gl } = this
    gl.bindFramebuffer(gl.FRAMEBUFFER, target.framebuffer)
    gl.clearColor(red, green, blue, alpha)
    gl.clear(gl.COLOR_BUFFER_BIT)
  }

  private background(target: Target, frame: Frame, picture: Texture | undefined, used: Set<Picture>): void {
    this.clear(target, this.color(frame.background))
    const fill = frame.canvasFill
    if (fill?.mode === 'blur' && picture) this.blur(target, picture, fill.strength)
    if (fill?.mode === 'image' && frame.backgroundPicture) {
      const backdrop = this.texture(frame.backgroundPicture, used)
      if (backdrop) this.cover(target, backdrop)
    }
    if (fill?.mode === 'pattern') {
      const tile = this.pattern(fill.pattern)
      this.quad(target, tile, {
        source: { x: 0, y: 0, width: this.width / tile.width, height: this.height / tile.height },
        repeat: true,
      })
    }
  }

  private titles(target: Target, frame: Frame, name: string): void {
    const cues = visibleTitles(frame.texts, frame.time)
    if (!cues.length) return
    const { resources, width, height } = this
    let entry = resources.titles.get(name)
    if (
      !entry || entry.width !== width || entry.height !== height || entry.fonts !== this.fontLoads ||
      entry.cues.length !== cues.length || entry.cues.some((cue, index) => cue !== cues[index])
    ) {
      const context = (this.textCanvas ??= canvas2d(width, height))
      if (context.canvas.width !== width) context.canvas.width = width
      if (context.canvas.height !== height) context.canvas.height = height
      context.clearRect(0, 0, width, height)
      drawTitles(context, cues, frame.time)
      const texture = entry?.texture ?? this.createTexture()
      this.upload(texture, context.canvas)
      entry = { texture, width, height, cues, fonts: this.fontLoads }
      resources.titles.set(name, entry)
    }
    this.quad(target, entry)
  }

  /** The picture of a compound clip: its frame on a transparent target of the output's size, in its own shape. */
  private compound(frame: Frame, pictureOf: (layer: Layer) => Picture | undefined, used: Set<Picture>): Target {
    const { width, height } = this
    const name = 'compound:' + this.compounds++
    const size = !frame.ratio || Math.abs(width / height - shapes[frame.ratio]) < 0.01 ? { width, height } : exportDimensions(frame.ratio, Math.min(width, height))
    this.width = size.width
    this.height = size.height
    try {
      const target = this.target(name)
      this.compose(target, name, frame, (layer) => layer && pictureOf(layer), pictureOf, used)
      target.mipmaps = false
      return target
    } finally {
      this.width = width
      this.height = height
    }
  }

  /** `pictureOf` finds the pictures inside compounds, by the key of their layer. */
  paint(
    frame: Frame, current?: Picture, previous?: Picture, overlays: (Picture | undefined)[] = [],
    pictureOf: (layer: Layer) => Picture | undefined = () => undefined,
  ): void {
    if (this.lost) return
    this.resize()
    const { gl, resources } = this
    const used = new Set<Picture>()
    this.compounds = 0
    this.drawn.clear()
    const scene = this.target('scene')
    this.compose(scene, 'scene', frame, (_layer, place) => (place === 'current' ? current : place === 'previous' ? previous : overlays[place]), pictureOf, used)
    this.quad(null, scene)
    for (const [picture, { texture }] of resources.uploads)
      if (!used.has(picture)) {
        gl.deleteTexture(texture)
        resources.uploads.delete(picture)
      }
    for (const [name, { texture, framebuffer }] of resources.targets)
      if (name.includes(':') && !this.drawn.has(name)) {
        gl.deleteTexture(texture)
        gl.deleteFramebuffer(framebuffer)
        resources.targets.delete(name)
      }
    for (const [name, { texture }] of resources.titles)
      if (!this.drawn.has(name)) {
        gl.deleteTexture(texture)
        resources.titles.delete(name)
      }
  }

  /** Another size clears the canvas. This draws the last frame on it again, stretched to the new size. */
  keep(): void {
    const { canvas, resources } = this, scene = resources.targets.get('scene')
    if (this.lost || !scene || (canvas.width === this.width && canvas.height === this.height)) return
    this.resize()
    this.quad(null, scene)
    // The next paint can draw into the same target.
    scene.mipmaps = false
  }

  private compose(
    scene: Target, name: string, frame: Frame,
    own: (layer: Layer | undefined, place: 'current' | 'previous' | number) => Picture | undefined,
    pictureOf: (layer: Layer) => Picture | undefined, used: Set<Picture>,
  ): void {
    const { gl, width, height } = this
    const textureOf = (layer: Layer | undefined, place: 'current' | 'previous' | number) => {
      if (layer?.inner) return this.compound(layer.inner, pictureOf, used)
      const picture = own(layer, place)
      return picture && this.texture(picture, used)
    }
    // Inside a compound nothing lies below the shots.
    const background = (target: Target, picture: Texture | undefined) =>
      name === 'scene' ? this.background(target, frame, picture, used) : this.clear(target, [0, 0, 0], 0)
    const from = textureOf(frame.previous, 'previous')
    const to = textureOf(frame.current, 'current')
    background(scene, from ?? to)
    if (from) this.layer(scene, from, frame.previous?.visual, frame.zoom)
    if (to && from && frame.mix < 1) {
      const incoming = this.target(this.sized('incoming'))
      background(incoming, to)
      this.layer(incoming, to, frame.current?.visual, frame.zoom)
      if (frame.transition === 'wipe-left' || frame.transition === 'wipe-right') {
        const reveal = Math.round(width * frame.mix)
        gl.enable(gl.SCISSOR_TEST)
        gl.scissor(frame.transition === 'wipe-left' ? width - reveal : 0, 0, reveal, height)
        this.quad(scene, incoming, { replace: true })
        gl.disable(gl.SCISSOR_TEST)
      } else if (frame.transition === 'dip') {
        this.quad(scene, this.solid(0), { opacity: Math.min(1, frame.mix * 2) })
        this.quad(scene, incoming, { opacity: Math.max(0, frame.mix * 2 - 1), replace: true })
      } else this.quad(scene, incoming, { opacity: frame.mix, replace: true })
    } else if (to) this.layer(scene, to, frame.current?.visual, frame.zoom)
    if (frame.flash > 0) this.quad(scene, this.solid(255), { opacity: frame.flash })
    frame.overlays.forEach((layer, index) => this.layer(scene, textureOf(layer, index), layer.visual, 1, true))
    this.titles(scene, frame, name)
  }

  dispose(): void {
    const { gl, resources, canvas } = this
    this.fonts?.removeEventListener('loadingdone', this.onFonts)
    canvas.removeEventListener('webglcontextlost', this.onLost)
    canvas.removeEventListener('webglcontextrestored', this.onContextRestored)
    for (const { framebuffer } of resources.targets.values()) gl.deleteFramebuffer(framebuffer)
    for (const entry of [
      ...resources.targets.values(), ...resources.uploads.values(), ...resources.solids.values(),
      ...resources.titles.values(), resources.pattern,
    ])
      if (entry) gl.deleteTexture(entry.texture)
    gl.deleteProgram(resources.quad.program)
    gl.deleteProgram(resources.blur.program)
  }
}

let shared: Compositor | null | undefined
let sharedCanvas: OffscreenCanvas

export function paintFilterThumbnail(
  context: CanvasRenderingContext2D,
  picture: HTMLImageElement,
  visual: Pick<Required<Visual>, 'brightness' | 'contrast' | 'saturation' | 'exposure' | 'hue' | 'filter'>,
) {
  const { width, height } = context.canvas
  context.clearRect(0, 0, width, height)
  if (shared?.lost) {
    shared.dispose()
    shared = undefined
  }
  if (shared === undefined) {
    sharedCanvas = new OffscreenCanvas(width, height)
    try {
      shared = new Compositor(sharedCanvas)
    } catch {
      // The preview area explains that WebGL 2 is missing. The filter names stay usable.
      shared = null
    }
  }
  if (!shared) return
  if (sharedCanvas.width !== width) sharedCanvas.width = width
  if (sharedCanvas.height !== height) sharedCanvas.height = height
  shared.paint(
    {
      current: { visual: { ...visualDefaults, ...visual } } as Layer,
      previous: undefined,
      next: undefined,
      overlays: [],
      transition: 'cut',
      mix: 1,
      zoom: 1,
      flash: 0,
      background: BACKGROUND,
      texts: [],
      time: 0,
    },
    picture,
  )
  context.drawImage(sharedCanvas, 0, 0)
}
