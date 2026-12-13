// App screens for the iPhones of the hero scene (hero-scene.ts), painted on 2D canvases that the
// scene uses as textures. Each painter is a pure function of the time in its loop: it acts in the
// first 3 seconds (the part the agent is shown doing), stays alive until second 12 and rests after.
// The scene sends its commands at the times of these actions (VISITS in hero-scene.ts).
// Coordinates are iPhone points at 180 x 390.
//
// The wall is labelled "Cloud iPhones": show only what a cloud iPhone does (no Messages, no
// Wi-Fi networks, no calls).

export const SCREEN = { w: 180, h: 390, scale: 1.5 }
/** Seconds of one app loop. */
export const LOOP = 16

export type AppName = 'tiktok' | 'notes' | 'store' | 'settings' | 'feed' | 'home' | 'browser' | 'lock'
/** `t` is the time in the loop, `n` grows by one every loop: use it to vary the content. */
type Painter = (ctx: CanvasRenderingContext2D, t: number, n: number) => void

const FONT = '-apple-system, "SF Pro Text", Inter, system-ui, sans-serif'
const BLUE = '#0a84ff'
const RED = '#ff3b5c'

const clamp01 = (x: number) => Math.min(1, Math.max(0, x))
/** 0 before `a`, 1 after `b`, eased between. */
const ramp = (t: number, a: number, b: number) => {
  const x = clamp01((t - a) / (b - a))
  return x * x * (3 - 2 * x)
}
const pick = <T,>(list: T[], n: number) => list[((n % list.length) + list.length) % list.length]

function box(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number, color: string | CanvasGradient) {
  ctx.beginPath()
  ctx.roundRect(x, y, w, h, r)
  ctx.fillStyle = color
  ctx.fill()
}

function dot(ctx: CanvasRenderingContext2D, x: number, y: number, r: number, color: string | CanvasGradient) {
  ctx.beginPath()
  ctx.arc(x, y, r, 0, Math.PI * 2)
  ctx.fillStyle = color
  ctx.fill()
}

function label(ctx: CanvasRenderingContext2D, text: string, x: number, y: number, { size = 8, weight = 400, color = '#fff', align = 'left' }: { size?: number; weight?: number; color?: string; align?: CanvasTextAlign } = {}) {
  ctx.font = `${weight} ${size}px ${FONT}`
  ctx.textAlign = align
  ctx.fillStyle = color
  ctx.fillText(text, x, y)
}

function gradient(ctx: CanvasRenderingContext2D, y0: number, y1: number, from: string, to: string) {
  const g = ctx.createLinearGradient(0, y0, 180, y1)
  g.addColorStop(0, from)
  g.addColorStop(1, to)
  return g
}

function heart(ctx: CanvasRenderingContext2D, x: number, y: number, s: number, color: string) {
  ctx.beginPath()
  ctx.moveTo(x, y + s * 0.38)
  ctx.bezierCurveTo(x - s * 0.66, y - s * 0.04, x - s * 0.36, y - s * 0.56, x, y - s * 0.2)
  ctx.bezierCurveTo(x + s * 0.36, y - s * 0.56, x + s * 0.66, y - s * 0.04, x, y + s * 0.38)
  ctx.fillStyle = color
  ctx.fill()
}

/** The ring of a tap, for 0.5 s after `at`. */
function tap(ctx: CanvasRenderingContext2D, t: number, at: number, x: number, y: number) {
  const p = (t - at) / 0.5
  if (p < 0 || p > 1) return
  ctx.beginPath()
  ctx.arc(x, y, 6 + p * 12, 0, Math.PI * 2)
  ctx.fillStyle = `rgb(255 255 255 / ${0.3 * (1 - p)})`
  ctx.fill()
  ctx.lineWidth = 1.6
  ctx.strokeStyle = `rgb(255 255 255 / ${1 - p})`
  ctx.stroke()
}

/** A finger that drags up from y0 to y1 between `at` and `at + 0.5`. */
function swipe(ctx: CanvasRenderingContext2D, t: number, at: number, y0: number, y1: number) {
  const p = (t - at) / 0.5
  if (p < 0 || p > 1) return
  dot(ctx, 90, y0 + (y1 - y0) * ramp(p, 0, 1), 8, `rgb(255 255 255 / ${0.55 * Math.sin(p * Math.PI)})`)
}

