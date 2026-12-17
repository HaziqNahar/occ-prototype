import type { IncomingMessage, ServerResponse } from 'node:http'
import { serverNowMs } from '../src/serverTime'
import { AuthService } from './auth'
import { createBackup, listBackups } from './backup'
import { readAppBuild, SERVER_BUILD } from './buildInfo'
import type { OccDatabase } from './database'
import { getRunDetail, getTraineeProgress, listRuns } from './history'
import { toRunSummary } from '../src/history'
import { NOTES_MAX_LENGTH, NOTES_MESSAGES } from '../src/reportNotes'
import { createId, readJsonBody, RequestError, sendJson, setCorsHeaders } from './http'
import { getTransportEvents, recordTransportEvent } from './realtime'
import { SessionStore } from './sessionStore'
import type { ManagedSession } from './sessionStore'
import { serveStatic } from './static'
import type { PublicUser } from '../src/accounts'
import type { SessionActor, SessionCommand } from '../src/session-commands/types'
import type { SessionCommandResponse, SessionUpdateMessage } from '../src/session-commands/protocol'
import { checkLessonIdentity, OUTDATED_CLIENT_REASON } from '../src/session-commands/runGuards'
import type { LessonIdentity } from '../src/runWindows'
import type { CommandRecord } from './commandLedger'
import type {
  MonitorLaunchRoute,
  SessionMonitorLaunch,
  SessionScreenJoin,
  SessionScreenRole,
  SessionTransportSnapshot,
} from '../src/types'

const MONITOR_LAUNCH_ORIGIN = '/screen/line-map'
const MONITOR_LAUNCH_TARGETS = new Set<string>(['/screen/alarms', '/screen/timetable'])
const SCREEN_ROLES = new Set<string>(['ALARM', 'LINE_MAP', 'TIMETABLE', 'IOS', 'TRAINEE', 'LOBBY', 'REPORT'])

const optionalString = (value: unknown) => (typeof value === 'string' && value.trim() ? value : undefined)

function requireUser(user: PublicUser | null) {
  if (!user) {
    throw new RequestError('Sign in first.', 401)
  }

  return user
}

function requireTrainer(user: PublicUser | null) {
  if (requireUser(user).role !== 'trainer') {
    throw new RequestError('Only trainers can do that.', 403)
  }

  return user!
}

function requireAdmin(user: PublicUser | null) {
  if (!requireTrainer(user).admin) {
    throw new RequestError('Only an admin trainer can manage people.', 403)
  }

  return user!
}

// Commands act as the signed-in account; whatever a page claims is ignored.
function toActor(user: PublicUser): SessionActor {
  return { id: user.id, name: user.name, role: user.role }
}

// The sign-in token: an Authorization header, or ?token= for the event stream
// (EventSource cannot send headers).
function readToken(request: IncomingMessage, url: URL) {
  const header = request.headers.authorization

  return header?.startsWith('Bearer ') ? header.slice(7).trim() : url.searchParams.get('token')
}

const NO_SESSION_MESSAGE = 'No session yet. The trainer creates one on the Trainer Console.'

// What an account that must change its password may still call.
const PASSWORD_CHANGE_ROUTES = new Set([
  'GET /api/auth/status',
  'GET /api/auth/me',
  'GET /api/health',
  'GET /api/time',
  'POST /api/auth/login',
  'POST /api/auth/logout',
  'POST /api/auth/password',
])

