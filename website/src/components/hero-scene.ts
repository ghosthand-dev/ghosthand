// The hero picture of the landing page: a real-time three.js scene, drawn like an explainer
// diagram. An agent (the round bot) floats next to a wall of cloud iPhones and works them one
// after the other. One visit shows the loop of the product: a dotted link runs to a phone, a
// screenshot flies back to the bot, then every command is a spark that runs to the phone, and
// the app on the phone reacts when it arrives.
//
//   createHeroScene(root)      root holds a <canvas> and the labels ([data-anchor])
//     ├─ phones   one canvas texture each, painted by hero-screens.ts (a few per frame)
//     ├─ bot      glossy sphere, eyes in an emissive map, looks at the phone it works on
//     ├─ link     dots on a curve from the bot to that phone, the screenshot card, the spark
//     └─ labels   HTML elements, moved to projected 3D points every frame
//
// 1 unit is 1 cm. One loop is LOOP seconds: every visit of the bot lasts a quarter of it.

import * as THREE from 'three'
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js'
import { mergeVertices } from 'three/examples/jsm/utils/BufferGeometryUtils.js'
import { LOOP, SCREEN, paintScreen, type AppName } from './hero-screens.ts'

const PHONE = { w: 7.16, h: 14.76, d: 0.83, r: 1.3, pitchX: 8.7, pitchY: 16.4 }
const BOT_RADIUS = 7.6
/** The wall is a part of a cylinder, so every phone faces the viewer. */
const WALL_RADIUS = 85
const VISIT_SECONDS = LOOP / 4
/** A phone starts its app loop this long after the bot turns to it, when its screenshot was read. */
const VISIT_DELAY = 1.1
/** The screenshot card leaves the phone at this time of a visit and flies for this long. */
const SHOT = { at: 0.45, seconds: 0.7 }
/** A command spark leaves the bot this long before its action on the phone. */
const SPARK_SECONDS = 0.34
const LINK_DOTS = 42
/** Phone screens painted per frame. The phone the bot works on is painted every frame. */
const PAINTS_PER_FRAME = 5
const FOV = 26
const VIOLET = '#8d86ff'

/** `steps` are the commands of a visit: `at` is the time of the action in the app loop (hero-screens.ts). */
type Visit = { col: number; row: number; app: AppName; name: string; steps: readonly { at: number; command: string }[] }
type Layout = {
  cols: number
  rows: number
  wall: [number, number, number]
  wallYaw: number
  bot: [number, number, number]
  /** What the camera looks at, and half of the size it must show. */
  center: [number, number, number]
  half: { x: number; y: number }
  azimuth: number
  visits: Visit[]
}

const VISITS = {
  tiktok: { app: 'tiktok', name: 'TikTok', steps: [{ at: 0.5, command: 'swipe up' }, { at: 1.9, command: 'tap "Like"' }] },
  notes: { app: 'notes', name: 'Notes', steps: [{ at: 0.3, command: 'tap "Groceries"' }, { at: 0.75, command: 'type "oat milk"' }, { at: 2, command: 'tap "Done"' }] },
  store: { app: 'store', name: 'App Store', steps: [{ at: 1.2, command: 'tap "Get"' }] },
  settings: { app: 'settings', name: 'Settings', steps: [{ at: 1, command: 'tap "General"' }, { at: 2.2, command: 'tap "About"' }] },
} as const

const LAYOUTS: Record<'wide' | 'narrow', Layout> = {
  wide: {
    cols: 6,
    rows: 3,
    wall: [17, 31, 0],
    wallYaw: -0.24,
    bot: [-33, 29, 18],
    center: [-1, 32, 5],
    half: { x: 46, y: 29.5 },
    azimuth: -0.1,
    visits: [
      { col: 1, row: 1, ...VISITS.tiktok },
      { col: 3, row: 0, ...VISITS.notes },
      { col: 4, row: 2, ...VISITS.store },
      { col: 2, row: 2, ...VISITS.settings },
    ],
  },
  // The bot is under the wall. The visits keep away from the sides, where a chip would not fit.
  narrow: {
    cols: 5,
    rows: 3,
    wall: [0, 53, 0],
    wallYaw: 0,
    bot: [0, 9, 14],
    center: [0, 42, 4],
    half: { x: 24, y: 46 },
    azimuth: 0,
    visits: [
      { col: 2, row: 1, ...VISITS.tiktok },
      { col: 1, row: 0, ...VISITS.notes },
      { col: 3, row: 2, ...VISITS.store },
      { col: 1, row: 2, ...VISITS.settings },
    ],
  },
}
const MAX_PHONES = LAYOUTS.wide.cols * LAYOUTS.wide.rows
/** Apps of the phones the bot does not visit. */
const FILL: AppName[] = ['feed', 'home', 'browser', 'lock', 'tiktok', 'settings', 'notes', 'store']

