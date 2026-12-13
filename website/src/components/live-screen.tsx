// Live screen of one iPhone in an HTML phone frame, for the Devices tab, with Take Control.
//
//   WSS /api/devices/stream?source=<mac|cloud>&phone=<id> (preview.ts relay, lib/preview-protocol.ts)
//     ──> hello {width, quality, fps}, credit 2
//     <── state {...}          overlays: connecting, locked, screen off, stopped, mac offline, ...
//     <── frame (binary)       newest frame only: decode with createImageBitmap, draw, credit 1
//
// One socket only while the tab is visible and the screen is on screen; closed on hide, unmount
// and selection change. Reconnects with jittered backoff, at once for a `renew`, never after
// `not-allowed` or an `ended` the person must act on.
//
// Take Control, like the Mac app: a click is a tap, a drag a swipe, keys type; Esc releases.
//     ──> input {id, input}    one at a time; typing joins into one `type`
//     <── done {id, error?}, note {detail} (a tap that changed nothing, sent after its done)
// A person's input needs no lease and goes between an agent's commands (relay -> Mac or host).
'use client'

import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { CODEC_JPEG, HEADER_BYTES, decodeFrameHeader, parseControl, type PreviewState, type ViewerInput } from '../lib/preview-protocol.ts'
import type { Blocked } from '../lib/devices-view.ts'
import { cn } from '../lib/utils.ts'

const STREAM_PATH = '/api/devices/stream'
const HELLO_QUALITY = 0.7
const HELLO_FPS = 10
/** While in control the screen must follow the hand. */
const CONTROL_FPS = 24
const INITIAL_CREDITS = 3
const INPUT_TIMEOUT_MS = 20_000
/** A press that moves less than this (CSS px) is a tap, more is a swipe. */
const TAP_SLOP_PX = 8
const MIN_SWIPE_MS = 50
const MAX_SWIPE_MS = 5_000
const MAX_TYPE_CHARS = 500
/** Browser `key` names to ghosthand key names. Enter and Tab as keys: typed text is printable only. */
const NAMED_KEYS: Record<string, string> = {
  Enter: 'enter', Tab: 'tab', Backspace: 'backspace', Delete: 'forwarddelete', End: 'end', PageUp: 'pageup', PageDown: 'pagedown',
  ArrowLeft: 'left', ArrowRight: 'right', ArrowUp: 'up', ArrowDown: 'down',
}
const MIN_WIDTH_PX = 60
const MAX_WIDTH_PX = 2000
const BACKOFF_START_MS = 500
const BACKOFF_MAX_MS = 15_000
const SECOND_MS = 1_000
const FPS_WINDOW_MS = 2_000
const RENEW = 'renew'
/** Screen height / width until the first frame: Face ID about 19.5:9, Home button 16:9. */
const FACE_ID_ASPECT = 2.165
const HOME_BUTTON_ASPECT = 16 / 9
const ASPECT_EPSILON = 0.01

type Overlay = Exclude<PreviewState, 'live'> | 'reconnecting'

const OVERLAY: Record<Overlay, { title: string; detail: string }> = {
  connecting: { title: 'Connecting', detail: '' },
  reconnecting: { title: 'Reconnecting', detail: '' },
  locked: { title: 'Locked', detail: 'Unlock the iPhone to see its screen.' },
  'screen-off': { title: 'Screen off', detail: 'The screen shows again when the iPhone wakes.' },
  stopped: { title: 'Stopped', detail: 'Starts when an agent acquires it.' },
  'mac-offline': { title: 'Mac offline', detail: 'The Mac with this iPhone is offline.' },
  'needs-setup': { title: 'Needs setup', detail: 'Finish setup in Ghosthand on the Mac.' },
  'needs-update': { title: 'Needs update', detail: 'Update ghosthand on the Mac with this iPhone.' },
  'not-allowed': { title: 'Not allowed', detail: 'This account cannot watch this iPhone.' },
  unavailable: { title: 'Unavailable', detail: 'The screen is not available now. It retries by itself.' },
  ended: { title: 'Stream ended', detail: '' },
}

function subscribeVisibility(onChange: () => void) {
  document.addEventListener('visibilitychange', onChange)
  return () => document.removeEventListener('visibilitychange', onChange)
}
const isVisible = () => document.visibilityState === 'visible'
const isVisibleOnServer = () => false

/** Ticks every second while `enabled`, for ages and the fps readout. */
function useNow(enabled: boolean): number {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (!enabled) return
    setNow(Date.now())
    const timer = setInterval(() => setNow(Date.now()), SECOND_MS)
    return () => clearInterval(timer)
  }, [enabled])
  return now
}

