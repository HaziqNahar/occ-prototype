import { buildOccApiUrl, getOccBackendBaseUrl } from './backendClient'
import { shouldResyncServerClock, syncServerClock } from './serverClock'
import { serverNowMs } from './serverTime'
import type { LessonIdentity } from './runWindows'
import type {
  SessionCommandRequest,
  SessionCommandResponse,
  SessionSnapshotMessage,
  SessionUpdateMessage,
  SettleCommandResponse,
  StaleSessionResponse,
} from './session-commands/protocol'
import type {
  AppRoute,
  MonitorLaunchTransport,
  SessionMonitorLaunch,
  SessionScreenRole,
  SessionTransportHealth,
  SessionTransportSnapshot,
} from './types'

// The browser's connection to the server: commands go up, the session's
// snapshot and deltas come back down an event stream. Windows of one browser
// profile showing the same exercise share one stream through a SharedWorker
// (sessionStreamWorker.ts, OCC-20); a browser without it opens one per window.
// Monitor launches also travel over a SharedWorker and BroadcastChannel so the
// three windows on one PC can open each other without the backend.

const OCC_MONITOR_CHANNEL = 'sbs-occ-monitor-launch'
const EVENTS_RETRY_MS = 2000
// The server sends a heartbeat every 5 s; 12 s without any message (two
// missed beats) means the link is lost even if the browser has not noticed.
export const EVENTS_SILENCE_MS = 12_000

type MonitorLaunchPayload = SessionMonitorLaunch & {
  type: 'monitor-launch:request'
}

export type MonitorLaunchRequest = MonitorLaunchPayload & {
  transport: MonitorLaunchTransport
}

type ServerMessage =
  | SessionSnapshotMessage
  | SessionUpdateMessage
  | { serverNow?: number; type: 'heartbeat' }
  | (MonitorLaunchPayload & { transport?: MonitorLaunchTransport })

export type ScreenRegistration = {
  label: string
  role: SessionScreenRole
  route: AppRoute
  // Line Map windows offer to run the train simulation.
  wantsSimulation?: boolean
}

// What a command's request came back with. `refused`: the server turned the
// request down before looking at the command (a bad request, another
// trainee's exercise); it changed nothing.
export type CommandSendResult =
  | { refused?: undefined; response: SessionCommandResponse; signedOut?: undefined; stale?: undefined }
  | { refused?: undefined; signedOut?: undefined; snapshot: StaleSessionResponse; stale: true }
  | { refused?: undefined; signedOut: true; stale?: undefined }
  | { reason: string; refused: true; signedOut?: undefined; stale?: undefined }

export type CommandSettleResult =
  | { response: SettleCommandResponse; signedOut?: undefined }
  | { response?: undefined; signedOut: true }

export type SimulationClaimResult = {
  // Why it was refused without a look: the window showed an earlier lesson
  // (stale_lesson) or is from an older build (outdated_client).
  error?: 'outdated_client' | 'stale_lesson'
  owner: boolean
}

type SessionClientOptions = {
  // The lesson and run this window shows now (runWindows.ts), sent with each
  // offer to run the train simulation; null before the first snapshot.
  getLessonIdentity?: () => LessonIdentity | null
  // The link to the server: true once the event stream delivers, false when
  // it closes, a send fails, or it falls silent.
  onLinkChange?: (connected: boolean) => void
  onMonitorLaunchRequest?: (request: MonitorLaunchRequest) => void
  onSnapshot: (message: SessionSnapshotMessage) => void
  // The server answered that it has no session for this window to show.
  onSessionUnavailable?: (message: string) => void
  onUpdate: (message: SessionUpdateMessage) => void
  // The exercise to show (session id or code); null follows the signed-in
  // person: a trainee's own exercise, otherwise Exercise 1.
  sessionRef?: string | null
  // The server stopped accepting this sign-in.
  onSignedOut?: () => void
  // This window's id; the server names the simulation owner by it.
  sourceId: string
  token: string
}

export type OccSessionClient = ReturnType<typeof createSessionClient>

export function createSourceId() {
  if ('crypto' in window && typeof window.crypto.randomUUID === 'function') {
    return window.crypto.randomUUID()
  }

  return `${Date.now()}-${Math.random().toString(16).slice(2)}`
}