const clamp01 = (x: number) => Math.min(1, Math.max(0, x))
const ramp = (t: number, a: number, b: number) => {
  const x = clamp01((t - a) / (b - a))
  return x * x * (3 - 2 * x)
}
const easeOut = (x: number) => 1 - (1 - clamp01(x)) ** 3
const mod = (x: number, m: number) => ((x % m) + m) % m

function roundedRect(w: number, h: number, r: number) {
  const s = new THREE.Shape()
  const x = -w / 2
  const y = -h / 2
  s.moveTo(x + r, y)
  s.lineTo(x + w - r, y)
  s.absarc(x + w - r, y + r, r, -Math.PI / 2, 0, false)
  s.lineTo(x + w, y + h - r)
  s.absarc(x + w - r, y + h - r, r, 0, Math.PI / 2, false)
  s.lineTo(x + r, y + h)
  s.absarc(x + r, y + h - r, r, Math.PI / 2, Math.PI, false)
  s.lineTo(x, y + r)
  s.absarc(x + r, y + r, r, Math.PI, Math.PI * 1.5, false)
  return s
}

// ---------------------------------------------------------------- iPhone

/** Geometry and materials shared by every phone: a titanium band, black glass, the screen. */
function createPhoneParts() {
  const bevel = 0.09
  const extruded = new THREE.ExtrudeGeometry(roundedRect(PHONE.w - 2 * bevel, PHONE.h - 2 * bevel, PHONE.r - bevel), {
    depth: PHONE.d - 2 * bevel,
    bevelEnabled: true,
    bevelThickness: bevel,
    bevelSize: bevel,
    bevelSegments: 3,
    curveSegments: 14,
  })
  extruded.translate(0, 0, -(PHONE.d - 2 * bevel) / 2)
  // Smooth normals over the corners, or the metal reflects in bands.
  extruded.deleteAttribute('uv')
  extruded.deleteAttribute('normal')
  const body = mergeVertices(extruded, 1e-4)
  body.computeVertexNormals()

  const screenW = PHONE.w - 0.62
  const screenH = PHONE.h - 0.62
  const screen = new THREE.ShapeGeometry(roundedRect(screenW, screenH, PHONE.r - 0.31), 14)
  const position = screen.attributes.position
  for (let i = 0; i < position.count; i++) screen.attributes.uv.setXY(i, position.getX(i) / screenW + 0.5, position.getY(i) / screenH + 0.5)

  return {
    body,
    face: new THREE.ShapeGeometry(roundedRect(PHONE.w - 0.24, PHONE.h - 0.24, PHONE.r - 0.12), 14),
    screen,
    button: new THREE.BoxGeometry(0.14, 1, 0.3),
    band: new THREE.MeshStandardMaterial({ color: '#9a9893', metalness: 1, roughness: 0.36 }),
    glass: new THREE.MeshStandardMaterial({ color: '#020202', roughness: 0.1 }),
    // Only the reflections of the glass: added over the screen.
    glare: new THREE.MeshStandardMaterial({ color: '#000000', metalness: 1, roughness: 0.03, envMapIntensity: 0.6, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false }),
  }
}

/** Side buttons as [x side, y center, length]: action, volume up, volume down, power. */
const BUTTONS: [number, number, number][] = [[-1, 3.9, 0.7], [-1, 2.5, 1.2], [-1, 1, 1.2], [1, 2, 2]]