/** Status bar, Dynamic Island and home indicator. */
function chrome(ctx: CanvasRenderingContext2D, color = '#fff') {
  label(ctx, '9:41', 20, 18.5, { size: 8.5, weight: 600, color })
  box(ctx, 64, 7, 52, 15.5, 7.75, '#000')
  for (let i = 0; i < 4; i++) box(ctx, 137 + i * 3.2, 16 - i * 1.6, 2.2, 3 + i * 1.6, 0.6, color)
  box(ctx, 152, 11, 14, 7, 2.2, color)
  box(ctx, 62, 381.5, 56, 2.6, 1.3, color)
}

// ---------------------------------------------------------------- TikTok

const VIDEOS = [
  { from: '#3b1d6e', to: '#e0476b', by: '@maya.runs', text: 'morning run by the sea' },
  { from: '#0d3b4f', to: '#38b28a', by: '@studio.kiln', text: 'glazing day, part 3' },
  { from: '#f08a1c', to: '#6b2bd9', by: '@leo.cooks', text: '10 minute dinner' },
  { from: '#16243f', to: '#4f8fd0', by: '@north.trail', text: 'first snow this year' },
  { from: '#4a1030', to: '#f0a23a', by: '@ines.draws', text: 'sketchbook tour' },
]

function video(ctx: CanvasRenderingContext2D, i: number, y: number, t: number) {
  const v = pick(VIDEOS, i)
  ctx.fillStyle = gradient(ctx, y, y + 390, v.from, v.to)
  ctx.fillRect(0, y, 180, 390)
  // Two soft lights that drift, so the video is never still.
  for (let k = 0; k < 2; k++) {
    const cx = 90 + Math.sin(t * 0.9 + i * 2 + k * 3) * 55
    const cy = y + 170 + Math.cos(t * 0.6 + i + k * 2) * 80
    const g = ctx.createRadialGradient(cx, cy, 0, cx, cy, 95)
    g.addColorStop(0, 'rgb(255 255 255 / 0.28)')
    g.addColorStop(1, 'rgb(255 255 255 / 0)')
    ctx.fillStyle = g
    ctx.fillRect(0, y, 180, 390)
  }
  label(ctx, v.by, 10, y + 322, { size: 8.5, weight: 600 })
  label(ctx, v.text, 10, y + 334, { size: 7.5 })
  label(ctx, '♫ original sound', 10, y + 346, { size: 6.5, color: 'rgb(255 255 255 / 0.8)' })
}

const tiktok: Painter = (ctx, t, n) => {
  const first = ramp(t, 0.5, 1)
  const second = ramp(t, 6.3, 6.8)
  const scroll = first + second
  for (let i = 0; i < 3; i++) video(ctx, n * 2 + i, (i - scroll) * 390, t)
  const liked = t > 1.9 && t < 6.5
  label(ctx, 'Following', 62, 40, { size: 8, weight: 500, color: 'rgb(255 255 255 / 0.6)', align: 'center' })
  label(ctx, 'For You', 108, 40, { size: 8, weight: 700, align: 'center' })
  box(ctx, 100, 44, 16, 1.6, 0.8, '#fff')
  dot(ctx, 161, 166, 11, '#fff')
  dot(ctx, 161, 166, 9.8, pick(VIDEOS, n * 2 + Math.round(scroll)).to)
  heart(ctx, 161, 204, 19, liked ? RED : '#fff')
  label(ctx, liked ? '24.2K' : '24.1K', 161, 221, { size: 6, weight: 600, align: 'center' })
  box(ctx, 152.5, 233, 17, 13.5, 5, '#fff')
  label(ctx, '318', 161, 257, { size: 6, weight: 600, align: 'center' })
  box(ctx, 155, 268, 12, 15, 2, '#fff')
  label(ctx, '2,041', 161, 293, { size: 6, weight: 600, align: 'center' })
  ctx.beginPath()
  ctx.moveTo(153, 312)
  ctx.lineTo(170, 305)
  ctx.lineTo(164, 320)
  ctx.closePath()
  ctx.fillStyle = '#fff'
  ctx.fill()
  // The big heart of a like.
  const pop = (t - 1.9) / 0.8
  if (pop > 0 && pop < 1) heart(ctx, 90, 190, 46 + 34 * (1 - (1 - pop) ** 3), `rgb(255 59 92 / ${1 - pop * pop})`)
  ctx.fillStyle = 'rgb(255 255 255 / 0.25)'
  ctx.fillRect(0, 353, 180, 1.2)
  ctx.fillStyle = '#fff'
  ctx.fillRect(0, 353, 180 * ((t * 0.11) % 1), 1.2)
  ctx.fillStyle = '#000'
  ctx.fillRect(0, 354.2, 180, 36)
  const tabs = ['Home', 'Friends', '', 'Inbox', 'Profile']
  tabs.forEach((name, i) => label(ctx, name, 20 + i * 35, 371, { size: 5.8, weight: 600, align: 'center', color: i ? 'rgb(255 255 255 / 0.6)' : '#fff' }))
  box(ctx, 78, 361, 24, 15, 5, '#fff')
  label(ctx, '+', 90, 372.5, { size: 12, weight: 500, color: '#000', align: 'center' })
  chrome(ctx)
  swipe(ctx, t, 0.5, 285, 130)
  tap(ctx, t, 1.9, 161, 204)
  swipe(ctx, t, 6.3, 285, 130)
}

