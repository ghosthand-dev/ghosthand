// The cloud side of the daemon's parity cases (daemon/Tests/ghosthandTests/fixtures/parity.json,
// copied here by pnpm generate-docs). The daemon runs the same file in parity-tests.swift.
// mcpProtocol: the hub's MCP answers while no Mac is online (lib/mcp-routing.ts). taskAnswer:
// finishTask on a turn's SSE as task.ts sends it (`data: <chunk>`, then `data: [DONE]`).
import { expect, test } from 'vitest'
import parity from '../fixtures/daemon-parity.json'
import { parseJsonRpc, routeMcpCall } from '../lib/mcp-routing.ts'
import { checkWaitText, finishTask, hasText, ocrScreen, pickText, scrollStrokes, type Direction } from './core.ts'

const SCROLL_DIGITS = 6

test('pickText answers like the daemon', () => {
  for (const c of parity.pickText) {
    const line = pickText({ lines: c.lines, text: c.text, index: c.index })
    const got = line instanceof Error ? { error: line.code, message: line.message } : { line }
    expect(got, c.name).toEqual(c.expect)
  }
})

test('waitText answers like the daemon', () => {
  for (const c of parity.waitText) {
    const wait = checkWaitText({ waitText: c.waitText, timeoutMs: c.timeoutMs })
    const lines = (c.lines ?? []).map((text) => ({ text, x: 0, y: 0, width: 0, height: 0, confidence: 1 }))
    const got = wait instanceof Error ? { error: wait.code } : wait ? { found: hasText({ lines, text: wait.text }) } : { noWait: true }
    expect(got, c.name).toEqual(c.expect)
  }
})

test('scrollStrokes answers like the daemon in XCTest mode', () => {
  for (const c of parity.scrollStrokes) {
    const center = c.at ?? { x: c.screen.width / 2, y: c.screen.height / 2 }
    const strokes = scrollStrokes({ direction: c.direction as Direction, ticks: c.ticks, center, screen: c.screen })
    expect(strokes.length, c.name).toBe(c.expect.length)
    strokes.forEach((s, i) => {
      const e = c.expect[i]!
      expect(s.durationMs, c.name).toBe(e.durationMs)
      for (const [got, want] of [[s.from.x, e.from[0]], [s.from.y, e.from[1]], [s.to.x, e.to[0]], [s.to.y, e.to[1]]] as const) {
        expect(got, c.name).toBeCloseTo(want!, SCROLL_DIGITS)
      }
    })
  }
})

test('ocrScreen shapes a cloud phone\'s text blocks like the daemon shapes Vision boxes', () => {
  for (const c of parity.ocrScreen) {
    // A cloud phone's blocks: box centers and sizes in screen points.
    const blocks = c.observations.map(({ text, confidence, box }) => ({
      text, confidence,
      x: (box.x + box.width / 2) * c.screen.width, y: (1 - (box.y + box.height / 2)) * c.screen.height,
      width: box.width * c.screen.width, height: box.height * c.screen.height,
    }))
    expect(ocrScreen({ blocks, screen: c.screen }), c.name).toEqual(c.expect)
  }
})

test('the hub answers MCP like the daemon while no Mac is online', () => {
  for (const c of parity.mcpProtocol) {
    const parsed = parseJsonRpc(JSON.stringify(c.request))
    const route = parsed.ok
      ? routeMcpCall({ message: parsed.message, online: [], offline: [], cloud: false, sales: 'closed', now: 0, site: 'https://ghosthand.dev' })
      : { kind: 'reply' as const, status: parsed.status, body: parsed.body }
    if (route.kind !== 'reply') throw new Error(`${c.name}: routed to ${route.kind}`)
    const reply = route.body as { error?: { code: number }; result?: Record<string, unknown> } | null
    const expected = c.expect as { protocolVersion?: string }
    const got = !reply
      ? { accepted: route.status === 202 }
      : reply.error
        ? { error: reply.error.code }
        : { result: Object.keys(reply.result ?? {}).sort(), protocolVersion: expected.protocolVersion && reply.result?.protocolVersion }
    expect.soft(got, c.name).toEqual(c.expect)
  }
})

const TASK_ID = 'tsk_parity'
const sse = (data: string) => new TextEncoder().encode(`data: ${data}\n\n`)

test('finishTask answers a task turn like the daemon', async () => {
  for (const c of parity.taskAnswer) {
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        for (const chunk of c.chunks) controller.enqueue(sse(JSON.stringify(chunk)))
        controller.enqueue(sse('[DONE]'))
        controller.close()
      },
    })
    const result = await finishTask({ taskId: TASK_ID, stream, signal: new AbortController().signal })
    const expected = c.expect as { text?: string; error?: string }
    const got = result instanceof Error ? { error: result.message } : { text: result.text }
    expect.soft(got, c.name).toEqual(expected.error ? { error: `${expected.error} (task ${TASK_ID})` } : expected)
  }
})

test('finishTask cancels the turn\'s stream when its client goes away', async () => {
  const client = new AbortController()
  let cancelled = false
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of parity.taskAnswer[0]!.chunks.slice(0, 7)) controller.enqueue(sse(JSON.stringify(chunk)))
    },
    // The task object (task.ts) stops the turn it follows when a cloud client cancels its stream.
    cancel: () => {
      cancelled = true
    },
  })
  const result = finishTask({ taskId: TASK_ID, stream, signal: client.signal })
  client.abort()
  expect(await result).toMatchObject({ code: 'cancelled' })
  expect(cancelled).toBe(true)
}, 1_000)