// HTTP API for the OCC training sessions. Browsers send commands; the server
// applies them and streams the result. Everything but health and sign-in needs
// a signed-in account. See docs/production-plan.md, phases 2 and 4.
export function createRoutes(
  db: OccDatabase,
  store: SessionStore = new SessionStore(db),
  auth: AuthService = new AuthService(db),
) {
  // The exercise a screen shows when it names none: a trainee's own, otherwise
  // Exercise 1; null before the trainer has created a session.
  function followed(user: PublicUser | null): ManagedSession | null {
    return store.find(store.followedSessionId(user?.id ?? null)) ?? store.current() ?? null
  }

  // Until the trainer creates the first session there is nothing to act on.
  function requireSession(managed: ManagedSession | null): ManagedSession {
    if (!managed) {
      throw new RequestError(NO_SESSION_MESSAGE, 404)
    }

    return managed
  }

  // Requests name their exercise (session id or code), or get the followed one.
  // Trainees cannot reach the other trainee's exercise.
  function resolveSession(reference: string | null | undefined, user: PublicUser | null): ManagedSession | null {
    const managed = reference ? store.find(reference) ?? null : followed(user)

    if (managed && user?.role === 'trainee' && !store.isTraineeAllowed(managed, user.id)) {
      throw new RequestError('That is another trainee\'s exercise.', 403)
    }

    return managed
  }

  function buildTransportStatus(managed: ManagedSession) {
    const screens = Object.values(managed.session.sessionMeta.screens ?? {})
    const snapshots = screens.map((screen) => screen?.transport).filter((transport): transport is SessionTransportSnapshot => Boolean(transport))

    return {
      clients: store.realtime.clientCount,
      connectedChannelScreens: snapshots.filter((transport) => transport.broadcastChannel === 'CONNECTED').length,
      connectedSseScreens: snapshots.filter((transport) => transport.backendSse === 'CONNECTED').length,
      connectedWorkerScreens: snapshots.filter((transport) => transport.sharedWorker === 'CONNECTED').length,
      events: getTransportEvents(),
      lastMonitorLaunch: managed.session.sessionMeta.lastMonitorLaunch ?? null,
      screens,
      sessionCode: managed.session.sessionMeta.code,
      updatedAt: managed.session.updatedAt,
    }
  }

  function sendSnapshot(response: ServerResponse, managed: ManagedSession, statusCode = 200, extra: Record<string, unknown> = {}) {
    sendJson(response, statusCode, { ...extra, ...store.snapshot(managed), updatedAt: managed.session.updatedAt })
  }

  // The answer to a command, as the window reads it (protocol.ts).
  function toCommandResponse(commandId: string | undefined, record: CommandRecord, extra: { duplicate?: boolean; update?: SessionUpdateMessage | null } = {}): SessionCommandResponse {
    return {
      accepted: record.accepted,
      ...(commandId ? { commandId } : {}),
      ...(extra.duplicate ? { duplicate: true } : {}),
      ...(record.error ? { error: record.error } : {}),
      ok: true,
      reason: record.reason,
      sessionId: record.sessionId,
      update: extra.update ?? null,
      version: record.version,
    }
  }

  // A window's lesson and run (runWindows.ts), or null when it sent none.
  function readIdentity(body: Record<string, unknown>): LessonIdentity | null {
    const lessonKey = optionalString(body.lessonKey)
    const runId = optionalString(body.runId)

    return lessonKey && runId ? { lessonKey, runId } : null
  }

  // POST /api/session/commands. In order: a command id answered before gets
  // that answer again (R6); a request without its id, lesson and run comes
  // from an older page and is refused (it could act on another lesson); then
  // the session store checks the lesson, run and simulation owner before any
  // change (OCC-06).
  async function handleCommand(request: IncomingMessage, response: ServerResponse, user: PublicUser) {
    const body = await readJsonBody(request)
    const actor = toActor(user)
    const commandId = optionalString(body.commandId)
    const answered = store.findCommand(actor, commandId)

    if (answered) {
      sendJson(response, 200, toCommandResponse(commandId, answered, { duplicate: true }))
      return
    }

    if (!body.command || typeof body.command !== 'object' || Array.isArray(body.command)) {
      throw new RequestError('Expected a command object.')
    }

    const requestedSessionId = optionalString(body.sessionId)
    const managed = resolveSession(requestedSessionId, user)

    // A window still showing a session that was reset gets its current one instead.
    if (!managed) {
      sendSnapshot(response, requireSession(followed(user)), 409, { error: 'stale_session', message: 'That session has ended. Showing the current session.' })
      return
    }

    const command = body.command as SessionCommand
    const identity = readIdentity(body)
    const meta = { commandId, sourceId: optionalString(body.sourceId) }
    const outcome = commandId && identity
      ? store.applyCommand(managed, command, actor, { ...meta, identity })
      : store.refuseCommand(managed, command, actor, meta, OUTDATED_CLIENT_REASON, 'outdated_client')
    const record: CommandRecord = outcome.recorded ?? {
      accepted: outcome.result.accepted,
      ...(outcome.error ? { error: outcome.error } : {}),
      reason: outcome.result.reason ?? null,
      sessionId: outcome.managed.id,
      type: command.type,
      version: outcome.managed.version,
    }

    sendJson(response, 200, toCommandResponse(commandId, record, { duplicate: Boolean(outcome.recorded), update: outcome.update }))
  }

  // POST /api/session/commands/settle: a window that got no answer asks what
  // became of its command (R5). The answer is final: a command the server
  // never received is refused from now on, so a late copy changes nothing.
  async function handleSettle(request: IncomingMessage, response: ServerResponse, user: PublicUser) {
    const commandId = optionalString((await readJsonBody(request)).commandId)

    if (!commandId) {
      throw new RequestError('Expected a command id.')
    }

    // A record names its own session; one never received names the followed one.
    const managed = followed(user)
    const record = store.settleCommand(toActor(user), commandId, managed)

    sendJson(response, 200, { ...toCommandResponse(commandId, record), settled: true })
  }

  // Windows of one browser share an event stream (OCC-20; its id starts
  // "shared-"). Each window names it when it reports in; when the last
  // connection of that stream closes (the browser closed or crashed), every
  // window it carried is closed, as a window's own stream did before.
  const sharedStreamWindows = new Map<string, Set<string>>()
  const sharedStreamConnections = new Map<string, number>()

  function openSharedStream(streamId: string) {
    sharedStreamConnections.set(streamId, (sharedStreamConnections.get(streamId) ?? 0) + 1)
  }

  function closeSharedStream(streamId: string) {
    const left = (sharedStreamConnections.get(streamId) ?? 1) - 1

    if (left > 0) {
      sharedStreamConnections.set(streamId, left)
      return
    }

    sharedStreamConnections.delete(streamId)
    sharedStreamWindows.get(streamId)?.forEach((sourceId) => store.closeScreen(sourceId))
    sharedStreamWindows.delete(streamId)
  }

  async function handleScreenJoin(request: IncomingMessage, response: ServerResponse, managed: ManagedSession, user: PublicUser | null) {
    const body = await readJsonBody(request)
    const streamId = optionalString(body.streamId)
    const windowId = optionalString(body.sourceId)

    if (streamId?.startsWith('shared-') && windowId) {
      sharedStreamWindows.set(streamId, (sharedStreamWindows.get(streamId) ?? new Set()).add(windowId))
    }

    const label = optionalString(body.label)
    const role = optionalString(body.role)
    const route = optionalString(body.route) as SessionScreenJoin['route'] | undefined

    if (!label || !role || !SCREEN_ROLES.has(role) || !route) {
      sendJson(response, 400, { error: 'invalid_screen_registration', message: 'Expected role, label, and route for screen registration.' })
      return
    }

    const identity = readIdentity(body)
    const screen = store.registerScreen(managed, {
      label,
      role: role as SessionScreenRole,
      route,
      sourceId: optionalString(body.sourceId),
      transport: body.transport as SessionTransportSnapshot | undefined,
      ...(user ? { userId: user.id, userRole: user.role === 'trainee' ? 'trainee' as const : 'trainer' as const } : {}),
      // A window that does not say which lesson it shows (an older page)
      // still reports in, but does not take the train simulation.
      wantsSimulation: body.wantsSimulation === true && identity !== null,
      ...(identity ? { identity } : {}),
    })

    sendJson(response, 200, { ok: true, screen, sessionId: managed.id, version: managed.version })
  }

  function normalizeMonitorLaunchRequest(body: Record<string, unknown>): SessionMonitorLaunch {
    const originRoute = body.originRoute ?? MONITOR_LAUNCH_ORIGIN

    if (originRoute !== MONITOR_LAUNCH_ORIGIN) {
      throw new RequestError('Monitor launch requests must originate from the Line Map screen.')
    }

    if (!Array.isArray(body.targets)) {
      throw new RequestError('Expected monitor launch targets.')
    }

    const targets = [...new Set(body.targets.filter((target): target is MonitorLaunchRoute => (
      typeof target === 'string' && MONITOR_LAUNCH_TARGETS.has(target)
    )))]

    if (!targets.length) {
      throw new RequestError('Expected at least one supported monitor launch target.')
    }

    const requestedAt = Number(body.requestedAt)

    return {
      launchId: optionalString(body.launchId) ?? createId(),
      originRoute: MONITOR_LAUNCH_ORIGIN,
      requestedAt: Number.isFinite(requestedAt) ? requestedAt : Date.now(),
      sourceId: optionalString(body.sourceId) ?? 'backend',
      targets,
    }
  }

  async function handleMonitorLaunch(request: IncomingMessage, response: ServerResponse, managed: ManagedSession) {
    const launchRequest = normalizeMonitorLaunchRequest(await readJsonBody(request))

    store.recordMonitorLaunch(managed, launchRequest)
    recordTransportEvent('monitor_launch_requested', {
      detail: `Launch ${launchRequest.targets.join(', ')} from Line Map.`,
      route: launchRequest.originRoute,
      sourceId: launchRequest.sourceId,
      transport: 'backend',
    })
    store.realtime.broadcastMonitorLaunch(managed.id, launchRequest)
    sendJson(response, 202, { ok: true, request: launchRequest })
  }

  // A Line Map window offers to run the session's timetable traffic; the
  // server chooses (simulationOwner.ts).
  // The claim names the lesson and run the window showed: a window on an
  // earlier lesson, or one that does not say (an older page), is refused and
  // told why (error), so it catches up first (OCC-06).
  async function handleSimulationClaim(request: IncomingMessage, response: ServerResponse, managed: ManagedSession, user: PublicUser | null) {
    const body = await readJsonBody(request)
    const identity = readIdentity(body)
    const error = !identity ? 'outdated_client' : checkLessonIdentity(managed.session, identity) ? 'stale_lesson' : null
    const owner = !error && store.claimSimulation(managed, {
      label: optionalString(body.label) ?? 'Line Map',
      sourceId: optionalString(body.sourceId) ?? '',
      ...(user ? { userId: user.id, userRole: user.role === 'trainee' ? 'trainee' as const : 'trainer' as const } : {}),
    }, identity ?? undefined)

    sendJson(response, 200, { ...(error ? { error } : {}), ok: true, owner, simulationOwner: managed.session.sessionMeta.simulationOwner ?? null })
  }

  async function handleClearRuntime(request: IncomingMessage, response: ServerResponse) {
    const body = request.method === 'POST' ? await readJsonBody(request) : {}
    const sourceId = optionalString(body.sourceId) ?? 'backend'
    const managed = store.clearCurrent(sourceId)

    recordTransportEvent('session_runtime_cleared', { detail: 'Runtime session cleared; a fresh session started.', sourceId, transport: 'backend' })
    sendSnapshot(response, managed, 200, { ok: true })
  }

  // Trainer notes, from the Report (POST /api/reports) or History (POST
  // /api/history/:run/notes), by one rule (sessionStore.writeRunNotes): the
  // run, the version the editor loaded and the words are required; signOff
  // signs them. A stale write is refused with 409 and the record as it now
  // stands; nothing is written (R3, OCC-02). The score is the server's.
  async function handleNotesWrite(request: IncomingMessage, response: ServerResponse, user: PublicUser, pathRunId?: string) {
    const trainer = requireTrainer(user)
    const body = await readJsonBody(request)
    const runId = pathRunId ?? optionalString(body.runId)
    const version = typeof body.version === 'number' && Number.isInteger(body.version) && body.version >= 0 ? body.version : undefined

    if (!runId || version === undefined) {
      sendJson(response, 428, { error: 'version_required', message: NOTES_MESSAGES.versionRequired })
      return
    }

    if (typeof body.notes !== 'string') {
      throw new RequestError('Expected notes.', 400)
    }

    const written = store.writeRunNotes(
      { notes: body.notes.slice(0, NOTES_MAX_LENGTH), runId, signOff: body.signOff === true, version },
      { id: trainer.id, name: trainer.name },
    )

    if ('error' in written) {
      // History names a saved run: one it does not have is not found.
      sendJson(response, pathRunId && written.error === 'stale_run' ? 404 : 409, pathRunId && written.error === 'stale_run' ? { error: 'not_found', message: 'No such run.' } : written)
      return
    }

    sendJson(response, pathRunId ? 200 : 201, {
      ok: true,
      record: written.record,
      run: written.report ? toRunSummary(written.report) : null,
    })
  }

  async function handleAccountRoute(request: IncomingMessage, response: ServerResponse, method: string, pathname: string, user: PublicUser | null) {
    switch (`${method} ${pathname}`) {
      case 'GET /api/auth/status':
        sendJson(response, 200, { needsSetup: auth.needsSetup() })
        return true
      case 'POST /api/auth/setup': {
        const body = await readJsonBody(request)
        const result = await auth.setup({ id: String(body.username ?? ''), name: String(body.name ?? ''), password: String(body.password ?? '') })

        db.logAction({ actor: toActor(result.user), detail: 'First trainer (admin) set up', kind: 'account.created' })
        sendJson(response, 201, result)
        return true
      }
      case 'POST /api/auth/login': {
        const body = await readJsonBody(request)

        sendJson(response, 200, await auth.signIn(String(body.username ?? ''), String(body.password ?? '')))
        return true
      }
      case 'POST /api/auth/logout': {
        const token = readToken(request, new URL(request.url ?? '/', 'http://localhost'))

        if (token) {
          // A trainee's own Sign out, told apart from a lost connection (R10).
          if (user?.role === 'trainee') {
            store.traineeSignedOut(user.id)
          }

          auth.signOut(token)
        }

        sendJson(response, 200, { ok: true })
        return true
      }
      case 'GET /api/auth/me':
        sendJson(response, 200, { user: requireUser(user) })
        return true
      // Anyone signed in: their own password, giving the current one.
      case 'POST /api/auth/password': {
        const signedIn = requireUser(user)
        const body = await readJsonBody(request)
        const updated = await auth.changeOwnPassword(
          signedIn,
          readToken(request, new URL(request.url ?? '/', 'http://localhost')) ?? '',
          String(body.currentPassword ?? ''),
          String(body.newPassword ?? ''),
        )

        db.logAction({ actor: toActor(signedIn), detail: `${signedIn.id}: own password changed`, kind: 'account.updated' })
        sendJson(response, 200, { user: updated })
        return true
      }
      case 'GET /api/users':
        requireAdmin(user)
        sendJson(response, 200, { firstSignInChange: auth.firstSignInChange, users: auth.listUsers() })
        return true
      case 'POST /api/users': {
        const admin = requireAdmin(user)
        const body = await readJsonBody(request)
        const created = await auth.createAccount({
          admin: body.admin === true,
          id: String(body.username ?? ''),
          name: String(body.name ?? ''),
          password: String(body.password ?? ''),
          role: body.role as PublicUser['role'],
        })

        db.logAction({ actor: toActor(admin), detail: `${created.role} ${created.id}`, kind: 'account.created' })
        sendJson(response, 201, { user: created })
        return true
      }
    }

    if (method === 'PATCH' && pathname.startsWith('/api/users/')) {
      const admin = requireAdmin(user)
      const body = await readJsonBody(request)
      const id = decodeURIComponent(pathname.slice('/api/users/'.length))
      const updated = await auth.updateAccount(admin, id, {
        admin: typeof body.admin === 'boolean' ? body.admin : undefined,
        disabled: typeof body.disabled === 'boolean' ? body.disabled : undefined,
        name: typeof body.name === 'string' ? body.name : undefined,
        password: typeof body.password === 'string' ? body.password : undefined,
      })
      const changed = Object.keys(body).filter((key) => key !== 'password').concat(body.password === undefined ? [] : ['password reset'])

      db.logAction({ actor: toActor(admin), detail: `${updated.id}: ${changed.join(', ')}`, kind: 'account.updated' })
      sendJson(response, 200, { user: updated })
      return true
    }

    return false
  }

  // Exercises: the trainer opens a second one and assigns trainees; trainees join by code.
  async function handleExerciseRoute(request: IncomingMessage, response: ServerResponse, method: string, pathname: string, user: PublicUser | null) {
    switch (`${method} ${pathname}`) {
      case 'GET /api/sessions':
        requireTrainer(user)
        sendJson(response, 200, { sessions: store.summaries() })
        return true
      // Trainee accounts a trainer can assign to an exercise.
      case 'GET /api/trainees':
        requireTrainer(user)
        sendJson(response, 200, {
          trainees: auth.listUsers()
            .filter((account) => account.role === 'trainee' && !account.disabled)
            .map((account) => ({ id: account.id, name: account.name })),
        })
        return true
      case 'POST /api/sessions': {
        const added = store.addExercise(toActor(requireTrainer(user)))

        if (!added) {
          throw new RequestError('Two exercises are already open.', 409)
        }

        sendJson(response, 201, { session: store.summaries().find((summary) => summary.id === added.id) })
        return true
      }
      case 'POST /api/class/join': {
        const signedIn = requireUser(user)
        const body = await readJsonBody(request)
        const outcome = store.joinByCode(String(body.code ?? ''), toActor(signedIn))

        if (!outcome) {
          throw new RequestError('That code does not match. Check the code on your trainer\'s screen.', 404)
        }

        sendJson(response, 200, { accepted: outcome.result.accepted, reason: outcome.result.reason ?? null, sessionId: outcome.managed.id })
        return true
      }
      case 'POST /api/class/assign': {
        const trainer = requireTrainer(user)
        const body = await readJsonBody(request)
        const managed = store.find(optionalString(body.sessionId))
        const trainee = auth.listUsers().find((account) => account.id === body.traineeId && account.role === 'trainee' && !account.disabled)

        if (!managed || !trainee) {
          throw new RequestError('Unknown exercise or trainee.', 404)
        }

        const outcome = store.assignTrainee(managed, { id: trainee.id, name: trainee.name }, toActor(trainer))

        sendJson(response, 200, { accepted: outcome.result.accepted, reason: outcome.result.reason ?? null, sessions: store.summaries() })
        return true
      }
    }

    if (method === 'DELETE' && pathname.startsWith('/api/sessions/')) {
      const trainer = requireTrainer(user)
      const managed = store.find(decodeURIComponent(pathname.slice('/api/sessions/'.length)))

      if (!managed) {
        throw new RequestError('No such exercise.', 404)
      }

      const problem = store.removeExercise(managed, toActor(trainer))

      if (problem) {
        throw new RequestError(problem, 409)
      }

      sendJson(response, 200, { sessions: store.summaries() })
      return true
    }

    return false
  }

  // Past runs and progress. Trainers see everyone; a trainee sees only their own.
  async function handleHistoryRoute(request: IncomingMessage, response: ServerResponse, method: string, url: URL, user: PublicUser) {
    const isTrainer = user.role === 'trainer'
    const traineeId = isTrainer ? url.searchParams.get('trainee') : user.id

    if (method === 'POST' && url.pathname.startsWith('/api/history/') && url.pathname.endsWith('/notes')) {
      await handleNotesWrite(request, response, user, decodeURIComponent(url.pathname.slice('/api/history/'.length, -'/notes'.length)))
      return true
    }

    if (method !== 'GET') {
      return false
    }

    if (url.pathname === '/api/history') {
      const runs = listRuns(db).filter((run) => !traineeId || run.trainees.some((trainee) => trainee.id === traineeId))

      sendJson(response, 200, { runs })
      return true
    }

    if (url.pathname.startsWith('/api/history/')) {
      const run = getRunDetail(db, decodeURIComponent(url.pathname.slice('/api/history/'.length)))

      if (!run || (!isTrainer && !run.trainees.some((trainee) => trainee.id === user.id))) {
        throw new RequestError('No such run.', 404)
      }

      sendJson(response, 200, { run })
      return true
    }

    if (url.pathname === '/api/progress') {
      if (!traineeId) {
        throw new RequestError('Choose a trainee.')
      }

      const account = auth.listUsers().find((item) => item.id === traineeId)
      const name = account?.name ?? listRuns(db).flatMap((run) => run.trainees).find((trainee) => trainee.id === traineeId)?.name

      if (!name) {
        throw new RequestError('No such trainee.', 404)
      }

      sendJson(response, 200, { progress: getTraineeProgress(db, { id: traineeId, name }) })
      return true
    }

    return false
  }

  return async function routeRequest(request: IncomingMessage, response: ServerResponse) {
    const url = new URL(request.url ?? '/', `http://${request.headers.host ?? 'localhost'}`)
    const method = request.method ?? 'GET'
    const sessionParam = url.searchParams.get('session') ?? url.searchParams.get('sessionId')

    if (method === 'OPTIONS') {
      setCorsHeaders(response)
      response.writeHead(204)
      response.end()
      return
    }

    // Everything outside /api is the app itself.
    if (!url.pathname.startsWith('/api/')) {
      if (!serveStatic(request, response, url.pathname)) {
        response.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' })
        response.end('Not found')
      }

      return
    }

    try {
      const user = auth.authenticate(readToken(request, url))

      // An account that must choose a new password first (the first sign-in
      // rule) can only do that, see who it is, or sign out.
      if (user?.mustChangePassword && !PASSWORD_CHANGE_ROUTES.has(`${method} ${url.pathname}`)) {
        throw new RequestError('Choose a new password first.', 403)
      }

      if (await handleAccountRoute(request, response, method, url.pathname, user)) {
        return
      }

      // The server's time: every screen sets its clock by it (src/serverClock.ts).
      if (method === 'GET' && url.pathname === '/api/time') {
        sendJson(response, 200, { serverNow: serverNowMs() })
        return
      }

      // Everything below needs a signed-in account, except the health check.
      if (url.pathname !== '/api/health') {
        requireUser(user)
      }

      if (await handleExerciseRoute(request, response, method, url.pathname, user)) {
        return
      }

      if (user && await handleHistoryRoute(request, response, method, url, user)) {
        return
      }

      // Database backups, for an admin trainer (the server also makes one daily).
      if (url.pathname === '/api/admin/backups') {
        requireAdmin(user)

        if (method === 'POST') {
          const backup = createBackup(db)

          db.logAction({ actor: toActor(user!), detail: backup.name, kind: 'backup.created' })
          sendJson(response, 201, { backup, backups: listBackups() })
        } else {
          sendJson(response, 200, { backups: listBackups() })
        }

        return
      }

      const managed = url.pathname === '/api/health' ? store.current() : resolveSession(sessionParam, user)

      switch (`${method} ${url.pathname}`) {
        case 'GET /api/health': {
          const current = store.current()

          sendJson(response, 200, {
            clients: store.realtime.clientCount,
            hasSession: Boolean(current),
            joinedScreens: current ? Object.keys(current.session.sessionMeta.screens ?? {}).length : 0,
            // This server's build and the app's it serves: one id when both
            // come from one host build (scripts/build-host.mjs).
            appBuild: readAppBuild(),
            build: SERVER_BUILD,
            service: 'sbs-occ-session-backend',
            sessionCode: current?.session.sessionMeta.code ?? null,
            sessionId: current?.id ?? null,
            status: 'ok',
            updatedAt: current?.session.updatedAt ?? null,
          })
          return
        }
        case 'GET /api/session':
          if (!managed) {
            sendJson(response, 404, store.hasSession()
              ? { error: 'unknown_session', message: 'No session with that id or code.' }
              : { error: 'no_session', message: NO_SESSION_MESSAGE })
            return
          }

          sendSnapshot(response, managed)
          return
        case 'GET /api/session/status':
          sendJson(response, 200, {
            clients: store.realtime.clientCount,
            sessionId: managed?.id ?? null,
            sessionMeta: managed?.session.sessionMeta ?? null,
            updatedAt: managed?.session.updatedAt ?? null,
            version: managed?.version ?? null,
          })
          return
        case 'GET /api/session/transport-status':
          sendJson(response, 200, buildTransportStatus(requireSession(managed ?? followed(user))))
          return
        case 'GET /api/session/events': {
          const subscribed = sessionParam ? managed : null
          const sourceId = url.searchParams.get('sourceId')
          const shared = sourceId?.startsWith('shared-') ? sourceId : null

          if (shared) {
            openSharedStream(shared)
          }

          store.realtime.open(request, response, {
            onClose: shared ? () => closeSharedStream(shared) : sourceId ? () => store.closeScreen(sourceId) : undefined,
            sourceId: sourceId ?? 'browser',
            subscribedSessionId: subscribed?.id ?? null,
            userId: user?.id ?? null,
          })
          return
        }
        case 'GET /api/session/actions': {
          requireTrainer(user)

          const id = managed?.id ?? sessionParam

          sendJson(response, 200, { actions: id ? db.listActions(id) : [], sessionId: id ?? null })
          return
        }
        case 'POST /api/session/commands':
          await handleCommand(request, response, user!)
          return
        case 'POST /api/session/commands/settle':
          await handleSettle(request, response, user!)
          return
        case 'POST /api/session/screens':
          await handleScreenJoin(request, response, requireSession(managed ?? followed(user)), user)
          return
        // A window closed or left its monitor page (OCC-08): it shows as closed at
        // once, as when its own event stream closed before streams were shared.
        // Only the account the window reported in as may close it.
        case 'POST /api/session/screens/closed': {
          const sourceId = optionalString((await readJsonBody(request)).sourceId)
          const outcome = sourceId ? store.closeScreenAs(sourceId, requireUser(user).id) : 'unknown'

          if (outcome === 'not_yours') {
            sendJson(response, 403, { error: 'not_your_window', message: 'That window is not yours.' })
            return
          }

          sendJson(response, 200, { closed: outcome === 'closed', ok: true })
          return
        }
        case 'POST /api/session/simulation':
          await handleSimulationClaim(request, response, requireSession(managed ?? followed(user)), user)
          return
        case 'POST /api/session/monitor-launches':
          await handleMonitorLaunch(request, response, requireSession(managed ?? followed(user)))
          return
        case 'POST /api/session/runtime':
        case 'DELETE /api/session/runtime':
          requireTrainer(user)
          await handleClearRuntime(request, response)
          return
        case 'GET /api/reports/latest':
          requireTrainer(user)
          sendJson(response, 200, { report: managed ? { id: store.reportId(managed), summary: store.buildReportSummary(managed) } : null })
          return
        case 'GET /api/reports/notes': {
          requireTrainer(user)
          const runId = url.searchParams.get('run')

          if (!runId) {
            throw new RequestError('Expected a run.', 400)
          }

          sendJson(response, 200, store.getRunNotes(runId))
          return
        }
        case 'GET /api/reports':
          requireTrainer(user)
          sendJson(response, 200, { reports: db.listReports() })
          return
        case 'POST /api/reports':
          requireTrainer(user)
          await handleNotesWrite(request, response, user!)
          return
        // Phase 1 accepted whole sessions from browsers; the server is now the only writer.
        case 'PUT /api/session':
        case 'POST /api/session/reset':
        case 'POST /api/session/actions':
          sendJson(response, 410, { error: 'gone', message: 'Send a command to POST /api/session/commands instead.' })
          return
        default:
          sendJson(response, 404, { error: 'not_found', message: 'Unknown OCC backend route.' })
      }
    } catch (error) {
      const statusCode = error instanceof RequestError ? error.statusCode : 500

      if (statusCode === 500) {
        console.error(`${new Date().toISOString()} ${method} ${url.pathname} failed:`, error)
      }

      sendJson(response, statusCode, {
        error: statusCode === 500 ? 'server_error' : statusCode === 401 ? 'signed_out' : 'request_error',
        message: error instanceof Error ? error.message : String(error),
      })
    }
  }
}