// ---------------------------------------------------------------- Notes

const NOTE_ITEMS = ['oat milk', 'coffee', 'lemons']
const NOTE_LIST: [title: string, preview: string][] = [['Groceries', 'eggs, bread'], ['Trip to Lisbon', 'Flights, hotel, day trips'], ['Ideas', 'A small app that'], ['Reading list', 'Three books for spring']]
const YELLOW = '#ffd60a'

/** The iOS keyboard, without letters. `typed` is the number of typed letters: one key lights up for each. */
function keyboard(ctx: CanvasRenderingContext2D, top: number, typed: number) {
  ctx.fillStyle = '#1b1b1d'
  ctx.fillRect(0, top, 180, 200)
  const rows = [10, 9, 7]
  rows.forEach((count, row) => {
    const x0 = (180 - count * 17.2) / 2
    const lit = typed > 0 && row === typed % 3 ? (typed * 7 + row * 3) % count : -1
    for (let i = 0; i < count; i++) box(ctx, x0 + i * 17.2 + 1.2, top + 6 + row * 26, 14.8, 21, 3.5, i === lit ? '#aeaeb2' : '#4a4a4e')
  })
  box(ctx, 44, top + 84, 92, 21, 3.5, '#4a4a4e')
}

const notes: Painter = (ctx, t, n) => {
  const item = pick(NOTE_ITEMS, n)
  const edit = ramp(t, 0.35, 0.65) - ramp(t, 9, 9.35)
  const saved = t > 2 && t < 11.6
  ctx.fillStyle = '#000'
  ctx.fillRect(0, 0, 180, 390)
  // The list of notes. The preview of the first one has the new item once it is saved.
  const x = -54 * edit
  label(ctx, 'Notes', x + 12, 62, { size: 17, weight: 700 })
  box(ctx, x + 12, 72, 156, 20, 6, '#1c1c1e')
  label(ctx, 'Search', x + 22, 85.5, { size: 8, color: 'rgb(255 255 255 / 0.4)' })
  box(ctx, x + 12, 102, 156, NOTE_LIST.length * 34, 9, '#1c1c1e')
  NOTE_LIST.forEach(([title, preview], i) => {
    const y = 102 + i * 34
    if (i === 0 && t > 0.2 && t < 0.6) {
      ctx.fillStyle = '#3a3a3c'
      ctx.fillRect(x + 12, y, 156, 34)
    }
    label(ctx, title, x + 22, y + 15, { size: 8.5, weight: 600 })
    label(ctx, i === 0 && saved ? preview + ', ' + item : preview, x + 22, y + 26, { size: 7, color: 'rgb(255 255 255 / 0.5)' })
    if (i) {
      ctx.fillStyle = 'rgb(255 255 255 / 0.1)'
      ctx.fillRect(x + 22, y, 146, 0.6)
    }
  })
  label(ctx, NOTE_LIST.length + ' Notes', x + 90, 366, { size: 6.5, align: 'center', color: 'rgb(255 255 255 / 0.5)' })
  if (edit > 0) {
    // The open note: the item is typed on a new line.
    const ex = 180 * (1 - edit)
    const keys = ramp(t, 0.5, 0.75) - ramp(t, 2.05, 2.35)
    const typed = Math.floor(clamp01((t - 0.75) / 1) * item.length)
    ctx.fillStyle = '#000'
    ctx.fillRect(ex, 0, 180, 390)
    label(ctx, '‹ Notes', ex + 10, 44, { size: 8.5, color: YELLOW })
    if (keys > 0.5) label(ctx, 'Done', ex + 170, 44, { size: 8.5, weight: 600, color: YELLOW, align: 'right' })
    label(ctx, NOTE_LIST[0][0], ex + 14, 78, { size: 15, weight: 700 })
    label(ctx, 'eggs', ex + 14, 98, { size: 10 })
    label(ctx, 'bread', ex + 14, 114, { size: 10 })
    label(ctx, item.slice(0, typed), ex + 14, 130, { size: 10 })
    if (keys > 0.5 && Math.sin(t * 9) > 0) {
      ctx.font = `400 10px ${FONT}`
      ctx.fillStyle = YELLOW
      ctx.fillRect(ex + 14.5 + ctx.measureText(item.slice(0, typed)).width, 121, 1, 11)
    }
    if (keys > 0) keyboard(ctx, 390 - 138 * keys + 26, t < 1.75 ? typed : 0)
  }
  chrome(ctx)
  tap(ctx, t, 0.3, 90, 119)
  tap(ctx, t, 2, 160, 41)
}
// ---------------------------------------------------------------- App Store