function createPhone(parts: ReturnType<typeof createPhoneParts>, anisotropy: number) {
  const canvas = document.createElement('canvas')
  canvas.width = SCREEN.w * SCREEN.scale
  canvas.height = SCREEN.h * SCREEN.scale
  const ctx = canvas.getContext('2d')!
  const texture = new THREE.CanvasTexture(canvas)
  texture.colorSpace = THREE.SRGBColorSpace
  texture.anisotropy = anisotropy
  const screenMaterial = new THREE.MeshBasicMaterial({ map: texture, toneMapped: false })

  const holder = new THREE.Group() // its place on the wall
  const mover = new THREE.Group() // comes forward while the bot works on it
  holder.add(mover)
  const body = new THREE.Mesh(parts.body, parts.band)
  body.castShadow = true
  mover.add(body)
  const z = PHONE.d / 2
  for (const [mesh, dz] of [[new THREE.Mesh(parts.face, parts.glass), 0.004], [new THREE.Mesh(parts.screen, screenMaterial), 0.008], [new THREE.Mesh(parts.screen, parts.glare), 0.012]] as const) {
    mesh.position.z = z + dz
    mover.add(mesh)
  }
  for (const [side, y, length] of BUTTONS) {
    const button = new THREE.Mesh(parts.button, parts.band)
    button.position.set(side * (PHONE.w / 2 + 0.03), y, 0)
    button.scale.y = length
    mover.add(button)
  }
  /** Set by the layout: the app it runs, when its loop starts, and the visit of the bot (-1 for none). */
  const slot: { app: AppName; offset: number; visit: number; index: number } = { app: 'home', offset: 0, visit: -1, index: 0 }
  return { holder, mover, ctx, texture, screenMaterial, focus: 0, ...slot }
}

// ---------------------------------------------------------------- bot

/** Eye centers on the unit sphere: 0.3 to each side of the face, 0.1 above the middle. */
const EYE = { side: Math.asin(0.3), up: Math.asin(0.1), w: 0.25, h: 0.54 }

/** The agent: a glossy dark sphere. Its eyes are an emissive map, so they bend with the surface. */
function createBot() {
  const canvas = document.createElement('canvas')
  canvas.width = 1024
  canvas.height = 512
  const ctx = canvas.getContext('2d')!
  const texture = new THREE.CanvasTexture(canvas)
  texture.colorSpace = THREE.SRGBColorSpace
  let drawn = -1
  /** `open` is 1 for open eyes and 0 for closed ones. Redraws only when it changed. */
  function eyes(open: number) {
    const step = Math.round(open * 6) / 6
    if (step === drawn) return
    drawn = step
    ctx.fillStyle = '#000'
    ctx.fillRect(0, 0, 1024, 512)
    ctx.fillStyle = '#f5f6f0'
    const w = (EYE.w / (2 * Math.PI)) * 1024
    const h = (EYE.h / Math.PI) * 512 * Math.max(0.1, step)
    for (const side of [-1, 1]) {
      // The +z side of a three.js sphere is at u = 0.25.
      const x = (0.25 + (side * EYE.side) / (2 * Math.PI)) * 1024
      const y = (0.5 - EYE.up / Math.PI) * 512
      ctx.beginPath()
      ctx.roundRect(x - w / 2, y - h / 2, w, h, Math.min(w, h) / 2)
      ctx.fill()
    }
    texture.needsUpdate = true
  }
  eyes(1)
  const mesh = new THREE.Mesh(
    new THREE.SphereGeometry(1, 96, 64),
    new THREE.MeshPhysicalMaterial({ color: '#0b0b0d', roughness: 0.32, clearcoat: 1, clearcoatRoughness: 0.12, emissive: '#ffffff', emissiveMap: texture, emissiveIntensity: 1.5 }),
  )
  mesh.castShadow = true
  mesh.scale.setScalar(BOT_RADIUS)
  return { mesh, eyes }
}

// ---------------------------------------------------------------- set

const GRID_FRAGMENT = /* glsl */ `
  varying vec3 vWorld;
  uniform vec2 center;
  void main() {
    vec2 cell = vWorld.xz / 9.0;
    vec2 d = abs(fract(cell - 0.5) - 0.5) / fwidth(cell);
    float line = 1.0 - min(min(d.x, d.y), 1.0);
    float fade = smoothstep(95.0, 25.0, length(vWorld.xz - center));
    gl_FragColor = vec4(vec3(1.0), line * 0.1 * fade);
  }`