function backoff(attempt: number): number {
  const ms = Math.min(BACKOFF_MAX_MS, BACKOFF_START_MS * 2 ** attempt)
  return ms / 2 + Math.random() * (ms / 2)
}

/** A key press as iPhone input; null for keys the iPhone cannot get. Esc is handled before. */
function keyInput(event: KeyboardEvent): ViewerInput | null {
  const mods = [event.ctrlKey && 'ctrl', event.altKey && 'alt', event.shiftKey && 'shift', event.metaKey && 'cmd'].filter(Boolean) as string[]
  const named = NAMED_KEYS[event.key]
  if (named) return { kind: 'key', key: [...mods, named].join('+') }
  if (event.key === ' ' && mods.length) return { kind: 'key', key: [...mods, 'space'].join('+') }
  if (event.key.length !== 1) return null
  if (!event.ctrlKey && !event.altKey && !event.metaKey) return { kind: 'type', text: event.key }
  // A `+` key would read as the separator of the combination.
  const base = event.key.toLowerCase()
  return base === '+' || base === ' ' ? null : { kind: 'key', key: [...mods, base].join('+') }
}

/** The next input to send: consecutive typing joins into one `type`, so fast typing is one request. */
function takeInput(queue: ViewerInput[]): ViewerInput | undefined {
  const first = queue.shift()
  if (first?.kind !== 'type') return first
  let text = first.text
  while (queue[0]?.kind === 'type' && text.length + queue[0].text.length <= MAX_TYPE_CHARS) text += (queue.shift() as { text: string }).text
  return { kind: 'type', text }
}

function age(ms: number): string {
  const s = Math.max(0, Math.round(ms / SECOND_MS))
  if (s < 60) return `${s}s`
  return `${Math.round(s / 60)} min`
}