const STORE_APPS = [
  { name: 'Pocket Maps', kind: 'Navigation', from: '#34c0eb', to: '#2553e8' },
  { name: 'Lumen Notes', kind: 'Productivity', from: '#ffd24a', to: '#f0762b' },
  { name: 'Tempo Run', kind: 'Health & Fitness', from: '#7af0a0', to: '#0f9f6e' },
]

const store: Painter = (ctx, t, n) => {
  const app = pick(STORE_APPS, n)
  ctx.fillStyle = '#000'
  ctx.fillRect(0, 0, 180, 390)
  label(ctx, '‹ Search', 10, 44, { size: 8.5, color: BLUE })
  box(ctx, 12, 56, 58, 58, 13, gradient(ctx, 56, 114, app.from, app.to))
  dot(ctx, 41, 85, 13, 'rgb(255 255 255 / 0.9)')
  label(ctx, app.name, 80, 70, { size: 11.5, weight: 700 })
  label(ctx, app.kind, 80, 82, { size: 7, color: 'rgb(255 255 255 / 0.5)' })
  const loading = t > 1.2 && t < 2.6
  const installed = t >= 2.6 && t < 11.6
  if (loading) {
    ctx.lineWidth = 2
    ctx.strokeStyle = 'rgb(255 255 255 / 0.18)'
    ctx.beginPath()
    ctx.arc(89, 105, 8, 0, Math.PI * 2)
    ctx.stroke()
    ctx.strokeStyle = BLUE
    ctx.beginPath()
    ctx.arc(89, 105, 8, -Math.PI / 2, -Math.PI / 2 + ((t - 1.2) / 1.4) * Math.PI * 2)
    ctx.stroke()
    box(ctx, 86, 102, 6, 6, 1, BLUE)
  } else {
    box(ctx, 80, 96, 44, 18, 9, installed ? '#2c2c2e' : BLUE)
    label(ctx, installed ? 'Open' : 'Get', 102, 108, { size: 8, weight: 700, align: 'center', color: installed ? BLUE : '#fff' })
  }
  ctx.fillStyle = 'rgb(255 255 255 / 0.12)'
  ctx.fillRect(12, 126, 156, 0.6)
  const facts = [['4.8', '★★★★★'], ['#3', app.kind], ['4+', 'Age']]
  facts.forEach(([value, name], i) => {
    label(ctx, value, 38 + i * 52, 143, { size: 10, weight: 700, align: 'center', color: 'rgb(255 255 255 / 0.6)' })
    label(ctx, name, 38 + i * 52, 153, { size: 5.5, align: 'center', color: 'rgb(255 255 255 / 0.4)' })
  })
  const slide = 88 * (ramp(t, 5, 5.7) + ramp(t, 8.4, 9.1) - 2 * ramp(t, 11.2, 11.8))
  for (let i = 0; i < 4; i++) {
    const x = 12 + i * 88 - slide
    box(ctx, x, 166, 82, 172, 10, gradient(ctx, 166, 338, i % 2 ? app.to : app.from, i % 2 ? '#101014' : app.to))
    box(ctx, x + 10, 184, 46, 5, 2.5, 'rgb(255 255 255 / 0.85)')
    box(ctx, x + 10, 194, 62, 3.5, 1.75, 'rgb(255 255 255 / 0.45)')
    box(ctx, x + 10, 250, 62, 70, 7, 'rgb(255 255 255 / 0.18)')
  }
  ctx.fillStyle = '#0c0c0d'
  ctx.fillRect(0, 348, 180, 42)
  const tabs = ['Today', 'Games', 'Apps', 'Arcade', 'Search']
  tabs.forEach((name, i) => label(ctx, name, 20 + i * 35, 370, { size: 5.6, align: 'center', color: i === 4 ? BLUE : 'rgb(255 255 255 / 0.45)' }))
  chrome(ctx)
  tap(ctx, t, 1.2, 102, 105)
}