/** A faint grid that fades out around the scene, and the shadows on it. */
function createFloor() {
  const group = new THREE.Group()
  const plane = new THREE.PlaneGeometry(500, 500).rotateX(-Math.PI / 2)
  const grid = new THREE.Mesh(
    plane,
    new THREE.ShaderMaterial({
      uniforms: { center: { value: new THREE.Vector2() } },
      vertexShader: /* glsl */ `
        varying vec3 vWorld;
        void main() { vec4 w = modelMatrix * vec4(position, 1.0); vWorld = w.xyz; gl_Position = projectionMatrix * viewMatrix * w; }`,
      fragmentShader: GRID_FRAGMENT,
      transparent: true,
      depthWrite: false,
    }),
  )
  const shadow = new THREE.Mesh(plane, new THREE.ShadowMaterial({ color: '#000000', opacity: 0.55 }))
  shadow.position.y = 0.02
  shadow.receiveShadow = true
  group.add(grid, shadow)
  return { group, center: grid.material.uniforms.center.value as THREE.Vector2 }
}

/** A soft round light for sprites that are added over the picture. */
function createGlow() {
  const canvas = document.createElement('canvas')
  canvas.width = 128
  canvas.height = 128
  const ctx = canvas.getContext('2d')!
  const g = ctx.createRadialGradient(64, 64, 0, 64, 64, 64)
  g.addColorStop(0, 'rgb(255 255 255 / 1)')
  g.addColorStop(0.35, 'rgb(255 255 255 / 0.32)')
  g.addColorStop(1, 'rgb(255 255 255 / 0)')
  ctx.fillStyle = g
  ctx.fillRect(0, 0, 128, 128)
  const texture = new THREE.CanvasTexture(canvas)
  return (color: string) => new THREE.Sprite(new THREE.SpriteMaterial({ map: texture, color, opacity: 0, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false }))
}

/** A thin bright line around a phone: marks the one the bot works on. */
function createOutline() {
  const shape = roundedRect(PHONE.w + 0.5, PHONE.h + 0.5, PHONE.r + 0.25)
  shape.holes.push(new THREE.Path(roundedRect(PHONE.w + 0.16, PHONE.h + 0.16, PHONE.r + 0.08).getPoints(14)))
  return new THREE.Mesh(new THREE.ShapeGeometry(shape, 14), new THREE.MeshBasicMaterial({ color: '#dedaff', transparent: true, opacity: 0, toneMapped: false }))
}

/** The outline of a cloud (the lucide icon, 24 units wide) as a dashed line around the wall. */
function createCloudOutline() {
  const points: THREE.Vector3[] = []
  const arc = ({ cx, cy, r, from, to }: { cx: number; cy: number; r: number; from: number; to: number }) => {
    for (let i = 0; i <= 48; i++) {
      const a = from + ((to - from) * i) / 48
      points.push(new THREE.Vector3(cx + r * Math.cos(a) - 12, 12.5 - (cy + r * Math.sin(a)), 0))
    }
  }
  // SVG angles, y down: the big bump from its bottom to its right shoulder, then the small one.
  arc({ cx: 9, cy: 12, r: 7, from: Math.PI / 2, to: Math.PI * 2 - 0.29 })
  arc({ cx: 17.5, cy: 14.5, r: 4.5, from: -Math.PI / 2, to: Math.PI / 2 })
  const line = new THREE.LineLoop(new THREE.BufferGeometry().setFromPoints(points), new THREE.LineDashedMaterial({ color: '#ffffff', transparent: true, opacity: 0.3, dashSize: 0.22, gapSize: 0.2 }))
  line.computeLineDistances()
  return line
}

// ---------------------------------------------------------------- scene

