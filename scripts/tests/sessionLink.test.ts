import assert from 'node:assert/strict'
import { getSlowLinkNote } from '../../src/monitorLock'
import { createSessionClient } from '../../src/sessionClient'
import type { LinkTiming } from '../../src/sessionClient'
import { setServerNowSource } from '../../src/serverTime'

// How a window gets the session when the event stream does not reach it (SBST
// UAT, 17 Dec): the session is asked for at once; the shared stream gets a
// few seconds, then the window's own; if neither delivers the window asks the
// server every second or two and says so, tries a stream again in the
// background, and stops asking once one delivers. Where the stream works,
// nothing changes. With a stand-in browser and server, and short waits.

const timing: LinkTiming = { askEveryMs: 25, askTimeoutMs: 500, linkWaitMs: 120, retryEveryMs: 250 }
const tick = (ms = 0) => new Promise((resolve) => setTimeout(resolve, ms))

type StreamMode = 'blocked' | 'silent' | 'working'

class FakeEventSource {
  static readonly CONNECTING = 0
  static readonly OPEN = 1
  static readonly CLOSED = 2
  readyState = FakeEventSource.CONNECTING
  onerror: (() => void) | null = null
  onmessage: ((event: { data: string }) => void) | null = null
  onopen: (() => void) | null = null
  readonly url: URL

  constructor(url: string) {
    this.url = new URL(url)
    browser.sources.push(this)

    const mode = browser.directMode

    setTimeout(() => {
      if (this.readyState === FakeEventSource.CLOSED) {
        return
      }

      if (mode === 'blocked') {
        this.fail()
      } else {
        this.open()

        if (mode === 'working') {
          this.deliver({ serverNow: Date.now(), type: 'heartbeat' })
        }
      }
    }, 5)
  }

  close() {
    this.readyState = FakeEventSource.CLOSED
  }

  deliver(payload: unknown) {
    if (this.readyState !== FakeEventSource.CLOSED) {
      this.onmessage?.({ data: JSON.stringify(payload) })
    }
  }

  fail() {
    this.readyState = FakeEventSource.CLOSED
    this.onerror?.()
  }

  open() {
    this.readyState = FakeEventSource.OPEN
    this.onopen?.()
  }
}

// The stream worker's side of a window's port.
class FakePort {
  onmessage: ((event: { data: unknown }) => void) | null = null
  closed = false
  readonly shared: boolean

  constructor(shared: boolean) {
    this.shared = shared
  }

  close() {
    this.closed = true
  }

  postMessage(message: { key?: string; type?: string }) {
    if (!this.shared || message.type !== 'stream:subscribe') {
      return
    }

    const key = message.key
    const mode = browser.sharedMode

    setTimeout(() => {
      if (this.closed || mode === 'blocked') {
        return
      }

      this.onmessage?.({ data: { key, streamId: 'shared-test', type: 'stream:open' } })

      if (mode === 'working') {
        this.onmessage?.({ data: { data: JSON.stringify(snapshot()), key, type: 'stream:message' } })
      }
    }, 5)
  }

  start() {}
}

class FakeSharedWorker {
  onerror: (() => void) | null = null
  readonly port: FakePort

  constructor(_url: URL, options: { name: string }) {
    this.port = new FakePort(options.name === 'sbs-occ-session-stream')
  }
}

const browser = {
  directMode: 'working' as StreamMode,
  sharedMode: 'working' as StreamMode,
  sources: [] as FakeEventSource[],
}

const server = {
  asksFail: false,
  requests: [] as Array<{ body?: unknown; path: string }>,
  sessionId: 'S1',
  version: 1,
}

const snapshot = () => ({ serverNow: Date.now(), session: {}, sessionId: server.sessionId, type: 'session:snapshot', version: server.version })
const json = (body: unknown) => new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' }, status: 200 })
const count = (path: string) => server.requests.filter((request) => request.path === path).length

async function fakeFetch(input: string | URL, init?: RequestInit) {
  const url = new URL(String(input))

  server.requests.push({ body: init?.body ? JSON.parse(String(init.body)) : undefined, path: url.pathname })

  switch (url.pathname) {
    case '/api/session':
      return json(snapshot())
    case '/api/session/status':
      if (server.asksFail) {
        throw new TypeError('Failed to fetch')
      }

      return json({ sessionId: server.sessionId, version: server.version })
    case '/api/session/screens':
      return json({ ok: true })
    default:
      // No server time: the clock is left as it is.
      return new Response('', { status: 503 })
  }
}