// ---------------------------------------------------------------- Settings (light)

const SETTINGS_ROWS: [name: string, color: string][] = [
  ['Airplane Mode', '#ff9500'],
  ['Wi-Fi', '#007aff'],
  ['Bluetooth', '#007aff'],
  ['General', '#8e8e93'],
  ['Battery', '#34c759'],
]
const GENERAL_ROWS: [name: string, value: string][] = [['About', ''], ['Software Update', ''], ['iPhone Storage', ''], ['Keyboard', ''], ['Language & Region', '']]
const ABOUT_ROWS: [name: string, value: string][] = [['Name', 'iPhone'], ['Model Name', 'iPhone'], ['Applications', '24'], ['Photos', '128'], ['Capacity', '128 GB']]

function settingsList(ctx: CanvasRenderingContext2D, x: number, pressed: boolean) {
  label(ctx, 'Settings', x + 12, 62, { size: 17, weight: 700, color: '#000' })
  box(ctx, x + 12, 72, 156, 20, 6, '#e3e3e8')
  label(ctx, 'Search', x + 22, 85.5, { size: 8, color: '#8a8a8e' })
  box(ctx, x + 12, 102, 156, 40, 9, '#fff')
  dot(ctx, x + 32, 122, 13, '#c7c7cc')
  label(ctx, 'iPhone', x + 52, 120, { size: 9, weight: 600, color: '#000' })
  label(ctx, 'Apple Account, iCloud', x + 52, 131, { size: 6.5, color: '#8a8a8e' })
  box(ctx, x + 12, 152, 156, SETTINGS_ROWS.length * 27, 9, '#fff')
  SETTINGS_ROWS.forEach(([name, color], i) => {
    const y = 152 + i * 27
    if (pressed && i === 3) {
      ctx.fillStyle = '#d6d6db'
      ctx.fillRect(x + 12, y, 156, 27)
    }
    box(ctx, x + 20, y + 6, 15, 15, 4, color)
    label(ctx, name, x + 42, y + 17, { size: 8.5, color: '#000' })
    if (i === 0) {
      box(ctx, x + 140, y + 6.5, 22, 14, 7, '#e3e3e8')
      dot(ctx, x + 147, y + 13.5, 5.8, '#fff')
    } else {
      label(ctx, '›', x + 161, y + 17, { size: 8.5, color: '#8a8a8e', align: 'right' })
    }
    if (i) {
      ctx.fillStyle = '#e3e3e8'
      ctx.fillRect(x + 42, y, 126, 0.6)
    }
  })
  box(ctx, x + 12, 300, 156, 54, 9, '#fff')
  ;[['Notifications', '#ff3b30'], ['Focus', '#5856d6']].forEach(([name, color], i) => {
    box(ctx, x + 20, 306 + i * 27, 15, 15, 4, color)
    label(ctx, name, x + 42, 317 + i * 27, { size: 8.5, color: '#000' })
  })
}

