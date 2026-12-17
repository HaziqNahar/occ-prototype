import { useCallback, useEffect, useRef, useState } from 'react'
import { createCommandDelivery } from './commandDelivery'
import type { CommandDelivery } from './commandDelivery'
import type { CommandOutcome } from './commandResult'
import { applySessionCommand } from './session-commands/applySessionCommand'
import type { SessionSnapshotMessage, SessionUpdateMessage } from './session-commands/protocol'
import { applySessionDelta } from './session-commands/sessionDelta'
import { createSimulationSender } from './session-commands/simPatch'
import type { SimulationDelivery } from './session-commands/simPatch'
import type { SessionActor, SessionCommand } from './session-commands/types'
import { getDisplayedSession, prunePendingCommands } from './pendingCommands'
import type { PendingCommand } from './pendingCommands'
import { serverNowMs } from './serverTime'
import { getOccBackendBaseUrl } from './backendClient'
import { createSessionClient, createSourceId } from './sessionClient'
import type { MonitorLaunchRequest, OccSessionClient, ScreenRegistration } from './sessionClient'
import { getLessonIdentity } from './runWindows'
import { createInitialSession } from './sessionState'
import type { OccSessionState } from './types'

// React hook for one window's view of the training session. The server owns the
// session: this window sends commands and shows the server's state, with its own
// not-yet-confirmed commands applied on top so the screen responds at once.
//
// Commands go through commandDelivery.ts: each carries the lesson and run the
// screen showed and its own id, so the server refuses one meant for an
// earlier lesson (OCC-06) and applies one id once (R6); a command without an
// answer in time is settled with the server by its id, never sent twice (R5).

export { NOT_SAVED_REASON } from './pendingCommands'

export type { CommandOutcome } from './commandResult'

export type DispatchSessionCommand = (command: SessionCommand) => Promise<CommandOutcome>

// Runs the timetable traffic against the current session and sends what moved.
export type SimulateSession = (updater: (current: OccSessionState) => OccSessionState) => SimulationDelivery

type ServerState = {
  session: OccSessionState
  sessionId: string | null
  version: number
}

// How long a simulation offer waits for this window's first snapshot.
const FIRST_SNAPSHOT_WAIT_MS = 10_000

function createSignal() {
  let resolve!: () => void
  const promise = new Promise<void>((done) => {
    resolve = done
  })

  return { promise, resolve }
}

// The promise's value, or null once `ms` has passed.
async function within<T>(promise: Promise<T>, ms: number): Promise<T | null> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), ms)
  })

  try {
    return await Promise.race([promise, timeout])
  } finally {
    clearTimeout(timer)
  }
}