function isMonitorLaunchMessage(message: { type?: string }): message is MonitorLaunchPayload {
  return message.type === 'monitor-launch:request'
}

type SharedStreamEvent =
  | { key: string; streamId: string; type: 'stream:open' }
  | { closed: boolean; key: string; type: 'stream:error' }
  | { data: string; key: string; type: 'stream:message' }
  | { key: string; type: 'stream:unsupported' }

function canShareStream() {
  return typeof window !== 'undefined' && 'SharedWorker' in window && Boolean(window.navigator.locks)
}

export function createSessionClient({ getLessonIdentity, onLinkChange, onMonitorLaunchRequest, onSessionUnavailable, onSignedOut, onSnapshot, onUpdate, sessionRef = null, sourceId, token }: SessionClientOptions) {
  const backendBaseUrl = getOccBackendBaseUrl()
  const requestedSession = sessionRef
  let channel: BroadcastChannel | null = null
  let eventSource: EventSource | null = null
  // Shared mode: this window's port to the stream worker, and the lock that
  // tells the worker this window is still alive.
  let streamPort: MessagePort | null = null
  let streamKey = ''
  let releaseStreamLock: (() => void) | null = null
  let shareStream = canShareStream()
  // The shared stream's id on the server (worker-made, "shared-..."), and the
  // last screen this window reported, to report again once that id is known.
  let sharedStreamId: string | null = null
  let lastScreen: ScreenRegistration | null = null
  let backendSse: SessionTransportHealth = backendBaseUrl === null ? 'UNAVAILABLE' : 'AVAILABLE'
  let broadcastChannel: SessionTransportHealth = 'UNAVAILABLE'
  let sharedWorker: SessionTransportHealth = 'UNAVAILABLE'
  let lastMonitorLaunchTransport: MonitorLaunchTransport | undefined
  let worker: SharedWorker | null = null
  let closed = false
  let reconnectTimer: number | undefined
  let lastEventAt = Date.now()
  let linkConnected: boolean | null = null

  const setLink = (connected: boolean) => {
    if (linkConnected !== connected) {
      linkConnected = connected
      onLinkChange?.(connected)
    }
  }

  const apiUrl = (path: string, withSession = true) => {
    const url = new URL(buildOccApiUrl(backendBaseUrl ?? '', path), window.location.href)

    if (withSession && requestedSession) {
      url.searchParams.set('session', requestedSession)
    }

    return url.toString()
  }

  const authHeader = { authorization: `Bearer ${token}` }

  const checkSignedIn = (response: Response) => {
    if (response.status === 401) {
      onSignedOut?.()
    }

    return response
  }

  const postJson = (path: string, body: unknown) => fetch(apiUrl(path), {
    body: JSON.stringify(body),
    headers: { ...authHeader, 'content-type': 'application/json' },
    method: 'POST',
  }).then(checkSignedIn)

  const acceptMonitorLaunchRequest = (message: MonitorLaunchPayload, transport: MonitorLaunchTransport) => {
    lastMonitorLaunchTransport = transport
    onMonitorLaunchRequest?.({ ...message, transport })
  }

  const getTransportSnapshot = (): SessionTransportSnapshot => ({
    backendSse,
    broadcastChannel,
    lastMonitorLaunchTransport,
    lastSessionTransport: 'backend',
    reportedAt: new Date().toISOString(),
    sharedWorker,
    sourceId,
    storage: 'UNAVAILABLE',
  })

  // Sets this window's clock by the server's (serverClock.ts).
  const syncClock = () => syncServerClock(async () => {
    const response = await fetch(apiUrl('/api/time', false), { headers: { accept: 'application/json' } })

    if (!response.ok) {
      throw new Error('No server time.')
    }

    return Number((await response.json() as { serverNow: unknown }).serverNow)
  })
  // Set again when a message's server time disagrees with ours (serverClock.ts),
  // at most every 10 s.
  let lastResyncAt = 0
  const checkClock = (stampedServerNow: number | undefined) => {
    const local = performance.now()

    if (local - lastResyncAt > 10_000 && shouldResyncServerClock(serverNowMs(), stampedServerNow)) {
      lastResyncAt = local
      void syncClock()
    }
  }

  const requestSnapshot = async () => {
    const response = checkSignedIn(await fetch(apiUrl('/api/session'), { headers: { ...authHeader, accept: 'application/json' } }))

    if (response.ok) {
      onSnapshot(await response.json() as SessionSnapshotMessage)
      return
    }

    // The server has no session for this window to show (none yet, not
    // this code, another trainee's): its reason.
    if (response.status === 403 || response.status === 404) {
      const answer = await response.json().catch(() => ({})) as { message?: unknown }

      if (typeof answer.message === 'string') {
        onSessionUnavailable?.(answer.message)
      }
    }
  }

  // One snapshot request at a time. Until its first snapshot a window asks
  // for one on every change it hears of; asked again while one is on its
  // way, it asks once more after that one, not once per change. The windows
  // of one browser share its few connections to the server, so a burst of
  // these held up the other windows' pages and sign-in (OCC-20).
  let snapshotRequest: Promise<void> | null = null
  let snapshotAgain = false

  const fetchSnapshot = (): Promise<void> => {
    if (backendBaseUrl === null) {
      return Promise.resolve()
    }

    if (snapshotRequest) {
      snapshotAgain = true
      return snapshotRequest
    }

    const run = async () => {
      try {
        do {
          snapshotAgain = false
          await requestSnapshot()
        } while (snapshotAgain && !closed)
      } finally {
        snapshotRequest = null
      }
    }

    snapshotRequest = run()
    return snapshotRequest
  }

  const reportScreen = (screen: ScreenRegistration) => {
    if (backendBaseUrl === null) {
      return
    }

    const streamId = shareStream && sharedStreamId ? { streamId: sharedStreamId } : {}
    const identity = getLessonIdentity?.() ?? null

    void postJson('/api/session/screens', { ...screen, ...streamId, ...(identity ?? {}), sourceId, transport: getTransportSnapshot() }).catch(() => {
      // Presence is informational; the next heartbeat retries.
    })
  }

  const handleServerMessage = (data: string) => {
    const payload = JSON.parse(data) as ServerMessage

    lastEventAt = Date.now()
    setLink(true)

    if ('serverNow' in payload) {
      checkClock(payload.serverNow)
    }

    if (isMonitorLaunchMessage(payload)) {
      acceptMonitorLaunchRequest(payload, 'backend')
    } else if (payload.type === 'session:snapshot') {
      onSnapshot(payload)
    } else if (payload.type === 'session:update') {
      onUpdate(payload)
    }
  }

  const connectEvents = () => {
    if (backendBaseUrl === null || !('EventSource' in window)) {
      backendSse = 'UNAVAILABLE'
      return
    }

    if (shareStream) {
      connectSharedEvents()
      return
    }

    connectDirectEvents()
  }

  // Joins this profile's stream for the exercise (OCC-20).
  const connectSharedEvents = () => {
    const eventUrl = new URL(apiUrl('/api/session/events'))

    // EventSource cannot send headers, so the stream takes the token in its address.
    eventUrl.searchParams.set('token', token)
    // The worker adds the stream's own id; this window's id is not in it.
    streamKey = eventUrl.toString()

    const streamUrl = streamKey
    const portId = createSourceId()
    let port: MessagePort

    try {
      const streamWorker = new SharedWorker(new URL('./sessionStreamWorker.ts', import.meta.url), {
        name: 'sbs-occ-session-stream',
        type: 'module',
      })

      streamWorker.onerror = () => fallBackToDirect()
      port = streamWorker.port
    } catch {
      fallBackToDirect()
      return
    }

    streamPort = port
    lastEventAt = Date.now()
    port.onmessage = (event: MessageEvent<SharedStreamEvent>) => {
      const message = event.data

      if (closed || message.key !== streamKey) {
        return
      }

      if (message.type === 'stream:unsupported') {
        fallBackToDirect()
      } else if (message.type === 'stream:open') {
        backendSse = 'CONNECTED'
        lastEventAt = Date.now()

        // The server closes this window if its stream closes for good (the
        // browser closed or crashed): tell it which stream carries it.
        if (sharedStreamId !== message.streamId) {
          sharedStreamId = message.streamId

          if (lastScreen) {
            reportScreen(lastScreen)
          }
        }

        void syncClock()
        // A stream already open sent its snapshot before this window joined.
        void fetchSnapshot().catch(() => undefined)
      } else if (message.type === 'stream:message') {
        handleServerMessage(message.data)
      } else {
        setLink(false)
        backendSse = message.closed ? 'ERROR' : 'AVAILABLE'
      }
    }
    port.start()

    // The lock lives as long as this window; the worker waits on it to drop
    // the window's share when the window closes without saying so.
    void window.navigator.locks.request(`occ-stream-port-${portId}`, () => new Promise<void>((resolve) => {
      releaseStreamLock = resolve

      if (closed || streamPort !== port) {
        resolve()
        return
      }

      port.postMessage({ key: streamKey, portId, type: 'stream:subscribe', url: streamUrl })
    }))
  }

  const leaveSharedStream = () => {
    if (streamPort) {
      streamPort.postMessage({ key: streamKey, type: 'stream:unsubscribe' })
      streamPort.close()
      streamPort = null
    }

    releaseStreamLock?.()
    releaseStreamLock = null
  }

  // The worker could not start or cannot hold streams: this window opens its own.
  const fallBackToDirect = () => {
    if (!shareStream) {
      return
    }

    shareStream = false
    leaveSharedStream()

    if (!closed) {
      connectDirectEvents()
    }
  }

  const connectDirectEvents = () => {
    try {
      const eventUrl = new URL(apiUrl('/api/session/events'))

      eventUrl.searchParams.set('sourceId', sourceId)
      // EventSource cannot send headers, so the stream takes the token in its address.
      eventUrl.searchParams.set('token', token)
      eventSource = new EventSource(eventUrl.toString())
      lastEventAt = Date.now()
      eventSource.onopen = () => {
        backendSse = 'CONNECTED'
        // The clock is set again on every (re)connect.
        void syncClock()
      }
      eventSource.onerror = () => {
        setLink(false)

        if (eventSource?.readyState !== EventSource.CLOSED) {
          backendSse = 'AVAILABLE'
          return
        }

        // The browser gives up after an error response (for example while the
        // backend restarts behind the dev proxy), so try again ourselves.
        backendSse = 'ERROR'
        eventSource.close()

        if (!closed) {
          reconnectTimer = window.setTimeout(connectDirectEvents, EVENTS_RETRY_MS)
        }
      }
      // Every (re)connect starts with a snapshot, so a missed delta is recovered.
      eventSource.onmessage = (event: MessageEvent<string>) => handleServerMessage(event.data)
    } catch {
      backendSse = 'ERROR'
      eventSource = null
    }
  }

  const connectSharedWorker = () => {
    if (!('SharedWorker' in window)) {
      return
    }

    try {
      worker = new SharedWorker(new URL('./sessionSharedWorker.ts', import.meta.url), {
        name: 'sbs-occ-monitor-worker',
        type: 'module',
      })
      sharedWorker = 'CONNECTED'
      worker.port.onmessage = (event: MessageEvent<MonitorLaunchPayload>) => {
        if (isMonitorLaunchMessage(event.data)) {
          acceptMonitorLaunchRequest(event.data, 'shared-worker')
        }
      }
      worker.port.start()
    } catch {
      sharedWorker = 'ERROR'
      worker = null
    }
  }

  const connectBroadcastChannel = () => {
    if (!('BroadcastChannel' in window)) {
      return
    }

    channel = new BroadcastChannel(OCC_MONITOR_CHANNEL)
    broadcastChannel = 'CONNECTED'
    channel.onmessage = (event: MessageEvent<MonitorLaunchPayload>) => {
      if (isMonitorLaunchMessage(event.data)) {
        acceptMonitorLaunchRequest(event.data, 'broadcast-channel')
      }
    }
  }

  connectEvents()
  connectSharedWorker()
  connectBroadcastChannel()

  const watchdog = window.setInterval(() => {
    if (closed || Date.now() - lastEventAt <= EVENTS_SILENCE_MS) {
      return
    }

    if (streamPort) {
      setLink(false)
      backendSse = 'ERROR'
      // The worker reconnects the shared stream once for all its windows.
      streamPort.postMessage({ key: streamKey, type: 'stream:restart' })
      lastEventAt = Date.now()
    } else if (eventSource) {
      setLink(false)
      backendSse = 'ERROR'
      eventSource.close()
      window.clearTimeout(reconnectTimer)
      connectDirectEvents()
    }
  }, 1000)

  return {
    close: () => {
      closed = true
      window.clearTimeout(reconnectTimer)
      window.clearInterval(watchdog)
      eventSource?.close()
      leaveSharedStream()
      worker?.port.close()
      channel?.close()
    },
    enabled: backendBaseUrl !== null,
    fetchSnapshot,
    // Throws when the backend cannot be reached.
    sendCommand: async (request: Omit<SessionCommandRequest, 'sourceId'>): Promise<CommandSendResult> => {
      const response = await postJson('/api/session/commands', { ...request, sourceId }).catch((error: unknown) => {
        setLink(false)
        throw error
      })

      if (response.status === 409) {
        return { snapshot: await response.json() as StaleSessionResponse, stale: true }
      }

      if (response.status === 401) {
        return { signedOut: true }
      }

      // Turned down before it was looked at: nothing changed.
      if (response.status >= 400 && response.status < 500) {
        const answer = await response.json().catch(() => ({})) as { message?: unknown }

        return { reason: typeof answer.message === 'string' ? answer.message : `Refused (${response.status}).`, refused: true }
      }

      // A server error or no answer: it may or may not have taken effect.
      if (!response.ok) {
        throw new Error(`Backend command failed (${response.status}).`)
      }

      return { response: await response.json() as SessionCommandResponse }
    },
    // What became of a command whose answer did not arrive (R5). Throws when
    // the backend cannot be reached.
    settleCommand: async (commandId: string): Promise<CommandSettleResult> => {
      const response = await postJson('/api/session/commands/settle', { commandId }).catch((error: unknown) => {
        setLink(false)
        throw error
      })

      if (response.status === 401) {
        return { signedOut: true }
      }

      if (!response.ok) {
        throw new Error(`Backend settle failed (${response.status}).`)
      }

      return { response: await response.json() as SettleCommandResponse }
    },
    // This window closed or left its monitor page: the server marks it closed
    // at once (and frees the trains if it ran them). Sent so that it still
    // goes out while the page unloads.
    closeScreen: async (): Promise<void> => {
      if (backendBaseUrl === null) {
        return
      }

      await fetch(apiUrl('/api/session/screens/closed'), {
        body: JSON.stringify({ sourceId }),
        headers: { ...authHeader, 'content-type': 'application/json' },
        keepalive: true,
        method: 'POST',
      }).then(() => undefined, () => {
        // The heartbeat lapses instead; the console shows it closed within 45 s.
      })
    },
    // Presence: the console shows which monitors are open.
    registerScreen: (screen: ScreenRegistration) => {
      lastScreen = screen
      reportScreen(screen)
    },
    // The window shows another lesson or run: it reports in again at once, so
    // a Line Map's offer to run the trains names the lesson it now shows.
    reportScreenAgain: () => {
      if (lastScreen) {
        reportScreen(lastScreen)
      }
    },
    // Offers to run the session's timetable traffic for the lesson this window
    // shows (identity); the server chooses.
    claimSimulation: async (label: string, identity: LessonIdentity): Promise<SimulationClaimResult> => {
      if (backendBaseUrl === null) {
        return { owner: true }
      }

      const response = await postJson('/api/session/simulation', { label, ...identity, sourceId })

      if (!response.ok) {
        return { owner: false }
      }

      const answer = await response.json() as SimulationClaimResult

      return { ...(answer.error ? { error: answer.error } : {}), owner: answer.owner === true }
    },
    // Monitor 02 asks for Monitor 01 and 03 over every available path; the
    // receiver de-duplicates by launchId.
    requestMonitorPeerLaunch: (sessionId?: string) => {
      const message: MonitorLaunchPayload = {
        launchId: `${Date.now()}-${Math.random().toString(16).slice(2)}`,
        originRoute: '/screen/line-map',
        requestedAt: Date.now(),
        sessionId,
        sourceId,
        targets: ['/screen/alarms', '/screen/timetable'],
        type: 'monitor-launch:request',
      }

      if (backendBaseUrl !== null) {
        void postJson('/api/session/monitor-launches', message).catch(() => {
          // Worker and BroadcastChannel still carry the launch on this PC.
        })
      }

      lastMonitorLaunchTransport = worker ? 'shared-worker' : channel ? 'broadcast-channel' : backendBaseUrl !== null ? 'backend' : undefined
      worker?.port.postMessage(message)
      channel?.postMessage({ ...message, transport: 'broadcast-channel' })

      return backendBaseUrl !== null || worker || channel ? message.launchId : ''
    },
    sourceId,
  }
}