const globals = globalThis as Record<string, unknown>
const saved = Object.fromEntries(['document', 'EventSource', 'fetch', 'SharedWorker', 'window'].map((name) => [name, globals[name]]))

globals.window = {
  EventSource: FakeEventSource,
  SharedWorker: FakeSharedWorker,
  clearInterval,
  clearTimeout,
  crypto: globalThis.crypto,
  location: { hostname: '127.0.0.1', href: 'http://127.0.0.1:5173/screen/line-map', protocol: 'http:' },
  navigator: { locks: { request: (_name: string, callback: () => Promise<void>) => callback() } },
  setInterval,
  setTimeout,
}
globals.document = { addEventListener() {}, removeEventListener() {}, visibilityState: 'visible' }
globals.EventSource = FakeEventSource
globals.fetch = fakeFetch
globals.SharedWorker = FakeSharedWorker

function start(shared: StreamMode, direct: StreamMode) {
  browser.sharedMode = shared
  browser.directMode = direct
  browser.sources = []
  server.requests = []
  server.asksFail = false
  server.version = 1

  const events = { links: [] as boolean[], slow: [] as boolean[], snapshots: 0 }
  const client = createSessionClient({
    onLinkChange: (connected) => events.links.push(connected),
    onSlowLinkChange: (slow) => events.slow.push(slow),
    onSnapshot: () => {
      events.snapshots += 1
    },
    onUpdate: () => undefined,
    sourceId: 'window-1',
    timing,
    token: 'test-token',
  })

  return { client, events }
}