export function LiveScreen({ source, phone, name, homeButton, blocked }: {
  source: string
  phone: string
  name: string
  homeButton: boolean
  /** Known from the device list: no stream opens, this overlay shows instead. */
  blocked?: Blocked
}) {
  const screenRef = useRef<HTMLDivElement>(null)
  const canvasRef = useRef<HTMLCanvasElement>(null)
  // Per frame values live in a ref: no render per frame.
  const stats = useRef<{ shownAt: number; lagMs: number; times: number[] }>({ shownAt: 0, lagMs: 0, times: [] })
  const [status, setStatus] = useState<{ state: PreviewState; detail?: string }>({ state: 'connecting' })
  const [hasFrame, setHasFrame] = useState(false)
  const [aspect, setAspect] = useState<number | null>(null)
  const [onScreen, setOnScreen] = useState(false)
  const [hovered, setHovered] = useState(false)
  const [retry, setRetry] = useState(0)
  const [controlling, setControlling] = useState(false)
  const [inputNote, setInputNote] = useState<string | null>(null)
  // Take Control, read by the socket handlers and the input queue without renders.
  const socketRef = useRef<WebSocket | null>(null)
  const controlRef = useRef({ controlling: false, queue: [] as ViewerInput[], sending: false, nextId: 1, pending: new Map<number, (error?: string) => void>() })
  const pressRef = useRef<{ x: number; y: number; at: number } | null>(null)
  const visible = useSyncExternalStore(subscribeVisibility, isVisible, isVisibleOnServer)
  const active = visible && onScreen && !blocked

  const hello = () => {
    const width = Math.round((screenRef.current?.clientWidth ?? 0) * devicePixelRatio)
    return { t: 'hello', width: Math.min(MAX_WIDTH_PX, Math.max(MIN_WIDTH_PX, width)), quality: HELLO_QUALITY, fps: controlRef.current.controlling ? CONTROL_FPS : HELLO_FPS }
  }

  const sendControl = (message: object) => {
    const socket = socketRef.current
    if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify(message))
  }

  /** One input at a time, each answered with `done`, so they reach the iPhone in order. */
  const drain = async () => {
    const control = controlRef.current
    if (control.sending) return
    control.sending = true
    try {
      for (let input = takeInput(control.queue); input; input = takeInput(control.queue)) {
        const socket = socketRef.current
        if (!control.controlling || socket?.readyState !== WebSocket.OPEN) {
          control.queue = []
          if (control.controlling) setInputNote('Not connected: the input was not sent.')
          break
        }
        const id = control.nextId++
        const error = await new Promise<string | undefined>((resolve) => {
          const timer = setTimeout(() => {
            control.pending.delete(id)
            resolve('The iPhone did not answer in time.')
          }, INPUT_TIMEOUT_MS)
          control.pending.set(id, (e) => {
            clearTimeout(timer)
            resolve(e)
          })
          socket.send(JSON.stringify({ t: 'input', id, input }))
        })
        setInputNote(error ?? null)
      }
    } finally {
      control.sending = false
    }
  }

  const send = (input: ViewerInput) => {
    if (!controlRef.current.controlling) return
    controlRef.current.queue.push(input)
    void drain()
  }

  const startControl = () => {
    controlRef.current.controlling = true
    setControlling(true)
    setInputNote(null)
    sendControl(hello())
  }

  const stopControl = () => {
    const control = controlRef.current
    if (!control.controlling) return
    control.controlling = false
    control.queue = []
    setControlling(false)
    sendControl({ t: 'release' })
    sendControl(hello())
  }

  // Keys and paste go to the iPhone only while in control; Esc releases.
  useEffect(() => {
    if (!controlling) return
    const onKey = (event: KeyboardEvent) => {
      if (event.isComposing) return
      if (event.key === 'Escape') {
        event.preventDefault()
        return stopControl()
      }
      // ⌘V and Ctrl+V type this computer's clipboard (the paste event), not the iPhone's.
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'v') return
      const input = keyInput(event)
      if (!input) return
      event.preventDefault()
      send(input)
    }
    const onPaste = (event: ClipboardEvent) => {
      const text = event.clipboardData?.getData('text/plain')
      if (!text) return
      event.preventDefault()
      for (let i = 0; i < text.length; i += MAX_TYPE_CHARS) send({ kind: 'type', text: text.slice(i, i + MAX_TYPE_CHARS) })
    }
    window.addEventListener('keydown', onKey)
    window.addEventListener('paste', onPaste)
    return () => {
      window.removeEventListener('keydown', onKey)
      window.removeEventListener('paste', onPaste)
    }
  }, [controlling])

  // Another phone, a hidden tab or a blocked screen ends control.
  useEffect(() => {
    if (!active) stopControl()
    return () => stopControl()
  }, [active])

  const fractionAt = (clientX: number, clientY: number) => {
    const rect = screenRef.current!.getBoundingClientRect()
    return { x: Math.min(1, Math.max(0, (clientX - rect.left) / rect.width)), y: Math.min(1, Math.max(0, (clientY - rect.top) / rect.height)) }
  }

  const onPointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    if (!controlling || event.button !== 0) return
    event.currentTarget.setPointerCapture(event.pointerId)
    pressRef.current = { x: event.clientX, y: event.clientY, at: performance.now() }
  }

  const onPointerUp = (event: React.PointerEvent<HTMLDivElement>) => {
    const press = pressRef.current
    pressRef.current = null
    if (!controlling || !press) return
    const moved = Math.hypot(event.clientX - press.x, event.clientY - press.y)
    if (moved < TAP_SLOP_PX) return send({ kind: 'tap', ...fractionAt(press.x, press.y) })
    const ms = Math.round(Math.min(MAX_SWIPE_MS, Math.max(MIN_SWIPE_MS, performance.now() - press.at)))
    send({ kind: 'swipe', from: fractionAt(press.x, press.y), to: fractionAt(event.clientX, event.clientY), ms })
  }

  useEffect(() => {
    const element = screenRef.current
    if (!element) return
    const observer = new IntersectionObserver(([entry]) => setOnScreen(entry?.isIntersecting ?? false))
    observer.observe(element)
    return () => observer.disconnect()
  }, [])

  useEffect(() => {
    if (!active) return
    const canvas = canvasRef.current
    const screen = screenRef.current
    const context = canvas?.getContext('2d')
    if (!canvas || !screen || !context) return
    let socket: WebSocket | null = null
    let timer: ReturnType<typeof setTimeout> | undefined
    let attempt = 0
    let disposed = false
    let last: { state: PreviewState; detail?: string } = { state: 'connecting' }
    let decoding = false
    let pending: Uint8Array<ArrayBuffer> | null = null

    const send = (message: object) => {
      if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify(message))
    }
    const failPending = (error: string) => {
      for (const resolve of controlRef.current.pending.values()) resolve(error)
      controlRef.current.pending.clear()
    }

    // Every received frame gives its credit back: after drawing it, or when a newer one replaces it.
    const draw = async (bytes: Uint8Array<ArrayBuffer>, capturedAt: number) => {
      decoding = true
      const bitmap = await createImageBitmap(new Blob([bytes.subarray(HEADER_BYTES)], { type: 'image/jpeg' })).catch(() => null)
      decoding = false
      if (disposed) return bitmap?.close()
      if (bitmap) {
        if (canvas.width !== bitmap.width || canvas.height !== bitmap.height) {
          canvas.width = bitmap.width
          canvas.height = bitmap.height
        }
        context.drawImage(bitmap, 0, 0)
        const ratio = bitmap.height / bitmap.width
        bitmap.close()
        const now = Date.now()
        // Producer clock vs this one: an estimate, clamped at 0.
        stats.current = { shownAt: now, lagMs: Math.max(0, Math.round(now - capturedAt)), times: [...stats.current.times.filter((t) => now - t < FPS_WINDOW_MS), now] }
        setHasFrame(true)
        // A frame means live, also before the producer's own `state: live` arrives.
        if (last.state === 'connecting') setState({ state: 'live' })
        setAspect((old) => (old !== null && Math.abs(old - ratio) < ASPECT_EPSILON ? old : ratio))
      }
      send({ t: 'credit', n: 1 })
      if (!pending) return
      const next = pending
      pending = null
      const header = decodeFrameHeader(next)
      void draw(next, header instanceof Error ? 0 : header.capturedAt)
    }

    const receive = (bytes: Uint8Array<ArrayBuffer>) => {
      const header = decodeFrameHeader(bytes)
      if (header instanceof Error || header.codec !== CODEC_JPEG) return send({ t: 'credit', n: 1 })
      if (decoding) {
        if (pending) send({ t: 'credit', n: 1 })
        pending = bytes
        return
      }
      void draw(bytes, header.capturedAt)
    }

    const setState = (next: { state: PreviewState; detail?: string }) => {
      last = next
      setStatus(next)
    }

    const open = () => {
      const url = new URL(STREAM_PATH, location.href)
      url.protocol = location.protocol === 'https:' ? 'wss:' : 'ws:'
      url.searchParams.set('source', source)
      url.searchParams.set('phone', phone)
      const ws = new WebSocket(url)
      ws.binaryType = 'arraybuffer'
      socket = ws
      socketRef.current = ws
      let renew = false
      ws.onopen = () => {
        send(hello())
        send({ t: 'credit', n: INITIAL_CREDITS })
      }
      ws.onmessage = (event: MessageEvent<string | ArrayBuffer>) => {
        if (typeof event.data !== 'string') {
          attempt = 0
          return receive(new Uint8Array(event.data))
        }
        const control = parseControl(event.data)
        if (control instanceof Error) return
        if (control.t === 'state') {
          if (control.state === 'ended' && control.detail === RENEW) renew = true
          else setState({ state: control.state, detail: control.detail })
        }
        if (control.t === 'bye') {
          if (control.reason === RENEW) renew = true
          ws.close(1000)
        }
        if (control.t === 'note' && controlRef.current.controlling) setInputNote(control.detail)
        if (control.t === 'done') {
          controlRef.current.pending.get(control.id)?.(control.error)
          controlRef.current.pending.delete(control.id)
        }
      }
      ws.onclose = () => {
        if (disposed || socket !== ws) return
        socket = null
        socketRef.current = null
        failPending('The connection dropped: the input may or may not have run.')
        pending = null
        if (last.state === 'not-allowed' || last.state === 'ended') return
        if (renew) return open()
        if (last.state === 'live') setState({ state: 'connecting' })
        timer = setTimeout(open, backoff(attempt))
        attempt += 1
      }
    }

    setState({ state: 'connecting' })
    open()
    return () => {
      disposed = true
      clearTimeout(timer)
      failPending('The live screen closed.')
      socket?.close(1000)
      socket = null
      socketRef.current = null
    }
  }, [active, source, phone, retry])

  const overlay: Overlay | null = blocked
    ? (blocked.state === 'live' ? null : blocked.state)
    : status.state === 'live'
      ? (hasFrame ? null : 'connecting')
      : status.state === 'connecting' && hasFrame ? 'reconnecting' : status.state
  const text = overlay && OVERLAY[overlay]
  const detail = blocked?.detail || status.detail || text?.detail
  const now = useNow(hovered || overlay === 'reconnecting')
  const { shownAt, lagMs, times } = stats.current
  const fps = times.filter((t) => now - t < FPS_WINDOW_MS).length / (FPS_WINDOW_MS / SECOND_MS)
  const ratio = aspect ?? (homeButton ? HOME_BUTTON_ASPECT : FACE_ID_ASPECT)
  const live = hasFrame && !overlay

  return (
    <div className='flex w-full flex-col items-center gap-3'>
      <div className='@container w-full'>
        <div
          className={cn(
            'relative bg-neutral-900 ring-1 ring-white/10 transition-shadow duration-200',
            controlling && 'ring-2 ring-primary/70',
            homeButton ? 'rounded-[14.5cqw] px-[5.5cqw] py-[25.5cqw]' : 'rounded-[13.6cqw] p-[3.2cqw]',
          )}
        >
          {homeButton ? <span className='absolute top-[11.6cqw] left-1/2 h-[2.3cqw] w-[17cqw] -translate-x-1/2 rounded-full bg-white/10' aria-hidden /> : null}
          <div
            ref={screenRef}
            className={cn('group relative overflow-hidden bg-black', homeButton ? 'rounded-[1cqw]' : 'rounded-[11.2cqw]')}
            style={{ aspectRatio: `1 / ${ratio}` }}
            onPointerEnter={() => setHovered(true)}
            onPointerLeave={() => setHovered(false)}
            onPointerDown={onPointerDown}
            onPointerUp={onPointerUp}
            onPointerCancel={() => { pressRef.current = null }}
          >
            <canvas
              ref={canvasRef}
              role='img'
              aria-label={controlling ? `${name} screen: click to tap, drag to swipe, type to type, Esc to release` : `${name} screen`}
              className={cn(
                'absolute inset-0 size-full transition-opacity duration-200',
                (!hasFrame || overlay) && 'opacity-25',
                !hasFrame && 'opacity-0',
                controlling && 'cursor-pointer touch-none select-none',
              )}
            />
            {text ? (
              <div className='absolute inset-0 flex flex-col items-center justify-center gap-2 px-[10cqw] text-center'>
                {overlay === 'connecting' || overlay === 'reconnecting' ? <Spinner /> : null}
                <span className='text-sm font-medium text-white'>{text.title}</span>
                {detail ? <span className='text-xs leading-relaxed text-balance text-white/65'>{detail}</span> : null}
                {overlay === 'reconnecting' && shownAt ? <span className='text-xs tabular-nums text-white/50'>Last frame {age(now - shownAt)} ago</span> : null}
                {!blocked && (overlay === 'ended' || overlay === 'not-allowed') ? (
                  <button
                    type='button'
                    onClick={() => setRetry((n) => n + 1)}
                    className='mt-1 h-7 cursor-pointer rounded-md border border-white/20 px-2.5 text-xs font-medium text-white/80 transition-colors outline-none hover:bg-white/10 focus-visible:ring-2 focus-visible:ring-ring'
                  >
                    Try again
                  </button>
                ) : null}
              </div>
            ) : null}
            {hasFrame && !overlay ? (
              <span className='pointer-events-none absolute top-2 right-2 rounded bg-black/60 px-1.5 py-0.5 font-mono text-[10px] tabular-nums text-white/80 opacity-0 transition-opacity duration-150 group-hover:opacity-100'>
                {fps.toFixed(1)} fps · {lagMs} ms
              </span>
            ) : null}
          </div>
          {homeButton ? (
            <button
              type='button'
              aria-label='Home'
              disabled={!controlling}
              onClick={() => send({ kind: 'key', key: 'home' })}
              className='absolute bottom-[4.75cqw] left-1/2 size-[16cqw] -translate-x-1/2 rounded-full ring-1 ring-white/15 transition-colors outline-none enabled:cursor-pointer enabled:hover:bg-white/[0.06] focus-visible:ring-2 focus-visible:ring-ring'
            />
          ) : null}
        </div>
      </div>
      <div className='flex min-h-7 items-center gap-2 text-xs text-muted-foreground'>
        {controlling ? (
          <>
            {!homeButton ? <ControlButton onClick={() => send({ kind: 'key', key: 'home' })}>Home</ControlButton> : null}
            <ControlButton onClick={stopControl}>Release <kbd className='font-sans text-muted-foreground'>Esc</kbd></ControlButton>
          </>
        ) : live ? (
          <ControlButton onClick={startControl}>Take control</ControlButton>
        ) : null}
      </div>
      {controlling && inputNote ? <p className='max-w-full text-center text-xs text-pretty text-amber-500'>{inputNote}</p> : null}
    </div>
  )
}

function ControlButton({ onClick, children }: { onClick: () => void; children: React.ReactNode }) {
  return (
    <button
      type='button'
      onClick={onClick}
      className='inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-md border border-border px-2.5 text-xs font-medium text-foreground transition-colors outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring'
    >
      {children}
    </button>
  )
}

function Spinner() {
  return (
    <svg viewBox='0 0 16 16' fill='none' className='size-4 animate-spin text-white/70' aria-hidden>
      <circle cx='8' cy='8' r='6' stroke='currentColor' strokeOpacity={0.25} strokeWidth={2} />
      <path d='M14 8a6 6 0 0 0-6-6' stroke='currentColor' strokeWidth={2} strokeLinecap='round' />
    </svg>
  )
}
