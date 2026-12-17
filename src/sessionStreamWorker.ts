// One event stream per exercise for all the windows of this browser profile
// (OCC-20). A browser allows six connections to the server at a time, and
// every open event stream holds one, so six windows each with their own
// stream left nothing for a save. Here windows showing the same exercise with
// the same sign-in share one stream; different exercises or sign-ins never do.
//
// The worker only relays what the server sends. Session state is not kept
// here: a window that joins a stream already open fetches its own snapshot.

type StreamRequest =
  | { key: string; portId: string; type: 'stream:subscribe'; url: string }
  | { key: string; type: 'stream:unsubscribe' }
  | { key: string; type: 'stream:restart' }

type StreamEvent =
  // streamId: the stream's own id on the server; windows name it when they
  // report in, so the server can close them if the stream closes for good.
  // live: the stream has delivered since it opened (told to a window that
  // joins it then, which would otherwise wait for the next message).
  | { key: string; live?: boolean; streamId: string; type: 'stream:open' }
  | { closed: boolean; key: string; type: 'stream:error' }
  | { data: string; key: string; type: 'stream:message' }
  // This browser has no event streams in workers: the window opens its own.
  | { key: string; type: 'stream:unsupported' }

type SharedWorkerConnectEvent = MessageEvent & {
  ports: MessagePort[]
}

type SharedStream = {
  connected: boolean
  // A message has arrived since the stream last opened.
  delivered: boolean
  lastEventAt: number
  ports: Set<MessagePort>
  retryTimer?: ReturnType<typeof setTimeout>
  source: EventSource | null
  streamId: string
  url: string
}

const RETRY_MS = 2000
// Matches the windows' own silence check (sessionClient.ts).
const SILENCE_MS = 12_000

const workerScope = globalThis as unknown as {
  navigator: Navigator
  onconnect: ((event: SharedWorkerConnectEvent) => void) | null
}

const streams = new Map<string, SharedStream>()

function post(port: MessagePort, message: StreamEvent) {
  try {
    port.postMessage(message)
  } catch {
    dropPort(port)
  }
}

function broadcast(key: string, message: StreamEvent) {
  streams.get(key)?.ports.forEach((port) => post(port, message))
}

function connect(key: string) {
  const stream = streams.get(key)

  if (!stream) {
    return
  }

  stream.source?.close()
  clearTimeout(stream.retryTimer)
  stream.connected = false
  stream.delivered = false
  stream.lastEventAt = Date.now()

  const url = new URL(stream.url)

  url.searchParams.set('sourceId', stream.streamId)

  const source = new EventSource(url.toString())

  stream.source = source
  source.onopen = () => {
    stream.connected = true
    stream.lastEventAt = Date.now()
    broadcast(key, { key, streamId: stream.streamId, type: 'stream:open' })
  }
  source.onmessage = (event: MessageEvent<string>) => {
    stream.connected = true
    stream.delivered = true
    stream.lastEventAt = Date.now()
    broadcast(key, { data: event.data, key, type: 'stream:message' })
  }
  source.onerror = () => {
    stream.connected = false
    stream.delivered = false

    const closed = source.readyState === EventSource.CLOSED

    broadcast(key, { closed, key, type: 'stream:error' })

    // The browser gives up after an error response (for example while the
    // server restarts): try again while any window still listens.
    if (closed && streams.get(key) === stream) {
      source.close()
      stream.source = null
      stream.retryTimer = setTimeout(() => connect(key), RETRY_MS)
    }
  }
}

function unsubscribe(port: MessagePort, key: string) {
  const stream = streams.get(key)

  if (!stream) {
    return
  }

  stream.ports.delete(port)

  if (stream.ports.size === 0) {
    clearTimeout(stream.retryTimer)
    stream.source?.close()
    streams.delete(key)
  }
}

function dropPort(port: MessagePort) {
  Array.from(streams.keys()).forEach((key) => unsubscribe(port, key))
}

// A window holds a lock named for its port for as long as it lives; the
// worker's request for the same lock is granted when the window is gone
// (closed, reloaded or navigated away), so its stream share is released.
function watchPort(port: MessagePort, portId: string) {
  const locks = workerScope.navigator?.locks

  if (!locks) {
    return
  }

  void locks.request(`occ-stream-port-${portId}`, () => {
    dropPort(port)
  })
}

workerScope.onconnect = (event: SharedWorkerConnectEvent) => {
  const port = event.ports[0]

  if (!port) {
    return
  }

  let watched = false

  port.onmessage = (messageEvent: MessageEvent<StreamRequest>) => {
    const message = messageEvent.data

    if (message.type === 'stream:subscribe') {
      if (typeof EventSource === 'undefined' || !workerScope.navigator?.locks) {
        post(port, { key: message.key, type: 'stream:unsupported' })
        return
      }

      if (!watched) {
        watched = true
        watchPort(port, message.portId)
      }

      const existing = streams.get(message.key)

      if (existing) {
        existing.ports.add(port)

        if (existing.connected) {
          post(port, { key: message.key, live: existing.delivered, streamId: existing.streamId, type: 'stream:open' })
        }

        return
      }

      streams.set(message.key, {
        connected: false,
        delivered: false,
        lastEventAt: Date.now(),
        ports: new Set([port]),
        source: null,
        streamId: `shared-${crypto.randomUUID()}`,
        url: message.url,
      })
      connect(message.key)
    } else if (message.type === 'stream:unsubscribe') {
      unsubscribe(port, message.key)
    } else if (message.type === 'stream:restart') {
      const stream = streams.get(message.key)

      // Several windows may notice the same silence: reconnect once.
      if (stream && Date.now() - stream.lastEventAt > SILENCE_MS) {
        connect(message.key)
      }
    }
  }

  port.start()
}

export { }