try {
  // The session is asked for at once, before any stream has said a word.
  {
    const { client, events } = start('blocked', 'blocked')

    await tick(15)
    assert.equal(count('/api/session'), 1)
    assert.equal(events.snapshots, 1)
    assert.equal(browser.sources.length, 0, 'the shared stream still has its time')
    client.close()
  }

  // The shared stream opened but stayed silent: after the wait the window
  // opens its own stream, the old way (its own id), and not before.
  {
    const { client, events } = start('silent', 'working')

    await tick(timing.linkWaitMs / 2)
    assert.equal(browser.sources.length, 0)
    await tick(timing.linkWaitMs)
    assert.equal(browser.sources.length, 1)
    assert.equal(browser.sources[0].url.searchParams.get('sourceId'), 'window-1')
    // It delivers: no asking, no note.
    await tick(timing.linkWaitMs * 2)
    assert.equal(count('/api/session/status'), 0)
    assert.deepEqual(events.slow, [])
    assert.deepEqual(events.links, [true])
    client.close()
  }

  // The shared stream opened but never delivered: the window never named it
  // to the server, so giving it up closes nothing there.
  {
    const { client } = start('silent', 'working')

    client.registerScreen({ label: 'Monitor 02 - Line Map', role: 'LINE_MAP', route: '/screen/line-map' })
    await tick(timing.linkWaitMs * 2)
    client.registerScreen({ label: 'Monitor 02 - Line Map', role: 'LINE_MAP', route: '/screen/line-map' })
    await tick(10)

    const reports = server.requests.filter((request) => request.path === '/api/session/screens')

    assert.ok(reports.length >= 2)
    reports.forEach((report) => assert.equal((report.body as { streamId?: string }).streamId, undefined))
    client.close()
  }

  // A shared stream that delivers is named once it does.
  {
    const { client } = start('working', 'working')

    client.registerScreen({ label: 'Monitor 02 - Line Map', role: 'LINE_MAP', route: '/screen/line-map' })
    await tick(30)

    const reports = server.requests.filter((request) => request.path === '/api/session/screens')

    assert.equal((reports.at(-1)!.body as { streamId?: string }).streamId, 'shared-test')
    client.close()
  }

  // Neither stream delivers (the window's own one keeps failing): the window
  // asks every askEveryMs and says so; the failing streams are not a lost link.
  {
    const { client, events } = start('blocked', 'blocked')

    await tick(timing.linkWaitMs + 30)
    assert.deepEqual(events.slow, [], 'its own stream still has its time')
    assert.equal(count('/api/session/status'), 0)
    await tick(timing.linkWaitMs)
    assert.deepEqual(events.slow, [true])
    assert.deepEqual(events.links, [true], 'asking that works is a link')

    const asksBefore = count('/api/session/status')

    await tick(timing.askEveryMs * 8)

    const asks = count('/api/session/status') - asksBefore

    assert.ok(asks >= 4 && asks <= 9, `asked ${asks} times in ${timing.askEveryMs * 8} ms`)
    // Unchanged: no whole session. Changed: the whole session, once.
    const snapshotsBefore = count('/api/session')

    server.version = 2
    await tick(timing.askEveryMs * 3)
    assert.equal(count('/api/session') - snapshotsBefore, 1)
    assert.equal(events.snapshots, 2)
    client.close()
  }

  // Asking that fails is a lost link; answers again end it.
  {
    const { client, events } = start('blocked', 'blocked')

    await tick(timing.linkWaitMs * 2 + 30)
    server.asksFail = true
    await tick(timing.askEveryMs * 3)
    assert.deepEqual(events.links, [true, false])
    server.asksFail = false
    await tick(timing.askEveryMs * 3)
    assert.deepEqual(events.links, [true, false, true])
    assert.deepEqual(events.slow, [true])
    client.close()
  }

  // While asking, a stream is tried again in the background, naming no
  // window; given up when it does not deliver; the first that delivers ends
  // the asking and the note. If that stream fails, the window asks again,
  // with no lost link.
  {
    const { client, events } = start('blocked', 'silent')

    await tick(timing.linkWaitMs * 2 + 30)
    assert.deepEqual(events.slow, [true])
    // The window's own stream is closed once it asks.
    assert.equal(browser.sources[0].readyState, FakeEventSource.CLOSED)

    await tick(timing.retryEveryMs)
    assert.equal(browser.sources.length, 2)
    assert.equal(browser.sources[1].url.searchParams.get('sourceId'), null)
    await tick(timing.linkWaitMs)
    assert.equal(browser.sources[1].readyState, FakeEventSource.CLOSED, 'a silent try is given up')
    assert.deepEqual(events.slow, [true])

    // The stream comes back.
    browser.directMode = 'working'
    await tick(timing.retryEveryMs + 30)

    const retry = browser.sources.at(-1)!

    assert.notEqual(retry.readyState, FakeEventSource.CLOSED)
    assert.deepEqual(events.slow, [true, false])

    const asks = count('/api/session/status')

    await tick(timing.askEveryMs * 6)
    assert.equal(count('/api/session/status'), asks, 'no asking once the stream delivers')
    assert.ok(!events.links.includes(false))

    // It fails: asking again, the note back, the link not lost.
    browser.directMode = 'blocked'
    retry.fail()
    await tick(timing.askEveryMs * 3)
    assert.deepEqual(events.slow, [true, false, true])
    assert.ok(count('/api/session/status') > asks)
    assert.ok(!events.links.includes(false))
    client.close()
  }

  // The stream works: no asking, no note, no second stream, and nothing more
  // asked once it is up.
  {
    const { client, events } = start('working', 'working')

    await tick(30)

    const afterUp = server.requests.length

    await tick(timing.linkWaitMs * 3)
    assert.equal(server.requests.length, afterUp)
    assert.equal(count('/api/session/status'), 0)
    assert.equal(browser.sources.length, 0)
    assert.deepEqual(events.slow, [])
    assert.deepEqual(events.links, [true])
    client.close()
  }

  // A window that stops asking stops all of it.
  {
    const { client } = start('blocked', 'blocked')

    await tick(timing.linkWaitMs * 2 + 30)
    client.close()

    const requests = server.requests.length

    await tick(timing.retryEveryMs + timing.askEveryMs * 4)
    assert.equal(server.requests.length, requests)
  }
} finally {
  Object.entries(saved).forEach(([name, value]) => {
    if (value === undefined) {
      delete globals[name]
    } else {
      globals[name] = value
    }
  })
  setServerNowSource(null)
}

// The note: only while the window shows the server's session and the link is
// not lost (that overlay or notice says more).
assert.equal(getSlowLinkNote(true, true, false), 'Slow connection on this computer')
assert.equal(getSlowLinkNote(true, true, true), undefined)
assert.equal(getSlowLinkNote(true, false, false), undefined)
assert.equal(getSlowLinkNote(false, true, false), undefined)