/** A page pushed over the list: a back link, a title and one group of rows. */
function settingsPage(ctx: CanvasRenderingContext2D, x: number, { back, title, rows, pressed }: { back: string; title: string; rows: [name: string, value: string][]; pressed: boolean }) {
  ctx.fillStyle = '#f2f2f7'
  ctx.fillRect(x, 0, 180, 390)
  label(ctx, '‹ ' + back, x + 10, 44, { size: 8.5, color: '#007aff' })
  label(ctx, title, x + 90, 44, { size: 9, weight: 600, color: '#000', align: 'center' })
  box(ctx, x + 12, 58, 156, rows.length * 27, 9, '#fff')
  rows.forEach(([name, value], i) => {
    const y = 58 + i * 27
    if (pressed && i === 0) {
      ctx.fillStyle = '#d6d6db'
      ctx.fillRect(x + 12, y, 156, 27)
    }
    label(ctx, name, x + 22, y + 17, { size: 8.5, color: '#000' })
    label(ctx, value || '›', x + 161, y + 17, { size: 8.5, color: '#8a8a8e', align: 'right' })
    if (i) {
      ctx.fillStyle = '#e3e3e8'
      ctx.fillRect(x + 22, y, 146, 0.6)
    }
  })
}

const settings: Painter = (ctx, t) => {
  // Two pushes: General at 1 s, About at 2.2 s. Both go back before the loop ends.
  const general = ramp(t, 1.25, 1.6) - ramp(t, 9.35, 9.7)
  const about = ramp(t, 2.45, 2.8) - ramp(t, 9, 9.35)
  ctx.fillStyle = '#f2f2f7'
  ctx.fillRect(0, 0, 180, 390)
  settingsList(ctx, -54 * general, t > 1 && t < 1.45)
  if (general > 0) settingsPage(ctx, 180 * (1 - general) - 54 * about, { back: 'Settings', title: 'General', rows: GENERAL_ROWS, pressed: t > 2.2 && t < 2.65 })
  if (about > 0) settingsPage(ctx, 180 * (1 - about), { back: 'General', title: 'About', rows: ABOUT_ROWS, pressed: false })
  chrome(ctx, '#000')
  tap(ctx, t, 1, 90, 246.5)
  tap(ctx, t, 2.2, 90, 71.5)
}
// ---------------------------------------------------------------- Photo feed

const POSTS = [
  { by: 'ines.draws', from: '#f6d365', to: '#fd6f8a' },
  { by: 'north.trail', from: '#5ee7df', to: '#4a6bd6' },
  { by: 'studio.kiln', from: '#c79081', to: '#5b3a6b' },
  { by: 'leo.cooks', from: '#f9d423', to: '#e2543e' },
]
const POST_HEIGHT = 262

function post(ctx: CanvasRenderingContext2D, i: number, y: number, liked: boolean) {
  const p = pick(POSTS, i)
  dot(ctx, 18, y + 12, 8, p.to)
  label(ctx, p.by, 31, y + 15, { size: 8, weight: 600 })
  ctx.fillStyle = gradient(ctx, y + 26, y + 206, p.from, p.to)
  ctx.fillRect(0, y + 26, 180, 180)
  dot(ctx, 60 + (i % 3) * 30, y + 96, 34, 'rgb(255 255 255 / 0.22)')
  box(ctx, 96 - (i % 2) * 60, y + 126, 70, 80, 0, 'rgb(0 0 0 / 0.16)')
  heart(ctx, 18, y + 222, 15, liked ? RED : '#fff')
  box(ctx, 34, y + 215, 13, 12, 4.5, '#fff')
  ctx.beginPath()
  ctx.moveTo(56, y + 221)
  ctx.lineTo(70, y + 215)
  ctx.lineTo(65, y + 228)
  ctx.closePath()
  ctx.fillStyle = '#fff'
  ctx.fill()
  label(ctx, liked ? '1,205 likes' : '1,204 likes', 10, y + 243, { size: 7.5, weight: 600 })
  label(ctx, p.by + '  a good day', 10, y + 254, { size: 7.5, color: 'rgb(255 255 255 / 0.8)' })
}