// token: this browser's sign-in; without one (and with a backend) nothing is sent.
// sessionRef: the exercise to show, or null to follow the signed-in person.
export function useOccSession(
  getActor: () => SessionActor,
  token: string | null,
  onSignedOut?: () => void,
  sessionRef: string | null = null,
) {
  const [session, setSession] = useState<OccSessionState>(createInitialSession)
  // Until the server's first snapshot arrives this is a placeholder session
  // (its code is not the real one): the monitors and the console show
  // CONNECTING_TEXT (monitorLock.ts) instead, so nothing is read or done on
  // it (a command made on it names no real lesson and is refused). Without a
  // server it is the session.
  const [backendEnabled] = useState(() => getOccBackendBaseUrl() !== null)
  const [synced, setSynced] = useState(!backendEnabled)
  // The server answered that it has no session for this page (its reason).
  const [unavailable, setUnavailable] = useState<string | null>(null)
  // The link to the server is lost (a failed send, a closed or silent stream).
  const [linkLost, setLinkLost] = useState(false)
  // No event stream delivers on this computer: the window asks the server for
  // the session instead (sessionClient.ts) and says so.
  const [slowLink, setSlowLink] = useState(false)
  const [sourceId] = useState(createSourceId)
  const [firstSnapshot] = useState(createSignal)
  const serverRef = useRef<ServerState>({ session, sessionId: null, version: 0 })
  const syncedRef = useRef(!backendEnabled)
  const pendingRef = useRef<PendingCommand[]>([])
  const displayRef = useRef(session)
  const clientRef = useRef<OccSessionClient | null>(null)
  // The last client, kept after it closes: a page that leaves a monitor drops
  // its session connection first and still says that its monitor closed.
  const lastClientRef = useRef<OccSessionClient | null>(null)
  // The lesson and run the server state shows, to report the window again
  // when it changes.
  const shownLessonRef = useRef<string | null>(null)
  const getActorRef = useRef(getActor)
  const monitorLaunchSubscribersRef = useRef(new Set<(request: MonitorLaunchRequest) => void>())
  const onSignedOutRef = useRef(onSignedOut)

  useEffect(() => {
    onSignedOutRef.current = onSignedOut
  }, [onSignedOut])

  useEffect(() => {
    getActorRef.current = getActor
  }, [getActor])

  const render = useCallback(() => {
    const server = serverRef.current

    // Confirmed commands are already in the server state.
    pendingRef.current = prunePendingCommands(pendingRef.current, server.version)

    const display = getDisplayedSession(server.session, pendingRef.current)

    displayRef.current = display
    setSession(display)

    // A new lesson or run: this window reports in again at once, so a Line
    // Map's offer to run the trains names the lesson it now shows.
    const lesson = getLessonIdentity(server.session)
    const shown = `${lesson.lessonKey}#${lesson.runId}`

    if (syncedRef.current && shownLessonRef.current !== shown) {
      shownLessonRef.current = shown
      clientRef.current?.reportScreenAgain()
    }
  }, [])

  const applySnapshot = useCallback((message: SessionSnapshotMessage) => {
    const server = serverRef.current

    if (message.sessionId === server.sessionId && message.version < server.version) {
      return
    }

    if (message.sessionId !== server.sessionId) {
      pendingRef.current = []
    }

    serverRef.current = { session: message.session, sessionId: message.sessionId, version: message.version }
    syncedRef.current = true
    setSynced(true)
    setUnavailable(null)
    firstSnapshot.resolve()
    render()
  }, [firstSnapshot, render])

  const applyUpdate = useCallback((message: SessionUpdateMessage) => {
    const server = serverRef.current

    if (message.sessionId !== server.sessionId || message.baseVersion > server.version) {
      // Missed a change (or another session): fetch the whole session once.
      void clientRef.current?.fetchSnapshot().catch(() => undefined)
      return
    }

    if (message.version <= server.version) {
      return
    }

    serverRef.current = {
      session: applySessionDelta(server.session, message.delta),
      sessionId: server.sessionId,
      version: message.version,
    }
    render()
  }, [render])

  useEffect(() => {
    if (!token) {
      return undefined
    }

    clientRef.current = createSessionClient({
      // Only once the window shows the server's session: before that it would
      // name a placeholder lesson.
      getLessonIdentity: () => (syncedRef.current ? getLessonIdentity(serverRef.current.session) : null),
      onLinkChange: (connected) => setLinkLost(!connected),
      onMonitorLaunchRequest: (request) => {
        monitorLaunchSubscribersRef.current.forEach((subscriber) => subscriber(request))
      },
      onSignedOut: () => onSignedOutRef.current?.(),
      onSessionUnavailable: setUnavailable,
      onSlowLinkChange: setSlowLink,
      onSnapshot: applySnapshot,
      onUpdate: applyUpdate,
      sessionRef,
      sourceId,
      token,
    })
    lastClientRef.current = clientRef.current

    return () => {
      clientRef.current?.close()
      clientRef.current = null
      setSlowLink(false)
    }
  }, [applySnapshot, applyUpdate, sessionRef, sourceId, token])

  // Without a backend (or when it cannot be reached) commands apply in this window only.
  const applyLocally = useCallback((command: SessionCommand, actor: SessionActor): CommandOutcome => {
    const server = serverRef.current
    const result = applySessionCommand(server.session, command, { actor })

    serverRef.current = { ...server, session: result.session }
    render()

    return { accepted: result.accepted, reason: result.reason ?? null }
  }, [render])

  // How this window delivers its commands, made on the first command.
  const deliveryRef = useRef<CommandDelivery | null>(null)

  const getDelivery = useCallback(() => deliveryRef.current ?? (deliveryRef.current = createCommandDelivery({
    addPending: (pending) => {
      pendingRef.current = [...pendingRef.current, pending]

      if (pending.predicted) {
        render()
      }
    },
    applySnapshot,
    applyUpdate,
    getClient: () => clientRef.current,
    getDisplay: () => displayRef.current,
    getServer: () => serverRef.current,
    now: serverNowMs,
    onSignedOut: () => onSignedOutRef.current?.(),
    refresh: render,
    removePending: (pending) => {
      pendingRef.current = pendingRef.current.filter((item) => item !== pending)
      render()
    },
  })), [applySnapshot, applyUpdate, render])

  const dispatch = useCallback<DispatchSessionCommand>(async (command) => {
    const actor = getActorRef.current()

    if (!backendEnabled) {
      return applyLocally(command, actor)
    }

    return getDelivery().send(command, actor)
  }, [applyLocally, backendEnabled, getDelivery])

  // Only the session's simulation owner runs the timetable traffic.
  const isSimulationOwner = !backendEnabled || session.sessionMeta.simulationOwner?.sourceId === sourceId

  // Train movement: one patch on its way at a time; every move made
  // meanwhile goes in the next one, in order (simPatch.ts).
  const dispatchRef = useRef(dispatch)

  useEffect(() => {
    dispatchRef.current = dispatch
  }, [dispatch])

  const senderRef = useRef<SimulateSession | null>(null)

  const simulate = useCallback<SimulateSession>((updater) => {
    senderRef.current ??= createSimulationSender({
      getDisplay: () => displayRef.current,
      isOwner: () => !backendEnabled || serverRef.current.session.sessionMeta.simulationOwner?.sourceId === sourceId,
      send: (patch) => dispatchRef.current({ patch, type: 'SIM_UPDATE' }),
    })
    return senderRef.current(updater)
  }, [backendEnabled, sourceId])

  // Offers to run the traffic for the lesson this window shows, once it shows
  // the server's session. A window found behind catches up and offers again.
  const claimSimulation = useCallback(async (label: string) => {
    if (!backendEnabled) {
      return true
    }

    await within(firstSnapshot.promise, FIRST_SNAPSHOT_WAIT_MS)

    const client = clientRef.current

    if (!client || !syncedRef.current) {
      return false
    }

    const offer = () => client.claimSimulation(label, getLessonIdentity(serverRef.current.session))
      .catch(() => ({ error: undefined, owner: false }))
    const answer = await offer()

    if (answer.error === 'stale_lesson') {
      await client.fetchSnapshot().catch(() => undefined)

      return (await offer()).owner
    }

    return answer.owner
  }, [backendEnabled, firstSnapshot])

  const requestMonitorPeerLaunch = useCallback(() => (
    clientRef.current?.requestMonitorPeerLaunch(serverRef.current.sessionId ?? undefined) ?? ''
  ), [])

  const registerScreen = useCallback((screen: ScreenRegistration) => {
    clientRef.current?.registerScreen(screen)
  }, [])

  // This window closed or left its monitor page.
  const closeScreen = useCallback(async () => {
    await (clientRef.current ?? lastClientRef.current)?.closeScreen()
  }, [])

  const subscribeMonitorLaunch = useCallback((subscriber: (request: MonitorLaunchRequest) => void) => {
    monitorLaunchSubscribersRef.current.add(subscriber)

    return () => {
      monitorLaunchSubscribersRef.current.delete(subscriber)
    }
  }, [])

  return {
    claimSimulation,
    closeScreen,
    dispatch,
    isSimulationOwner,
    linkLost: backendEnabled && linkLost,
    slowLink: backendEnabled && slowLink,
    synced,
    unavailable,
    registerScreen,
    requestMonitorPeerLaunch,
    session,
    simulate,
    subscribeMonitorLaunch,
  }
}
