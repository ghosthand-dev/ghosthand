import { expect, test } from 'vitest'
import parity from '../fixtures/daemon-parity.json'
import {
  CALM_MS, MAX_WIDTH, REMOTE_MAX_FPS, TIERS, decodeFrameHeader, encodeFrame, needsUpstreamCredit, nextTier, parseControl, receivers, upstreamHello, type Viewer,
} from './preview-protocol.ts'

const hex = (bytes: Uint8Array) => Buffer.from(bytes).toString('hex')
const unhex = (text: string) => new Uint8Array(Buffer.from(text, 'hex'))

test('frames and control messages match the daemon (daemon-parity.json preview)', () => {
  for (const frame of parity.preview.frames) {
    expect(hex(encodeFrame({ header: frame.header, image: unhex(frame.image) }))).toBe(frame.hex)
    expect(decodeFrameHeader(unhex(frame.hex))).toEqual(frame.header)
  }
  for (const bad of parity.preview.badFrames) expect(decodeFrameHeader(unhex(bad.hex))).toBeInstanceOf(Error)
  for (const control of parity.preview.controls) {
    const parsed = parseControl(control.text)
    if ('error' in control) expect(parsed).toBeInstanceOf(Error)
    else expect(parsed).toEqual(control.expect)
  }
})

const viewer = (id: string, over: Partial<Viewer> = {}): Viewer => ({ id, width: 390, fps: 10, credits: 0, seen: 0, ...over })

test('relay policy: who gets a frame, when to ask upstream, what to ask for', () => {
  const fast = viewer('fast', { credits: 2, seen: 4, width: 780 })
  const slow = viewer('slow', { credits: 0, seen: 3 })
  const joined = viewer('joined', { credits: 1, seen: 0, fps: 30 })
  expect({
    receivers: receivers({ viewers: [fast, slow, joined], seq: 5 }),
    alreadyHas: receivers({ viewers: [viewer('a', { credits: 1, seen: 5 })], seq: 5 }),
    askWhenFastHasCredit: needsUpstreamCredit({ viewers: [fast, slow], outstanding: 0 }),
    secondInFlight: needsUpstreamCredit({ viewers: [fast], outstanding: 1 }),
    twoAtMost: needsUpstreamCredit({ viewers: [fast], outstanding: 2 }),
    nobodyReady: needsUpstreamCredit({ viewers: [slow], outstanding: 0 }),
    allGone: upstreamHello({ viewers: [], tier: 0 }),
    largestViewerCappedFps: upstreamHello({ viewers: [fast, slow, joined], tier: 0 }),
    hugeViewer: upstreamHello({ viewers: [viewer('big', { width: 4000 })], tier: 0 })?.width === MAX_WIDTH,
    lowestTier: upstreamHello({ viewers: [fast], tier: 99 }),
  }).toMatchInlineSnapshot(`
    {
      "allGone": null,
      "alreadyHas": [],
      "askWhenFastHasCredit": true,
      "hugeViewer": true,
      "largestViewerCappedFps": {
        "fps": 24,
        "quality": 0.7,
        "t": "hello",
        "width": 780,
      },
      "lowestTier": {
        "fps": 10,
        "quality": 0.45,
        "t": "hello",
        "width": 390,
      },
      "nobodyReady": false,
      "receivers": [
        "fast",
        "joined",
      ],
      "secondInFlight": true,
      "twoAtMost": false,
    }
  `)
  expect(REMOTE_MAX_FPS).toBe(24)
})

test('quality steps down on slow credits and back up after a calm period', () => {
  const fps = 24
  const slow = nextTier({ tier: 0, ackMs: 250, fps, calmSince: 0, now: 1_000 })
  const bottom = nextTier({ tier: TIERS.length - 1, ackMs: 900, fps, calmSince: 0, now: 1_000 })
  const borderline = nextTier({ tier: 2, ackMs: 150, fps, calmSince: 0, now: 50_000 })
  const notCalmYet = nextTier({ tier: 2, ackMs: 40, fps, calmSince: 1_000, now: 1_000 + CALM_MS - 1 })
  const calm = nextTier({ tier: 2, ackMs: 40, fps, calmSince: 1_000, now: 1_000 + CALM_MS })
  const best = nextTier({ tier: 0, ackMs: 40, fps, calmSince: 0, now: 99_000 })
  expect({ slow, bottom, borderline, notCalmYet, calm, best }).toEqual({
    slow: { tier: 1, calmSince: 1_000 },
    bottom: { tier: TIERS.length - 1, calmSince: 1_000 },
    borderline: { tier: 2, calmSince: 50_000 },
    notCalmYet: { tier: 2, calmSince: 1_000 },
    calm: { tier: 1, calmSince: 1_000 + CALM_MS },
    best: { tier: 0, calmSince: 0 },
  })
})