const feed: Painter = (ctx, t, n) => {
  ctx.fillStyle = '#000'
  ctx.fillRect(0, 0, 180, 390)
  const scroll = ramp(t, 0.5, 1) + ramp(t, 6.4, 6.9)
  const liked = t > 1.9 && t < 11.6
  for (let i = 0; i < 4; i++) post(ctx, n * 2 + i, 92 + (i - scroll) * POST_HEIGHT, liked && i === 1)
  ctx.fillStyle = '#000'
  ctx.fillRect(0, 0, 180, 90)
  label(ctx, 'Moments', 10, 44, { size: 13, weight: 700 })
  for (let i = 0; i < 5; i++) {
    dot(ctx, 22 + i * 36, 68, 14, gradient(ctx, 54, 82, '#f9ce34', '#ee2a7b'))
    dot(ctx, 22 + i * 36, 68, 12.4, '#000')
    dot(ctx, 22 + i * 36, 68, 11, pick(POSTS, n + i).from)
  }
  ctx.fillStyle = '#000'
  ctx.fillRect(0, 352, 180, 38)
  for (let i = 0; i < 5; i++) dot(ctx, 20 + i * 35, 366, i === 0 ? 4.2 : 3.4, i === 0 ? '#fff' : 'rgb(255 255 255 / 0.45)')
  const pop = (t - 1.9) / 0.8
  if (pop > 0 && pop < 1) heart(ctx, 90, 200, 40 + 30 * (1 - (1 - pop) ** 3), `rgb(255 255 255 / ${1 - pop * pop})`)
  chrome(ctx)
  swipe(ctx, t, 0.5, 290, 140)
  tap(ctx, t, 1.9, 90, 200)
  swipe(ctx, t, 6.4, 290, 140)
}

// ---------------------------------------------------------------- Home Screen and Lock Screen

const WALLPAPERS = [['#1b2a4a', '#6d3f7d', '#e88b6a'], ['#0e2f2c', '#2a6f6a', '#c9d7a3'], ['#23173f', '#5a3fa8', '#9fb6f5']]
const ICON_COLORS = ['#34c759', '#ff9f0a', '#5e5ce6', '#0a84ff', '#ff375f', '#64d2ff', '#ffd60a', '#8e8e93', '#30b0c7', '#ff6482', '#32ade6', '#a2845e', '#bf5af2', '#ff453a', '#66d4cf', '#636366', '#ac8e68', '#40c8e0', '#ff9500', '#5ac8fa']

function wallpaper(ctx: CanvasRenderingContext2D, n: number) {
  const [a, b, c] = pick(WALLPAPERS, n)
  const g = ctx.createLinearGradient(0, 0, 60, 390)
  g.addColorStop(0, a)
  g.addColorStop(0.55, b)
  g.addColorStop(1, c)
  ctx.fillStyle = g
  ctx.fillRect(0, 0, 180, 390)
}

const iconAt = (i: number) => ({ x: 16 + (i % 4) * 40.5, y: 52 + Math.floor(i / 4) * 50 })

function homeGrid(ctx: CanvasRenderingContext2D, n: number) {
  wallpaper(ctx, n)
  for (let i = 0; i < 20; i++) {
    const { x, y } = iconAt(i)
    box(ctx, x, y, 27, 27, 6.5, pick(ICON_COLORS, i + n * 3))
    box(ctx, x, y, 27, 13, 6.5, 'rgb(255 255 255 / 0.12)')
    box(ctx, x + 4, y + 33, 19, 3, 1.5, 'rgb(255 255 255 / 0.75)')
  }
  box(ctx, 9, 322, 162, 47, 18, 'rgb(255 255 255 / 0.22)')
  for (let i = 0; i < 4; i++) box(ctx, 16 + i * 40.5, 332, 27, 27, 6.5, pick(ICON_COLORS, i * 5 + n))
}

const home: Painter = (ctx, t, n) => {
  homeGrid(ctx, n)
  // An app opens from its icon, a note is written, then the app closes again.
  const open = ramp(t, 1.05, 1.45) - ramp(t, 9, 9.4)
  if (open > 0) {
    const from = iconAt(5)
    const x = from.x * (1 - open)
    const y = from.y * (1 - open)
    const w = 27 + (180 - 27) * open
    const h = 27 + (390 - 27) * open
    box(ctx, x, y, w, h, 6.5 + 12 * (1 - open), '#fff')
    ctx.save()
    ctx.globalAlpha = ramp(open, 0.6, 1)
    label(ctx, 'Notes', 12, 62, { size: 17, weight: 700, color: '#000' })
    for (let i = 0; i < 7; i++) {
      const written = clamp01((t - 1.7 - i * 0.28) / 0.28)
      box(ctx, 12, 78 + i * 13, (150 - ((i * 37) % 70)) * written, 4.5, 2.25, i ? '#c7c7cc' : '#3a3a3c')
    }
    ctx.restore()
  }
  chrome(ctx, open > 0.6 ? '#000' : '#fff')
  tap(ctx, t, 1, iconAt(5).x + 13.5, iconAt(5).y + 13.5)
}

