import { describe, expect, test } from 'vitest'
import { macSlug, mcpSpanAttributes, mergeListReplies, noMacMessage, noMacSetupStatus, parseJsonRpc, parseSseMessage, routeMcpCall, type McpRoute, type OfflineMac, type OnlineMac } from './mcp-routing.ts'

const air: OnlineMac = { slug: 'air', name: 'MacBook Air' }
const studio: OnlineMac = { slug: 'studio', name: 'Mac Studio' }
const NOW = 1_800_000_000_000
const SITE = 'https://ghosthand.dev'
const HOUR_MS = 3_600_000
const mini: OfflineMac = { slug: 'mini', name: 'Mac mini', lastSeenAt: NOW - 3 * HOUR_MS }
const call = (args: Record<string, unknown>, name = 'screenshot') => ({ jsonrpc: '2.0', id: 7, method: 'tools/call', params: { name, arguments: args } })

describe('routeMcpCall', () => {
  test('cloud iPhones are the always-online Mac `cloud`', () => {
    const route = (message: object, online: OnlineMac[], cloud = true) => routeMcpCall({ message, online, offline: [mini], cloud, sales: 'closed', now: NOW, site: SITE })
    const kind = (r: McpRoute) => (r.kind === 'reply' ? (r.body as any).result?.content?.[0]?.text ?? (r.body as any).result?.instructions?.slice(0, 80) : r)
    expect({
      lease: kind(route(call({ lease: 'cloud:7' }), [air])),
      macCloud: kind(route(call({ mac: 'cloud' }, 'acquire'), [air])),
      macLease: kind(route(call({ lease: 'air:3' }), [air])),
      cloudOnly: kind(route(call({}, 'acquire'), [])),
      cloudOnlyList: kind(route(call({}, 'list'), [])),
      listFanout: kind(route(call({}, 'list'), [air])),
      ambiguous: kind(route(call({}, 'acquire'), [air])),
      noCloudPhone: kind(route(call({ lease: 'cloud:7' }), [air], false)),
      initializeCloudOnly: kind(route({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} }, [])),
      initializeWithMac: kind(route({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} }, [air])),
    }).toMatchInlineSnapshot(`
      {
        "ambiguous": "Several Macs are online: pass mac (one of: air (MacBook Air), cloud (Cloud))",
        "cloudOnly": {
          "kind": "cloud",
        },
        "cloudOnlyList": {
          "kind": "cloud",
        },
        "initializeCloudOnly": "This ghosthand account has cloud iPhones: real iOS in the cloud, under the Mac "",
        "initializeWithMac": {
          "kind": "forward",
          "slug": "air",
        },
        "lease": {
          "kind": "cloud",
        },
        "listFanout": {
          "kind": "fanout",
          "slugs": [
            "air",
            "cloud",
          ],
        },
        "macCloud": {
          "kind": "cloud",
        },
        "macLease": {
          "kind": "forward",
          "slug": "air",
        },
        "noCloudPhone": "This account has no Mac "cloud". Online: air (MacBook Air). Call \`list\` for the Macs and their iPhones.",
      }
    `)
  })

  test('an account without an iPhone hears every way to get one, the cloud only while it is on sale', () => {
    const texts = (['closed', 'invite', 'open'] as const).map((sales) => ({
      sales, message: noMacMessage({ offline: [], now: NOW, sales }), status: noMacSetupStatus({ offline: [], now: NOW, sales }),
    }))
    expect(texts).toMatchInlineSnapshot(`
      [
        {
          "message": "This ghosthand account has no iPhone yet. There is more than one way to get one. Explain every way below to the user first and ask which one they want:
      - Their own iPhone on USB: a Mac, a USB cable and Bluetooth, no app on the phone. Free for one iPhone.
      - A virtual iPhone on their Mac: iOS that runs on the Mac, no phone and no cable. Needs Apple silicon M3 or later and macOS 15.2 or later. A paid add-on that starts with a free trial.
      For both, send the user the link https://ghosthand.dev/download and ask them to open it on their Mac, not on the phone. The installer opens Ghosthand. In its window the user signs in with Google, with the same account they connected to this AI app, then chooses their own iPhone or a virtual one. The window shows each step. For a virtual iPhone, wait with \`list\` every 30 seconds instead of \`setup-status\`: it shows the progress, then the iPhone as (virtual). Do not ask the user to run commands in a terminal, and do not try to do the setup for them. To wait, call \`setup-status\` every 10 seconds, for up to 15 minutes. It returns \`ready\` and \`next\`, the step the user must do now; tell the user \`next\` each time it changes. When ready is true, call \`list\` and acquire the iPhone. If you cannot wait within this reply, ask the user to tell you when the Ghosthand window says the iPhone is ready.",
          "sales": "closed",
          "status": {
            "macs": [],
            "next": "On your Mac, open https://ghosthand.dev/download, install Ghosthand and sign in with Google, with the same account you use in this AI app. Then choose in its window: your own iPhone over USB, or a virtual iPhone that runs on the Mac (M3 or later).",
            "ready": false,
          },
        },
        {
          "message": "This ghosthand account has no iPhone yet. There is more than one way to get one. Explain every way below to the user first and ask which one they want:
      - Their own iPhone on USB: a Mac, a USB cable and Bluetooth, no app on the phone. Free for one iPhone.
      - A virtual iPhone on their Mac: iOS that runs on the Mac, no phone and no cable. Needs Apple silicon M3 or later and macOS 15.2 or later. A paid add-on that starts with a free trial.
      - A cloud iPhone: real iOS in the cloud, no Mac needed. It has a waitlist: https://ghosthand.dev/cloud-phones.
      For the first two, send the user the link https://ghosthand.dev/download and ask them to open it on their Mac, not on the phone. The installer opens Ghosthand. In its window the user signs in with Google, with the same account they connected to this AI app, then chooses their own iPhone or a virtual one. The window shows each step. For a virtual iPhone, wait with \`list\` every 30 seconds instead of \`setup-status\`: it shows the progress, then the iPhone as (virtual). Do not ask the user to run commands in a terminal, and do not try to do the setup for them. To wait, call \`setup-status\` every 10 seconds, for up to 15 minutes. It returns \`ready\` and \`next\`, the step the user must do now; tell the user \`next\` each time it changes. When ready is true, call \`list\` and acquire the iPhone. If you cannot wait within this reply, ask the user to tell you when the Ghosthand window says the iPhone is ready.",
          "sales": "invite",
          "status": {
            "macs": [],
            "next": "On your Mac, open https://ghosthand.dev/download, install Ghosthand and sign in with Google, with the same account you use in this AI app. Then choose in its window: your own iPhone over USB, or a virtual iPhone that runs on the Mac (M3 or later). No Mac? A cloud iPhone: real iOS in the cloud, no Mac needed. It has a waitlist: https://ghosthand.dev/cloud-phones.",
            "ready": false,
          },
        },
        {
          "message": "This ghosthand account has no iPhone yet. There is more than one way to get one. Explain every way below to the user first and ask which one they want:
      - Their own iPhone on USB: a Mac, a USB cable and Bluetooth, no app on the phone. Free for one iPhone.
      - A virtual iPhone on their Mac: iOS that runs on the Mac, no phone and no cable. Needs Apple silicon M3 or later and macOS 15.2 or later. A paid add-on that starts with a free trial.
      - A cloud iPhone: real iOS in the cloud, no Mac needed. Billed per iPhone. Rent it on https://ghosthand.dev/dashboard.
      For the first two, send the user the link https://ghosthand.dev/download and ask them to open it on their Mac, not on the phone. The installer opens Ghosthand. In its window the user signs in with Google, with the same account they connected to this AI app, then chooses their own iPhone or a virtual one. The window shows each step. For a virtual iPhone, wait with \`list\` every 30 seconds instead of \`setup-status\`: it shows the progress, then the iPhone as (virtual). Do not ask the user to run commands in a terminal, and do not try to do the setup for them. To wait, call \`setup-status\` every 10 seconds, for up to 15 minutes. It returns \`ready\` and \`next\`, the step the user must do now; tell the user \`next\` each time it changes. When ready is true, call \`list\` and acquire the iPhone. If you cannot wait within this reply, ask the user to tell you when the Ghosthand window says the iPhone is ready.",
          "sales": "open",
          "status": {
            "macs": [],
            "next": "On your Mac, open https://ghosthand.dev/download, install Ghosthand and sign in with Google, with the same account you use in this AI app. Then choose in its window: your own iPhone over USB, or a virtual iPhone that runs on the Mac (M3 or later). No Mac? A cloud iPhone: real iOS in the cloud, no Mac needed. Billed per iPhone. Rent it on https://ghosthand.dev/dashboard.",
            "ready": false,
          },
        },
      ]
    `)
  })

  test('tools/call targets', () => {
    const route = (args: Record<string, unknown>, online: OnlineMac[], name?: string, offline: OfflineMac[] = []) => routeMcpCall({ message: call(args, name), online, offline, cloud: false, sales: 'closed', now: NOW, site: SITE })
    expect({
      lease: route({ lease: 'studio:42' }, [air, studio]),
      leaseOverMac: route({ lease: 'studio:42', mac: 'air' }, [air, studio]),
      leaseWithoutSlug: route({ lease: '42' }, [air]),
      mac: route({ mac: 'air' }, [air, studio]),
      offline: route({ lease: 'mini:3' }, [air, studio], undefined, [mini]),
      unknownMac: route({ lease: 'typo:3' }, [air, studio], undefined, [mini]),
      offlineNone: route({ mac: 'mini' }, []),
      single: route({}, [air]),
      none: route({}, []),
      several: route({}, [air, studio]),
      listFanout: route({}, [air, studio], 'list'),
      listSingle: route({}, [air], 'list'),
    }).toMatchInlineSnapshot(`
      {
        "lease": {
          "kind": "forward",
          "slug": "studio",
        },
        "leaseOverMac": {
          "kind": "forward",
          "slug": "studio",
        },
        "leaseWithoutSlug": {
          "kind": "forward",
          "slug": "air",
        },
        "listFanout": {
          "kind": "fanout",
          "slugs": [
            "air",
            "studio",
          ],
        },
        "listSingle": {
          "kind": "forward",
          "slug": "air",
        },
        "mac": {
          "kind": "forward",
          "slug": "air",
        },
        "none": {
          "body": {
            "id": 7,
            "jsonrpc": "2.0",
            "result": {
              "content": [
                {
                  "text": "This ghosthand account has no iPhone yet. There is more than one way to get one. Explain every way below to the user first and ask which one they want:
      - Their own iPhone on USB: a Mac, a USB cable and Bluetooth, no app on the phone. Free for one iPhone.
      - A virtual iPhone on their Mac: iOS that runs on the Mac, no phone and no cable. Needs Apple silicon M3 or later and macOS 15.2 or later. A paid add-on that starts with a free trial.
      For both, send the user the link https://ghosthand.dev/download and ask them to open it on their Mac, not on the phone. The installer opens Ghosthand. In its window the user signs in with Google, with the same account they connected to this AI app, then chooses their own iPhone or a virtual one. The window shows each step. For a virtual iPhone, wait with \`list\` every 30 seconds instead of \`setup-status\`: it shows the progress, then the iPhone as (virtual). Do not ask the user to run commands in a terminal, and do not try to do the setup for them. To wait, call \`setup-status\` every 10 seconds, for up to 15 minutes. It returns \`ready\` and \`next\`, the step the user must do now; tell the user \`next\` each time it changes. When ready is true, call \`list\` and acquire the iPhone. If you cannot wait within this reply, ask the user to tell you when the Ghosthand window says the iPhone is ready.",
                  "type": "text",
                },
              ],
              "isError": true,
            },
          },
          "kind": "reply",
          "offline": true,
          "status": 200,
        },
        "offline": {
          "body": {
            "id": 7,
            "jsonrpc": "2.0",
            "result": {
              "content": [
                {
                  "text": "Mac mini (mini) is offline. Online: air (MacBook Air), studio (Mac Studio). Ask the user to wake Mac mini and open the Ghosthand app, then try again; or call \`list\` and acquire an iPhone on an online Mac (a lease works only on the Mac that gave it).",
                  "type": "text",
                },
              ],
              "isError": true,
            },
          },
          "kind": "reply",
          "offline": true,
          "status": 200,
        },
        "offlineNone": {
          "body": {
            "id": 7,
            "jsonrpc": "2.0",
            "result": {
              "content": [
                {
                  "text": "This ghosthand account has no iPhone yet. There is more than one way to get one. Explain every way below to the user first and ask which one they want:
      - Their own iPhone on USB: a Mac, a USB cable and Bluetooth, no app on the phone. Free for one iPhone.
      - A virtual iPhone on their Mac: iOS that runs on the Mac, no phone and no cable. Needs Apple silicon M3 or later and macOS 15.2 or later. A paid add-on that starts with a free trial.
      For both, send the user the link https://ghosthand.dev/download and ask them to open it on their Mac, not on the phone. The installer opens Ghosthand. In its window the user signs in with Google, with the same account they connected to this AI app, then chooses their own iPhone or a virtual one. The window shows each step. For a virtual iPhone, wait with \`list\` every 30 seconds instead of \`setup-status\`: it shows the progress, then the iPhone as (virtual). Do not ask the user to run commands in a terminal, and do not try to do the setup for them. To wait, call \`setup-status\` every 10 seconds, for up to 15 minutes. It returns \`ready\` and \`next\`, the step the user must do now; tell the user \`next\` each time it changes. When ready is true, call \`list\` and acquire the iPhone. If you cannot wait within this reply, ask the user to tell you when the Ghosthand window says the iPhone is ready.",
                  "type": "text",
                },
              ],
              "isError": true,
            },
          },
          "kind": "reply",
          "offline": true,
          "status": 200,
        },
        "several": {
          "body": {
            "id": 7,
            "jsonrpc": "2.0",
            "result": {
              "content": [
                {
                  "text": "Several Macs are online: pass mac (one of: air (MacBook Air), studio (Mac Studio))",
                  "type": "text",
                },
              ],
              "isError": true,
            },
          },
          "kind": "reply",
          "offline": false,
          "status": 200,
        },
        "single": {
          "kind": "forward",
          "slug": "air",
        },
        "unknownMac": {
          "body": {
            "id": 7,
            "jsonrpc": "2.0",
            "result": {
              "content": [
                {
                  "text": "This account has no Mac "typo". Online: air (MacBook Air), studio (Mac Studio). Call \`list\` for the Macs and their iPhones.",
                  "type": "text",
                },
              ],
              "isError": true,
            },
          },
          "kind": "reply",
          "offline": false,
          "status": 200,
        },
      }
    `)
  })

  test('no Mac online: onboarding text, and initialize and tools/list answered by the hub', () => {
    const initialize = { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-11-25' } }
    const modernMeta = { 'io.modelcontextprotocol/protocolVersion': '2026-07-28', 'io.modelcontextprotocol/clientCapabilities': {} }
    const toolsList = { jsonrpc: '2.0', id: 'a', method: 'tools/list', params: { _meta: modernMeta } }
    const oldModern = { ...call({}), params: { name: 'list', _meta: { ...modernMeta, 'io.modelcontextprotocol/protocolVersion': '2020-01-01' } } }
    const noCapabilities = { ...toolsList, params: { _meta: { 'io.modelcontextprotocol/protocolVersion': '2026-07-28' } } }
    const route = (message: object, online: OnlineMac[], offline: OfflineMac[] = []) => routeMcpCall({ message, online, offline, cloud: false, sales: 'closed', now: NOW, site: SITE })
    const text = (r: McpRoute) => (r.kind === 'reply' ? (r.body as any).result.content[0].text : r)
    const init = route(initialize, [])
    const list = route(toolsList, [])
    expect({
      callNoMac: text(route(call({}), [])),
      callMacOffline: text(route(call({ lease: 'mini:3' }), [], [mini])),
      callShape: route(call({}), [], [mini]).kind === 'reply' && Object.keys((route(call({}), [], [mini]) as any).body.result),
      // A status poll is a result, not an error, so the bot keeps polling until a Mac connects.
      setupStatusNoMac: (route(call({}, 'setup-status'), []) as any).body.result,
      setupStatusOffline: text(route(call({ mac: 'mini' }, 'setup-status'), [], [mini])),
      setupStatusOnline: route(call({}, 'setup-status'), [air]),
      initialize: init.kind === 'reply' && { ...(init.body as any).result, instructions: (init.body as any).result.instructions.slice(0, 60) },
      toolsList: list.kind === 'reply' && { ...(list.body as any).result, tools: (list.body as any).result.tools.length, _meta: undefined },
      unsupported: route(oldModern, []),
      noCapabilities: route(noCapabilities, []),
      forwarded: route(toolsList, [studio, air]),
      notification: route({ jsonrpc: '2.0', method: 'notifications/initialized' }, [air]),
      notificationOffline: route({ jsonrpc: '2.0', method: 'notifications/initialized' }, []),
      ping: route({ jsonrpc: '2.0', id: 2, method: 'ping' }, []),
    }).toMatchInlineSnapshot(`
      {
        "callMacOffline": "This ghosthand account has a Mac but none is online: Mac mini (mini, last seen 3 hours ago). Ghosthand needs that Mac awake, on the internet, with the iPhone plugged in. Ask the user to wake the Mac (or turn it on and log in) and open the Ghosthand app from Applications; it starts the background service and reconnects in a few seconds. To use a different Mac, they install Ghosthand on it from https://ghosthand.dev/download and sign in with the same Google account. To wait, call \`setup-status\` every 10 seconds, for up to 15 minutes. It returns \`ready\` and \`next\`, the step the user must do now; tell the user \`next\` each time it changes. When ready is true, call \`list\` and acquire the iPhone. If you cannot wait within this reply, ask the user to tell you when the Ghosthand window says the iPhone is ready.",
        "callNoMac": "This ghosthand account has no iPhone yet. There is more than one way to get one. Explain every way below to the user first and ask which one they want:
      - Their own iPhone on USB: a Mac, a USB cable and Bluetooth, no app on the phone. Free for one iPhone.
      - A virtual iPhone on their Mac: iOS that runs on the Mac, no phone and no cable. Needs Apple silicon M3 or later and macOS 15.2 or later. A paid add-on that starts with a free trial.
      For both, send the user the link https://ghosthand.dev/download and ask them to open it on their Mac, not on the phone. The installer opens Ghosthand. In its window the user signs in with Google, with the same account they connected to this AI app, then chooses their own iPhone or a virtual one. The window shows each step. For a virtual iPhone, wait with \`list\` every 30 seconds instead of \`setup-status\`: it shows the progress, then the iPhone as (virtual). Do not ask the user to run commands in a terminal, and do not try to do the setup for them. To wait, call \`setup-status\` every 10 seconds, for up to 15 minutes. It returns \`ready\` and \`next\`, the step the user must do now; tell the user \`next\` each time it changes. When ready is true, call \`list\` and acquire the iPhone. If you cannot wait within this reply, ask the user to tell you when the Ghosthand window says the iPhone is ready.",
        "callShape": [
          "content",
          "isError",
        ],
        "forwarded": {
          "kind": "forward",
          "slug": "studio",
        },
        "initialize": {
          "capabilities": {
            "tools": {},
          },
          "instructions": "This ghosthand account has no iPhone yet. There is more than",
          "protocolVersion": "2025-11-25",
          "serverInfo": {
            "icons": [
              {
                "mimeType": "image/png",
                "sizes": [
                  "512x512",
                ],
                "src": "https://ghosthand.dev/favicon.png",
              },
            ],
            "name": "ghosthand",
            "title": "Ghosthand",
            "version": "0.14.0",
            "websiteUrl": "https://ghosthand.dev",
          },
        },
        "noCapabilities": {
          "body": {
            "error": {
              "code": -32602,
              "message": "Invalid params: _meta needs io.modelcontextprotocol/clientCapabilities",
            },
            "id": "a",
            "jsonrpc": "2.0",
          },
          "kind": "reply",
          "status": 200,
        },
        "notification": {
          "kind": "forward",
          "slug": "air",
        },
        "notificationOffline": {
          "body": null,
          "kind": "reply",
          "status": 202,
        },
        "ping": {
          "body": {
            "id": 2,
            "jsonrpc": "2.0",
            "result": {},
          },
          "kind": "reply",
          "status": 200,
        },
        "setupStatusNoMac": {
          "content": [
            {
              "text": "{"ready":false,"next":"On your Mac, open https://ghosthand.dev/download, install Ghosthand and sign in with Google, with the same account you use in this AI app. Then choose in its window: your own iPhone over USB, or a virtual iPhone that runs on the Mac (M3 or later).","macs":[]}",
              "type": "text",
            },
          ],
          "isError": false,
        },
        "setupStatusOffline": "{"ready":false,"next":"Wake Mac mini (last seen 3 hours ago) and open the Ghosthand app from Applications. To use another Mac, install Ghosthand on it from https://ghosthand.dev/download.","macs":[{"slug":"mini","name":"Mac mini","online":false}]}",
        "setupStatusOnline": {
          "kind": "forward",
          "slug": "air",
        },
        "toolsList": {
          "_meta": undefined,
          "cacheScope": "private",
          "resultType": "complete",
          "tools": 47,
          "ttlMs": 300000,
        },
        "unsupported": {
          "body": {
            "error": {
              "code": -32022,
              "data": {
                "requested": "2020-01-01",
                "supported": [
                  "2026-07-28",
                  "2025-11-25",
                  "2025-06-18",
                  "2025-03-26",
                ],
              },
              "message": "Unsupported protocol version",
            },
            "id": 7,
            "jsonrpc": "2.0",
          },
          "kind": "reply",
          "status": 200,
        },
      }
    `)
  })
})