export function createHeroScene(root: HTMLElement) {
  const canvas = root.querySelector('canvas')!
  const label = (name: string) => root.querySelector<HTMLElement>(`[data-anchor="${name}"]`)!
  const labels = { agent: label('agent'), fleet: label('fleet'), link: label('link'), chip: label('chip') }
  const chipApp = root.querySelector<HTMLElement>('[data-chip="app"]')!
  const chipCommand = root.querySelector<HTMLElement>('[data-chip="command"]')!

  // Throws when WebGL is not available: the caller keeps the page without the scene.
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true, powerPreference: 'high-performance' })
  renderer.setClearColor(0x000000, 0)
  renderer.toneMapping = THREE.ACESFilmicToneMapping
  renderer.shadowMap.enabled = true

  const scene = new THREE.Scene()
  const pmrem = new THREE.PMREMGenerator(renderer)
  const room = new RoomEnvironment()
  const environment = pmrem.fromScene(room, 0.04)
  room.dispose()
  scene.environment = environment.texture
  scene.environmentIntensity = 0.55
  const camera = new THREE.PerspectiveCamera(FOV, 1, 10, 800)

  const sun = new THREE.DirectionalLight('#ffffff', 2)
  sun.position.set(-40, 110, 70)
  sun.castShadow = true
  sun.shadow.mapSize.set(2048, 2048)
  sun.shadow.camera.left = -80
  sun.shadow.camera.right = 80
  sun.shadow.camera.top = 80
  sun.shadow.camera.bottom = -80
  sun.shadow.camera.far = 320
  sun.shadow.radius = 8
  sun.shadow.bias = -0.0006
  const rim = new THREE.DirectionalLight(VIOLET, 2.4)
  rim.position.set(60, 40, -70)
  scene.add(sun, sun.target, rim)

  const floor = createFloor()
  const wall = new THREE.Group()
  const cloud = createCloudOutline()
  wall.add(cloud)
  const bot = createBot()
  scene.add(floor.group, wall, bot.mesh)

  const parts = createPhoneParts()
  const phones = Array.from({ length: MAX_PHONES }, () => createPhone(parts, Math.min(4, renderer.capabilities.getMaxAnisotropy())))
  for (const phone of phones) wall.add(phone.holder)

  const dots = new THREE.InstancedMesh(new THREE.SphereGeometry(0.17, 10, 8), new THREE.MeshBasicMaterial({ color: '#d7d3ff', toneMapped: false }), LINK_DOTS)
  dots.frustumCulled = false
  const glow = createGlow()
  const aura = glow(VIOLET)
  aura.material.opacity = 0.34
  const spark = glow('#ffffff')
  spark.scale.setScalar(4.4)
  // The halo and the outline hang on the phone the bot works on.
  const halo = glow(VIOLET)
  halo.scale.set(PHONE.w * 3.4, PHONE.h * 2, 1)
  halo.position.z = -0.7
  const outline = createOutline()
  // The screenshot the bot reads: a small copy of the screen that flies from the phone to the bot.
  const shotFrame = new THREE.MeshBasicMaterial({ color: '#ffffff', transparent: true, toneMapped: false })
  const shotScreen = new THREE.MeshBasicMaterial({ transparent: true, toneMapped: false })
  const shot = new THREE.Group()
  shot.add(new THREE.Mesh(parts.face, shotFrame), new THREE.Mesh(parts.screen, shotScreen))
  shot.children[1].position.z = 0.02
  scene.add(dots, aura, spark, shot)

  let layout = LAYOUTS.wide
  let layoutName = ''
  let size = { w: 1, h: 1 }
  let distance = 200

  function applyLayout(name: keyof typeof LAYOUTS) {
    if (name === layoutName) return
    layoutName = name
    layout = LAYOUTS[name]
    wall.position.set(...layout.wall)
    wall.rotation.y = layout.wallYaw
    cloud.scale.setScalar((layout.cols * PHONE.pitchX + 22) / 20)
    cloud.position.set(-2, 1.5, -7)
    floor.center.set(layout.center[0], layout.center[2])
    sun.target.position.set(...layout.center)
    phones.forEach((phone, i) => {
      const col = i % layout.cols
      const row = Math.floor(i / layout.cols)
      phone.holder.visible = row < layout.rows
      const angle = ((col - (layout.cols - 1) / 2) * PHONE.pitchX) / WALL_RADIUS
      phone.holder.position.set(WALL_RADIUS * Math.sin(angle), ((layout.rows - 1) / 2 - row) * PHONE.pitchY, WALL_RADIUS * (1 - Math.cos(angle)))
      phone.holder.rotation.y = -angle
      phone.index = i
      phone.visit = layout.visits.findIndex((visit) => visit.col === col && visit.row === row)
      phone.app = phone.visit < 0 ? FILL[(col * 3 + row * 5) % FILL.length] : layout.visits[phone.visit].app
      // Phones the bot does not visit start their loops at scattered times.
      phone.offset = phone.visit < 0 ? mod(i * 4.37, LOOP) : phone.visit * VISIT_SECONDS + VISIT_DELAY
    })
  }

  function resize() {
    const w = root.clientWidth
    const h = root.clientHeight
    if (!w || !h) return
    size = { w, h }
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2))
    renderer.setSize(w, h, false)
    camera.aspect = w / h
    camera.updateProjectionMatrix()
    applyLayout(w / h < 1.1 ? 'narrow' : 'wide')
    const tan = Math.tan((FOV * Math.PI) / 360)
    distance = Math.max(layout.half.y / tan, layout.half.x / (tan * camera.aspect))
    if (!running) frame(time, 0)
  }

  function paint(phone: (typeof phones)[number], t: number) {
    const local = t - phone.offset
    // A visited phone shows the same content every loop: its chip names that content.
    paintScreen({ ctx: phone.ctx, app: phone.app, t: mod(local, LOOP), n: phone.visit < 0 ? Math.floor(local / LOOP) + phone.index : 0 })
    phone.texture.needsUpdate = true
  }

  const point = new THREE.Vector3()
  /** Moves a label to a point of the scene. `margin` keeps a wide label inside the picture. */
  function place({ el, at, opacity = 1, margin = 0 }: { el: HTMLElement; at: THREE.Vector3; opacity?: number; margin?: number }) {
    point.copy(at).project(camera)
    const x = Math.min(size.w - margin, Math.max(margin, (point.x * 0.5 + 0.5) * size.w))
    el.style.transform = `translate3d(${x.toFixed(1)}px, ${((-point.y * 0.5 + 0.5) * size.h).toFixed(1)}px, 0)`
    el.style.setProperty('--o', opacity.toFixed(2))
  }

  const pointer = { x: 0, y: 0, tx: 0, ty: 0 }
  const center = new THREE.Vector3()
  const botHome = new THREE.Vector3()
  const target = new THREE.Vector3()
  const from = new THREE.Vector3()
  const control = new THREE.Vector3()
  const toPhone = new THREE.Vector3()
  const toCamera = new THREE.Vector3()
  const anchor = new THREE.Vector3()
  const aim = new THREE.Object3D()
  const matrix = new THREE.Matrix4()
  const curve = new THREE.QuadraticBezierCurve3()
  let paintCursor = 0
  let shownChip = ''
  let marked: (typeof phones)[number] | undefined
  let painted = false

  /** Draws the scene at time `t` (seconds since it started). `dt` is 0 for a still frame. */
  function frame(t: number, dt: number) {
    const visitIndex = Math.floor(t / VISIT_SECONDS) % layout.visits.length
    const sinceVisit = t % VISIT_SECONDS
    const leaving = 1 - ramp(sinceVisit, VISIT_SECONDS - 0.4, VISIT_SECONDS - 0.1)
    const linked = ramp(sinceVisit, 0.1, 0.5) * leaving
    const visit = layout.visits[visitIndex]
    const active = phones.find((phone) => phone.holder.visible && phone.visit === visitIndex)!
    // The chip says what the bot does now: it reads the screen first, then sends its commands.
    const step = visit.steps.findLast((step) => sinceVisit >= VISIT_DELAY + step.at - SPARK_SECONDS)
    const command = step ? step.command : 'screenshot'
    if (visit.name + command !== shownChip) {
      shownChip = visit.name + command
      chipApp.textContent = visit.name
      chipCommand.textContent = command
    }
    if (active !== marked) {
      marked = active
      active.mover.add(halo, outline)
      shotScreen.map = active.texture
      shotScreen.needsUpdate = true
    }
    halo.material.opacity = 0.55 * linked
    outline.material.opacity = linked

    // Camera: a slow drift plus a little parallax from the pointer.
    const follow = dt ? 1 - Math.exp(-dt * 4) : 1
    pointer.x += (pointer.tx - pointer.x) * follow
    pointer.y += (pointer.ty - pointer.y) * follow
    const azimuth = layout.azimuth + 0.05 * Math.sin(t * 0.23) + pointer.x * 0.07
    const elevation = 0.1 + 0.015 * Math.sin(t * 0.17) - pointer.y * 0.04
    center.set(...layout.center)
    camera.position.set(Math.sin(azimuth) * Math.cos(elevation), Math.sin(elevation), Math.cos(azimuth) * Math.cos(elevation)).multiplyScalar(distance).add(center)
    camera.lookAt(center)

    // Phones rise in one after the other, then the one the bot works on comes forward.
    const ease = dt ? 1 - Math.exp(-dt * 9) : 1
    for (const phone of phones) {
      if (!phone.holder.visible) continue
      phone.focus += ((phone === active ? leaving : 0) - phone.focus) * ease
      const arrived = easeOut((t - 0.1 - phone.index * 0.04) / 0.8)
      phone.mover.position.set(0, (arrived - 1) * 5, phone.focus * 2.6)
      phone.mover.scale.setScalar((0.82 + 0.18 * arrived) * (1 + phone.focus * 0.07))
      phone.screenMaterial.color.setScalar((0.74 + 0.26 * phone.focus) * arrived)
    }
    if (!painted || !dt) {
      for (const phone of phones) if (phone.holder.visible) paint(phone, t)
      painted = true
    } else {
      paint(active, t)
      for (let i = 0; i < PAINTS_PER_FRAME; i++) {
        const phone = phones[paintCursor++ % phones.length]
        if (phone.holder.visible && phone !== active) paint(phone, t)
      }
    }
    scene.updateMatrixWorld()

    // The bot bobs, blinks and looks between the phone and the viewer.
    botHome.set(...layout.bot)
    bot.mesh.position.copy(botHome).setY(botHome.y + Math.sin(t * 1.4) * 0.7)
    // It swells for a moment when the screenshot arrives.
    const read = (sinceVisit - SHOT.at - SHOT.seconds) / 0.35
    bot.mesh.scale.setScalar(BOT_RADIUS * easeOut((t - 0.05) / 0.7) * (1 + (read > 0 && read < 1 ? 0.05 * Math.sin(read * Math.PI) : 0)))
    aura.position.copy(bot.mesh.position)
    aura.scale.setScalar(BOT_RADIUS * 4.4 * easeOut((t - 0.05) / 0.7))
    active.mover.localToWorld(target.set(0, 0, PHONE.d / 2 + 0.5))
    toPhone.copy(target).sub(bot.mesh.position).normalize()
    toCamera.copy(camera.position).sub(bot.mesh.position).normalize()
    aim.position.copy(bot.mesh.position)
    aim.lookAt(anchor.copy(toPhone).lerp(toCamera, 0.7).add(bot.mesh.position))
    bot.mesh.quaternion.slerp(aim.quaternion, dt ? 1 - Math.exp(-dt * 7) : 1)
    const blink = mod(t, 3.7)
    bot.eyes(blink < 0.16 ? Math.abs(blink - 0.08) / 0.08 : 1)

    // The link: dots that grow from the bot to the phone. They swell where the spark passes.
    from.copy(bot.mesh.position).addScaledVector(toPhone, BOT_RADIUS * 1.12)
    control.copy(from).add(target).multiplyScalar(0.5).add(anchor.set(0, 7, 7))
    curve.v0.copy(from)
    curve.v1.copy(control)
    curve.v2.copy(target)
    const grown = ramp(sinceVisit, 0.1, 0.5)
    // Every command is a spark from the bot that reaches the phone at the time of its action.
    let sparkAt = -1
    for (const step of visit.steps) {
      const sent = (sinceVisit - (VISIT_DELAY + step.at - SPARK_SECONDS)) / SPARK_SECONDS
      if (sent > 0 && sent < 1) sparkAt = sent * sent * (3 - 2 * sent)
    }
    spark.material.opacity = sparkAt < 0 ? 0 : Math.sin(sparkAt * Math.PI) ** 0.4
    if (sparkAt >= 0) curve.getPoint(sparkAt, spark.position)
    for (let i = 0; i < LINK_DOTS; i++) {
      const u = (i + 0.5) / LINK_DOTS
      const scale = u > grown ? 0 : leaving * (0.8 + (sparkAt < 0 ? 0 : 1.6 * Math.exp(-((u - sparkAt) ** 2) / 0.005)))
      curve.getPoint(u, point)
      dots.setMatrixAt(i, matrix.makeScale(scale, scale, scale).setPosition(point))
    }
    dots.instanceMatrix.needsUpdate = true

    // The screenshot card flies the other way and shrinks into the bot.
    const flown = (sinceVisit - SHOT.at) / SHOT.seconds
    shot.visible = flown > 0 && flown < 1
    if (shot.visible) {
      curve.getPoint(1 - flown * flown * (3 - 2 * flown), shot.position)
      active.mover.getWorldQuaternion(shot.quaternion)
      shot.scale.setScalar(0.92 - 0.72 * flown * flown)
      shotFrame.opacity = shotScreen.opacity = Math.min(1, flown * 8, (1 - flown) * 5)
    }

    renderer.render(scene, camera)

    place({ el: labels.agent, at: anchor.copy(bot.mesh.position).setY(bot.mesh.position.y + BOT_RADIUS * 1.1) })
    place({ el: labels.fleet, at: phones[layout.cols - 1].mover.localToWorld(anchor.set(0, PHONE.h / 2 + 0.7, 0)), margin: 48 })
    place({ el: labels.chip, at: active.mover.localToWorld(anchor.set(0, PHONE.h / 2 + 0.9, 0)), opacity: linked, margin: 88 })
    // In the narrow layout the link runs over the wall: no room for its label.
    place({ el: labels.link, at: curve.getPoint(0.3, anchor), opacity: layout === LAYOUTS.wide ? linked : 0, margin: 52 })
    root.dataset.ready = ''
  }

  // The loop runs only while the scene is on screen. With reduced motion it is one still frame.
  const still = window.matchMedia('(prefers-reduced-motion: reduce)').matches
  let time = still ? 2.45 : 0
  let running = false
  let raf = 0
  let last = 0
  function tick(now: number) {
    raf = requestAnimationFrame(tick)
    // The first timestamp can be older than the time the loop started at.
    const dt = Math.min(0.05, Math.max(0, (now - last) / 1000))
    last = now
    time += dt
    frame(time, dt)
  }
  function run(on: boolean) {
    if (on === running || still) return
    running = on
    cancelAnimationFrame(raf)
    if (!on) return
    last = performance.now()
    raf = requestAnimationFrame(tick)
  }

  const onPointer = (event: PointerEvent) => {
    const rect = root.getBoundingClientRect()
    pointer.tx = ((event.clientX - rect.left) / rect.width) * 2 - 1
    pointer.ty = ((event.clientY - rect.top) / rect.height) * 2 - 1
  }
  const onLeave = () => {
    pointer.tx = 0
    pointer.ty = 0
  }
  root.addEventListener('pointermove', onPointer)
  root.addEventListener('pointerleave', onLeave)
  const resizes = new ResizeObserver(resize)
  resizes.observe(root)
  const views = new IntersectionObserver(([entry]) => run(entry.isIntersecting))
  views.observe(root)
  resize()

  return {
    dispose() {
      run(false)
      cancelAnimationFrame(raf)
      resizes.disconnect()
      views.disconnect()
      root.removeEventListener('pointermove', onPointer)
      root.removeEventListener('pointerleave', onLeave)
      scene.traverse((object) => {
        if (!(object instanceof THREE.Mesh || object instanceof THREE.Line || object instanceof THREE.Sprite)) return
        object.geometry.dispose()
        for (const material of [object.material].flat()) {
          for (const value of Object.values(material)) if (value instanceof THREE.Texture) value.dispose()
          material.dispose()
        }
      })
      sun.shadow.dispose()
      dots.dispose()
      environment.dispose()
      pmrem.dispose()
      renderer.dispose()
    },
  }
}