const lock: Painter = (ctx, t, n) => {
  const unlocked = ramp(t, 2.3, 2.75) - ramp(t, 10.6, 11)
  homeGrid(ctx, n)
  if (unlocked < 1) {
    ctx.save()
    ctx.translate(0, -390 * unlocked)
    wallpaper(ctx, n)
    ctx.fillStyle = 'rgb(0 0 0 / 0.25)'
    ctx.fillRect(0, 0, 180, 390)
    label(ctx, 'Wednesday, December 9', 90, 62, { size: 8.5, weight: 500, align: 'center', color: 'rgb(255 255 255 / 0.85)' })
    label(ctx, '9:41', 90, 108, { size: 46, weight: 600, align: 'center' })
    ;[0.9, 1.4].forEach((at, i) => {
      const show = ramp(t, at, at + 0.3)
      if (!show) return
      const y = 268 + i * 38 + 14 * (1 - show)
      box(ctx, 10, y, 160, 32, 10, `rgb(255 255 255 / ${0.2 * show})`)
      box(ctx, 17, y + 7, 18, 18, 4.5, pick(ICON_COLORS, i * 3 + n))
      box(ctx, 42, y + 9, 60, 4.5, 2.25, `rgb(255 255 255 / ${0.9 * show})`)
      box(ctx, 42, y + 18, 104, 4, 2, `rgb(255 255 255 / ${0.5 * show})`)
    })
    ctx.restore()
  }
  chrome(ctx)
  swipe(ctx, t, 2.2, 370, 200)
}

// ---------------------------------------------------------------- Browser (light)

const browser: Painter = (ctx, t, n) => {
  const scroll = 170 * ramp(t, 0.6, 2.4) + 150 * ramp(t, 6, 7.6) - 320 * ramp(t, 11, 11.8)
  ctx.fillStyle = '#fff'
  ctx.fillRect(0, 0, 180, 390)
  const article = pick(POSTS, n)
  let y = 34 - scroll
  for (let part = 0; part < 4; part++) {
    ctx.fillStyle = gradient(ctx, y, y + 110, pick(POSTS, n + part).from, pick(POSTS, n + part).to)
    ctx.fillRect(0, y, 180, 110)
    box(ctx, 12, y + 122, 140, 8, 4, '#1c1c1e')
    box(ctx, 12, y + 135, 96, 8, 4, '#1c1c1e')
    for (let i = 0; i < 5; i++) box(ctx, 12, y + 154 + i * 10, 156 - ((i * 53 + part * 17) % 60), 4, 2, '#c7c7cc')
    y += 216
  }
  ctx.fillStyle = 'rgb(250 250 250 / 0.96)'
  ctx.fillRect(0, 0, 180, 28)
  ctx.fillRect(0, 338, 180, 52)
  box(ctx, 12, 345, 156, 24, 9, '#e9e9eb')
  label(ctx, article.by.replace('.', '-') + '.com', 90, 360.5, { size: 8.5, color: '#000', align: 'center' })
  chrome(ctx, '#000')
  swipe(ctx, t, 0.6, 290, 150)
  swipe(ctx, t, 6, 290, 150)
}

const PAINTERS: Record<AppName, Painter> = { tiktok, notes, store, settings, feed, home, browser, lock }

/** Paints one frame of an app on a canvas of SCREEN.w x SCREEN.h times SCREEN.scale pixels. */
export function paintScreen({ ctx, app, t, n }: { ctx: CanvasRenderingContext2D; app: AppName; t: number; n: number }) {
  ctx.save()
  ctx.scale(SCREEN.scale, SCREEN.scale)
  ctx.textBaseline = 'alphabetic'
  PAINTERS[app](ctx, t, n)
  ctx.restore()
}