test('parseJsonRpc rejects batches and non-JSON', () => {
  expect([parseJsonRpc('[{}]'), parseJsonRpc('nope'), parseJsonRpc('{"jsonrpc":"2.0","id":1,"error":{"code":1}}')]).toMatchInlineSnapshot(`
    [
      {
        "body": {
          "error": {
            "code": -32600,
            "message": "Batches are not supported: send one JSON-RPC message per request",
          },
          "id": null,
          "jsonrpc": "2.0",
        },
        "ok": false,
        "status": 400,
      },
      {
        "body": {
          "error": {
            "code": -32700,
            "message": "Parse error: the body is not JSON",
          },
          "id": null,
          "jsonrpc": "2.0",
        },
        "ok": false,
        "status": 400,
      },
      {
        "message": {
          "error": {
            "code": 1,
          },
          "id": 1,
          "jsonrpc": "2.0",
        },
        "ok": true,
      },
    ]
  `)
})

test('list fan-out: SSE parsing and merge', () => {
  const sse = ': ping\n\n: ping\n\ndata: {"jsonrpc":"2.0","id":7,"result":{"content":[{"type":"text","text":"air: iPhone 15"}],"structuredContent":{"n":1}}}\n\n'
  const ok = parseSseMessage(sse)
  const merged = mergeListReplies(7, [
    { slug: 'air', message: ok },
    { slug: 'studio', message: { jsonrpc: '2.0', id: 7, result: { content: [{ type: 'text', text: 'studio: iPhone 12' }] } } },
    { slug: 'mini', error: 'the daemon disconnected' },
    { slug: 'pro', message: { jsonrpc: '2.0', id: 7, error: { code: -32603, message: 'boom' } } },
  ])
  const allFailed = mergeListReplies(7, [{ slug: 'air', error: 'timeout' }, { slug: 'studio', message: { result: { content: [{ type: 'text', text: 'no iPhone' }], isError: true } } }])
  expect({ merged, allFailed }).toMatchInlineSnapshot(`
    {
      "allFailed": {
        "id": 7,
        "jsonrpc": "2.0",
        "result": {
          "content": [
            {
              "text": "mac air: error timeout",
              "type": "text",
            },
            {
              "text": "mac studio: error no iPhone",
              "type": "text",
            },
          ],
          "isError": true,
        },
      },
      "merged": {
        "id": 7,
        "jsonrpc": "2.0",
        "result": {
          "content": [
            {
              "text": "air: iPhone 15",
              "type": "text",
            },
            {
              "text": "studio: iPhone 12",
              "type": "text",
            },
            {
              "text": "mac mini: error the daemon disconnected",
              "type": "text",
            },
            {
              "text": "mac pro: error boom",
              "type": "text",
            },
          ],
          "structuredContent": {
            "n": 1,
          },
        },
      },
    }
  `)
  expect(() => parseSseMessage(': ping\n\n')).toThrow('no data event')
})

test('macSlug', () => {
  expect([
    macSlug("Tommy's MacBook Pro", []),
    macSlug("Tommy’s MacBook Pro", ['tommys-macbook-pro']),
    macSlug('Mac', ['mac', 'mac-2']),
    macSlug('Café Studio', []),
    macSlug('💻', []),
  ]).toMatchInlineSnapshot(`
    [
      "tommys-macbook-pro",
      "tommys-macbook-pro-2",
      "mac-3",
      "cafe-studio",
      "mac",
    ]
  `)
})

test('mcpSpanAttributes records the protocol version a request carries, never a guessed one', () => {
  const modernMeta = { 'io.modelcontextprotocol/protocolVersion': '2026-07-28', 'io.modelcontextprotocol/clientCapabilities': {} }
  expect([
    mcpSpanAttributes({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'tap', arguments: { lease: 'studio:1' }, _meta: modernMeta } }),
    mcpSpanAttributes({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18' } }),
    mcpSpanAttributes({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'tap', arguments: {} } }),
    mcpSpanAttributes({ jsonrpc: '2.0', method: 'notifications/initialized' }),
    mcpSpanAttributes({ jsonrpc: '2.0', id: 3, result: {} }),
  ]).toMatchInlineSnapshot(`
    [
      {
        "mcp.method.name": "tools/call",
        "mcp.protocol.era": "modern",
        "mcp.protocol.version": "2026-07-28",
      },
      {
        "mcp.method.name": "initialize",
        "mcp.protocol.era": "legacy",
        "mcp.protocol.version": "2025-06-18",
      },
      {
        "mcp.method.name": "tools/call",
        "mcp.protocol.era": "legacy",
        "mcp.protocol.version": "unspecified",
      },
      {
        "mcp.method.name": "notifications/initialized",
        "mcp.protocol.era": "legacy",
        "mcp.protocol.version": "unspecified",
      },
      {
        "mcp.method.name": "none",
        "mcp.protocol.era": "unspecified",
        "mcp.protocol.version": "unspecified",
      },
    ]
  `)
})
