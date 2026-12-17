import type { OccDatabase, StoredReport } from './database'
import { getNotesStatus, NOTES_MESSAGES } from '../src/reportNotes'
import type { NotesWriteRefusal, RunNotesRecord } from '../src/reportNotes'
import { getIsoNow } from './http'
import { RealtimeHub, recordTransportEvent } from './realtime'
import { addBackgroundAlarm, getNextBackgroundAlarmDelayMs } from '../src/backgroundAlarms'
import type { SessionSnapshotMessage, SessionUpdateMessage } from '../src/session-commands/protocol'
import { getRunId } from '../src/history'
import { buildScenarioReport } from '../src/scenarioReport'
import { applySessionCommand, finishServerChange, tickSessionClock } from '../src/session-commands/applySessionCommand'
import { holdSessionAfterServerStop, SERVER_STALL_MS } from '../src/session-commands/serverRestart'
import { shouldOwnSimulation } from '../src/session-commands/simulationOwner'
import { clearTraineeSignedOut, signOutTrainee } from '../src/session-commands/traineeSignOut'
import type { SimulationClaimant } from '../src/session-commands/simulationOwner'
import { serverNowMs } from '../src/serverTime'
import { checkLessonIdentity, checkRunGuard, endsRunUnfinished, isRunActive, STALE_RUN_REASON } from '../src/session-commands/runGuards'
import type { LessonIdentity } from '../src/runWindows'
import type { CommandRefusalCode } from '../src/session-commands/protocol'
import { createSessionDelta } from '../src/session-commands/sessionDelta'
import type { SessionActor, SessionCommand, SessionCommandResult } from '../src/session-commands/types'
import { CommandLedger, getCommandKey } from './commandLedger'
import type { CommandRecord } from './commandLedger'
import { createSessionCode, getSessionId } from '../src/sessionCode'
import { createInitialSession, restoreSession } from '../src/sessionState'
import type { OccSessionState, SessionScreenJoin, SessionScreenRole, SessionTransportSnapshot } from '../src/types'

// The server's sessions, keyed by session id. Only this module changes a session:
// every change is versioned, saved and sent to that session's screens as a delta.
// The trainer runs up to two at once, Exercise 1 and Exercise 2, one per trainee.

export const MAX_EXERCISES = 2

export type ManagedSession = {
  // 1 or 2; also kept in sessionMeta.exercise for the screens.
  exercise: number
  id: string
  session: OccSessionState
  version: number
}

export type CommandOutcome = {
  managed: ManagedSession
  // Set when this command id was answered before: that answer, unchanged.
  recorded?: CommandRecord
  // Why the command was refused without being looked at.
  error?: CommandRefusalCode
  result: SessionCommandResult
  update: SessionUpdateMessage | null
}

// What a request says about itself (routes.ts): its id, the lesson and run the
// sender's screen showed, and the window it came from. Internal commands (a
// trainee moved to the other exercise) carry none of these.
export type CommandMeta = {
  commandId?: string
  identity?: LessonIdentity
  sourceId?: string
}

export type ScreenRegistration = {
  label: string
  role: SessionScreenRole
  route: SessionScreenJoin['route']
  sourceId?: string
  transport?: SessionTransportSnapshot
  // Who the window is signed in as.
  userId?: string
  userRole?: 'trainer' | 'trainee'
  // A Line Map window offering to run the train simulation, and the lesson
  // and run it showed (a window on an earlier lesson does not take it).
  wantsSimulation?: boolean
  identity?: LessonIdentity
}

// The trainee's monitors: while an exercise has a trainee, only the
// trainee's own windows count as its monitors on the console.
const TRAINEE_MONITOR_ROLES = new Set<SessionScreenRole>(['ALARM', 'LINE_MAP', 'TIMETABLE', 'TRAINEE'])

// Train movement and presence change often; they are saved at most once a second.
const SAVE_DELAY_MS = 1000
export const SIMULATION_REFUSED = 'Another Line Map window runs the train simulation for this session.'
// A command for a run that has ended (OCC-06; runGuards.ts).
export { STALE_RUN_REASON }

function withSimulationOwner(session: OccSessionState, claimant: SimulationClaimant): OccSessionState {
  const now = getIsoNow()

  return {
    ...session,
    sessionMeta: {
      ...session.sessionMeta,
      simulationOwner: {
        label: claimant.label,
        lastSeenAt: now,
        since: now,
        sourceId: claimant.sourceId,
        ...(claimant.userId ? { userId: claimant.userId } : {}),
        ...(claimant.userRole ? { userRole: claimant.userRole } : {}),
      },
    },
  }
}

function withoutSimulationOwner(session: OccSessionState): OccSessionState {
  if (!session.sessionMeta.simulationOwner) {
    return session
  }

  const sessionMeta = { ...session.sessionMeta }

  delete sessionMeta.simulationOwner

  return { ...session, sessionMeta }
}

export class SessionStore {
  readonly realtime: RealtimeHub
  private readonly db: OccDatabase
  private readonly sessions = new Map<string, ManagedSession>()
  private readonly saveTimers = new Map<string, ReturnType<typeof setTimeout>>()
  private readonly nextBackgroundAlarmAt = new Map<string, number>()
  // Windows that said they closed (OCC-08). A request still on its way from
  // one must not take the trains back; reporting in again clears it.
  private readonly closedSources = new Set<string>()
  // Which account each window reported in as: only that account may say the
  // window closed (a stream that ends is the server's own word).
  private readonly sourceAccounts = new Map<string, string>()
  // Every command id's answer (commandLedger.ts).
  private readonly ledger: CommandLedger
  // When the server's clock last ran (main.ts's tick or a command); unset
  // until main.ts starts the clock (serverRestart.ts SERVER_STALL_MS).
  private lastClockRunMs: number | undefined
  // Exercise 1; null until the trainer creates the first session.
  private currentId: string | null = null

  constructor(db: OccDatabase) {
    this.db = db
    this.ledger = new CommandLedger(db)

    // The saved session comes back after a restart. With none saved, there is
    // no session until a trainer creates one on the Trainer Console. A run
    // that was going comes back paused, its clock held where it was when the
    // server was last alive (serverRestart.ts).
    const lastAliveMs = db.getAliveAt()
    const restore = (stored: Partial<OccSessionState>) => {
      const session = withoutSimulationOwner(restoreSession(stored))

      return finishServerChange(session, holdSessionAfterServerStop(session, lastAliveMs ?? session.updatedAt), serverNowMs())
    }
    const stored = db.loadCurrentSession()
    const managed = stored ? this.add(restore(stored), 1) : null
    const second = managed ? db.loadSession(db.getSecondSessionId()) : null

    this.currentId = managed?.id ?? null
    this.realtime = new RealtimeHub(
      (userId) => this.followedSessionId(userId),
      (sessionId) => {
        const found = this.sessions.get(sessionId)

        return found ? this.snapshot(found) : null
      },
    )
    if (managed) {
      db.setCurrentSession(managed.session)
    }

    if (second) {
      db.setSecondSession(this.add(restore(second), 2).session)
    }
  }

  hasSession() {
    return this.currentId !== null
  }

  // Routine alarms arrive during a running exercise (src/backgroundAlarms.ts);
  // the first comes a while after the run starts.
  addBackgroundAlarms(now = serverNowMs()) {
    this.exercises().forEach((managed) => {
      const due = this.nextBackgroundAlarmAt.get(managed.id)

      if (managed.session.scenarioMode !== 'RUNNING') {
        this.nextBackgroundAlarmAt.delete(managed.id)
      } else if (due === undefined) {
        this.nextBackgroundAlarmAt.set(managed.id, now + getNextBackgroundAlarmDelayMs())
      } else if (now >= due) {
        this.commit(managed, finishServerChange(managed.session, addBackgroundAlarm(managed.session), now), {}, 'later')
        this.nextBackgroundAlarmAt.set(managed.id, now + getNextBackgroundAlarmDelayMs())
      }
    })
  }

  // Runs go on the server's clock: commanded moves step on, trains appear at
  // RT1 on time and a missed deadline ends the run, saved to History as a Fail.
  tickScenarioClocks(now = serverNowMs()) {
    this.exercises().forEach((managed) => this.tickScenarioClock(managed, now))
  }

  // main.ts's tick: a stall is held first, then the runs go on.
  tickServerClock(now = serverNowMs()) {
    this.holdAfterStall(now)
    this.tickScenarioClocks(now)
  }

  // The host PC slept or the server stalled: its clock did not run for over
  // SERVER_STALL_MS. Running lessons are held where the clock last ran, as
  // after a restart, so no deadline passes while the server was not running.
  private holdAfterStall(now: number) {
    const lastRunMs = this.lastClockRunMs

    this.lastClockRunMs = now

    if (lastRunMs === undefined || now - lastRunMs <= SERVER_STALL_MS) {
      return
    }

    this.exercises().forEach((managed) => {
      if (managed.session.scenarioMode !== 'RUNNING') {
        return
      }

      const held = holdSessionAfterServerStop(managed.session, lastRunMs)

      if (held !== managed.session) {
        this.commit(managed, finishServerChange(managed.session, held, now), {}, 'now')
      }
    })
  }

  private tickScenarioClock(managed: ManagedSession, now = serverNowMs()) {
    const before = managed.session
    const next = tickSessionClock(before, now)

    if (next === before) {
      return
    }

    // Moves are saved within a second; the end of a run at once.
    this.commit(managed, next, {}, next.scenarioMode === before.scenarioMode ? 'later' : 'now')

    if (before.scenarioMode !== 'COMPLETE' && next.scenarioMode === 'COMPLETE') {
      this.archiveReport(managed)
    }
  }

  // The trainer's exercises in order.
  exercises() {
    return [...this.sessions.values()].sort((left, right) => left.exercise - right.exercise)
  }

  // The exercise a trainee is in, if any.
  sessionForTrainee(userId: string | null | undefined) {
    return userId ? this.exercises().find((managed) => managed.session.trainees.some((trainee) => trainee.email === userId)) : undefined
  }

  // What a screen shows when it does not name an exercise: a trainee's own,
  // otherwise Exercise 1 (null before the first session is created).
  followedSessionId(userId: string | null): string | null {
    return this.sessionForTrainee(userId)?.id ?? this.currentId
  }

  // Trainees work only in their own exercise (or Exercise 1 before they join one).
  isTraineeAllowed(managed: ManagedSession, userId: string) {
    const own = this.sessionForTrainee(userId)

    return own ? own.id === managed.id : managed.id === this.currentId
  }

  // The trainer creates the session (Exercise 1), then optionally Exercise 2.
  addExercise(actor: SessionActor) {
    if (this.sessions.size >= MAX_EXERCISES) {
      return null
    }

    if (this.currentId === null) {
      return this.createFirst(actor)
    }

    const managed = this.add(createInitialSession(), 2)

    this.db.setSecondSession(managed.session)
    this.db.logAction({ actor, detail: `Exercise 2 (${managed.session.sessionMeta.code})`, kind: 'session.created', sessionId: managed.id })

    return managed
  }

  // Exercise 2 can be closed once nobody is in it; it stays in the database.
  removeExercise(managed: ManagedSession, actor: SessionActor) {
    if (managed.exercise === 1) {
      return 'Exercise 1 cannot be removed.'
    }

    if (managed.session.trainees.length > 0) {
      return `Move ${managed.session.trainees.map((trainee) => trainee.name).join(', ')} to Exercise 1 first.`
    }

    this.saveNow(managed)
    this.sessions.delete(managed.id)
    this.db.setSecondSession(null)
    this.db.logAction({ actor, detail: 'Exercise 2 closed', kind: 'session.cleared', sessionId: managed.id })
    this.realtime.moveClients(managed.id, this.currentId!)

    return null
  }

  // A trainee joins the exercise whose code they typed.
  joinByCode(code: string, actor: SessionActor) {
    const managed = this.find(code.replace(/\s+/g, ''))

    return managed ? this.applyCommand(managed, { code, type: 'TRAINEE_JOIN' }, actor) : null
  }

  // The trainer puts a trainee into an exercise (and so out of the other).
  assignTrainee(managed: ManagedSession, trainee: { id: string; name: string }, actor: SessionActor) {
    return this.applyCommand(managed, { name: trainee.name, traineeId: trainee.id, type: 'ASSIGN_TRAINEE' }, actor)
  }

  summaries() {
    return this.exercises().map((managed) => ({
      code: managed.session.sessionMeta.code,
      exercise: managed.exercise,
      id: managed.id,
      scenarioMode: managed.session.scenarioMode,
      title: managed.session.activeScenario.title,
      trainees: managed.session.trainees.map((trainee) => ({ id: trainee.email, name: trainee.name })),
    }))
  }

  // Exercise 1, or undefined before the trainer has created a session.
  current(): ManagedSession | undefined {
    return this.currentId === null ? undefined : this.sessions.get(this.currentId)
  }

  // The first session: Exercise 1, which screens follow from now on.
  private createFirst(actor: SessionActor | string) {
    const managed = this.add(createInitialSession(), 1)

    this.currentId = managed.id
    this.db.setCurrentSession(managed.session)
    this.db.logAction({ actor, detail: managed.session.sessionMeta.code, kind: 'session.created', sessionId: managed.id })
    this.realtime.sync()

    return managed
  }

  // By session id, or by the code trainees type.
  find(reference: string | null | undefined) {
    if (!reference) {
      return undefined
    }

    return this.sessions.get(reference)
      ?? [...this.sessions.values()].find((managed) => managed.session.sessionMeta.code === reference.toUpperCase())
  }

  snapshot(managed: ManagedSession): SessionSnapshotMessage {
    return { serverNow: serverNowMs(), session: managed.session, sessionId: managed.id, type: 'session:snapshot', version: managed.version }
  }

  // The answer already given to this account's command id, if any (R6).
  findCommand(actor: SessionActor, commandId: string | undefined) {
    return commandId ? this.ledger.get(getCommandKey(actor.id ?? actor.name, commandId)) : null
  }

  // What became of a command whose answer did not reach its window: the
  // server's record, or, if it never arrived, a refusal kept from now on so
  // a late copy changes nothing (R5).
  settleCommand(actor: SessionActor, commandId: string, managed: ManagedSession | null): CommandRecord {
    return this.ledger.settle(getCommandKey(actor.id ?? actor.name, commandId), {
      sessionId: managed?.id ?? '',
      version: managed?.version ?? 0,
    })
  }

  // A command refused before it was looked at (routes.ts: a request without
  // the lesson and run). Logged and kept under its id like any other answer.
  refuseCommand(managed: ManagedSession, command: SessionCommand, actor: SessionActor, meta: CommandMeta, reason: string, error: CommandRefusalCode): CommandOutcome {
    const result = { accepted: false, reason, session: managed.session }

    this.db.logAction({ accepted: false, actionType: command.type, actor, detail: reason, kind: 'command', payload: command, sessionId: managed.id })
    this.recordCommand(actor, meta, command, managed, result, error)

    return { error, managed, result, update: null }
  }

  // Every command goes through here, in this order, and each check comes before
  // any change (OCC-06, R1, R2, R6):
  //  1. A command id answered before gets that answer again; nothing changes.
  //  2. The lesson and run the sender's screen showed must be the ones now
  //     loaded (a Start or a movement patch from before a new Load, Retry or
  //     Stop is refused).
  //  3. Train movement must come from the simulation owner, or from a window
  //     the owner rule lets take over; the takeover is made only together
  //     with an accepted patch.
  //  4. The run's guardrails (runGuards.ts), then the change itself.
  applyCommand(
    managed: ManagedSession,
    command: SessionCommand,
    actor: SessionActor,
    meta: CommandMeta = {},
  ): CommandOutcome {
    const recorded = this.findCommand(actor, meta.commandId)

    if (recorded) {
      return { managed, recorded, result: { accepted: recorded.accepted, reason: recorded.reason ?? undefined, session: managed.session }, update: null }
    }

    const movement = command.type === 'SIM_UPDATE'
    // Train movement is simulation output, not an operator action: it is not
    // in the action log.
    const refuse = (reason: string, error?: CommandRefusalCode): CommandOutcome => {
      const result = { accepted: false, reason, session: managed.session }

      if (!movement) {
        this.db.logAction({ accepted: false, actionType: command.type, actor, detail: reason, kind: 'command', payload: command, sessionId: managed.id })
      }

      this.recordCommand(actor, meta, command, managed, result, error)

      return { ...(error ? { error } : {}), managed, result, update: null }
    }

    const staleLesson = meta.identity ? checkLessonIdentity(managed.session, meta.identity) : null

    if (staleLesson) {
      return refuse(staleLesson, 'stale_lesson')
    }

    // A window the owner rule lets run the traffic (a free simulation; the
    // trainee's own Line Map during their run) takes it with its first
    // accepted train-movement patch.
    let takeover: SimulationClaimant | null = null

    if (movement) {
      const claimant: SimulationClaimant = {
        label: 'Monitor 02 - Line Map',
        sourceId: meta.sourceId ?? '',
        ...(actor.id ? { userId: actor.id } : {}),
        userRole: actor.role,
      }

      if (!this.mayOwnSimulation(managed, claimant)) {
        return refuse(SIMULATION_REFUSED)
      }

      takeover = managed.session.sessionMeta.simulationOwner?.sourceId === claimant.sourceId ? null : claimant
    }

    // One reading of the server's clock for the whole command. A stall is held
    // first (once main.ts runs the clock); then a lesson deadline that passed
    // before this command counts.
    const now = serverNowMs()

    if (this.lastClockRunMs !== undefined) {
      this.holdAfterStall(now)
    }

    this.tickScenarioClock(managed, now)

    // The run's guardrails (runGuards.ts); a refusal is logged like any other.
    const movedTraineeId = command.type === 'ASSIGN_TRAINEE' ? command.traineeId : command.type === 'TRAINEE_JOIN' ? actor.id : undefined
    const traineeRunElsewhere = Boolean(movedTraineeId) && this.exercises().some((other) => (
      other !== managed && isRunActive(other.session) && other.session.trainees.some((trainee) => trainee.email === movedTraineeId)
    ))
    const refusal = checkRunGuard(managed.session, command, actor, traineeRunElsewhere)

    if (refusal) {
      return refuse(refusal)
    }

    // A run ended before Complete stays in History as not completed.
    if (endsRunUnfinished(managed.session, command)) {
      this.archiveReport(managed)
    }

    const before = managed.session
    const result = applySessionCommand(before, command, { actor, now })
    const changed = takeover && result.accepted ? withSimulationOwner(result.session, takeover) : result.session
    let target = managed
    let update: SessionUpdateMessage | null = null

    if (changed !== before) {
      if (getSessionId(changed) !== managed.id) {
        target = this.replace(managed, changed)
      } else {
        update = this.commit(managed, changed, meta, movement && !takeover ? 'later' : 'now')
      }
    }

    this.recordCommand(actor, meta, command, target, result)

    if (takeover && result.accepted) {
      this.db.logAction({ actor: takeover.sourceId, detail: before.sessionMeta.simulationOwner ? `Taken from ${before.sessionMeta.simulationOwner.sourceId}` : takeover.label, kind: 'simulation.owner', sessionId: managed.id })
    }

    if (!movement) {
      this.db.logAction({
        accepted: result.accepted,
        actionType: command.type,
        actor,
        detail: result.reason,
        kind: 'command',
        payload: command,
        sessionId: managed.id,
      })
      recordTransportEvent(result.accepted ? 'scenario_action_accepted' : 'scenario_action_rejected', {
        detail: result.reason ?? `${command.type} applied by the server.`,
        sourceId: meta.sourceId,
        transport: 'backend',
      })
    }

    // Every completed run is archived, scored by the server.
    if (before.scenarioMode !== 'COMPLETE' && target.session.scenarioMode === 'COMPLETE') {
      this.archiveReport(target)
    }

    // A trainee is in one exercise at a time.
    if (result.accepted && (command.type === 'TRAINEE_JOIN' || command.type === 'ASSIGN_TRAINEE')) {
      const traineeId = command.type === 'ASSIGN_TRAINEE' ? command.traineeId : actor.id

      this.exercises()
        .filter((other) => other !== target && other.session.trainees.some((trainee) => trainee.email === traineeId))
        .forEach((other) => this.applyCommand(other, { traineeId: traineeId!, type: 'TRAINEE_LEAVE' }, actor))
    }

    // Screens that follow a trainee move with them.
    if (before.trainees !== target.session.trainees) {
      this.realtime.sync()
    }

    return { managed: target, result, update }
  }

  // Screens heartbeat every 15 s; only a first join goes into the action log.
  registerScreen(managed: ManagedSession, screen: ScreenRegistration) {
    if (screen.sourceId) {
      this.closedSources.delete(screen.sourceId)

      if (screen.userId) {
        this.sourceAccounts.delete(screen.sourceId)
        this.sourceAccounts.set(screen.sourceId, screen.userId)

        if (this.sourceAccounts.size > 2000) {
          this.sourceAccounts.delete(this.sourceAccounts.keys().next().value!)
        }
      }
    }

    const now = getIsoNow()
    const session = managed.session
    const existing = session.sessionMeta.screens[screen.role]
    const claimant = { label: screen.label, sourceId: screen.sourceId ?? '', userId: screen.userId, userRole: screen.userRole }
    const ownTrainee = screen.userRole === 'trainee' && session.trainees.some((trainee) => trainee.email === screen.userId)

    // A trainer looking at a monitor does not stand in for the trainee's.
    if (TRAINEE_MONITOR_ROLES.has(screen.role) && session.trainees.length > 0 && !ownTrainee) {
      if (screen.wantsSimulation) {
        this.claimSimulation(managed, claimant, screen.identity)
      }

      return existing
    }

    const isNewJoin = !existing || existing.sourceId !== screen.sourceId
    const owner = session.sessionMeta.simulationOwner
    // A trainee who signed out is back once one of their windows reports in.
    const back = ownTrainee ? clearTraineeSignedOut(session, screen.userId) : session
    const next: OccSessionState = {
      ...back,
      sessionMeta: {
        ...session.sessionMeta,
        // The owner's heartbeat keeps its clock.
        ...(owner && owner.sourceId === screen.sourceId ? { simulationOwner: { ...owner, lastSeenAt: now } } : {}),
        screens: {
          ...session.sessionMeta.screens,
          [screen.role]: {
            joinedAt: isNewJoin ? now : existing.joinedAt,
            label: screen.label,
            lastSeenAt: now,
            role: screen.role,
            route: screen.route,
            sourceId: screen.sourceId,
            status: 'ONLINE',
            transport: screen.transport,
            ...(screen.userId ? { userId: screen.userId } : {}),
            ...(screen.userRole ? { userRole: screen.userRole } : {}),
          },
        },
      },
    }

    this.commit(managed, next, { sourceId: screen.sourceId }, 'later')

    if (screen.wantsSimulation) {
      this.claimSimulation(managed, claimant, screen.identity)
    }

    if (isNewJoin) {
      recordTransportEvent('screen_joined', {
        detail: `${screen.label} registered ${screen.transport?.backendSse ?? 'UNKNOWN'} SSE.`,
        role: screen.role,
        route: screen.route,
        sourceId: screen.sourceId,
        transport: 'backend',
      })
      this.db.logAction({
        actor: screen.sourceId,
        detail: screen.label,
        kind: 'screen.joined',
        payload: { role: screen.role, route: screen.route },
        sessionId: managed.id,
      })
    }

    return next.sessionMeta.screens[screen.role]
  }

  // The server chooses which Line Map runs the timetable traffic
  // (simulationOwner.ts): the trainee's own during a run with a trainee,
  // otherwise a free one. Returns whether the window owns it now.
  // `identity`: the lesson and run the claiming window showed. A window still
  // showing an earlier lesson does not take the traffic (OCC-06).
  claimSimulation(managed: ManagedSession, claimant: SimulationClaimant, identity?: LessonIdentity) {
    if (identity && checkLessonIdentity(managed.session, identity)) {
      return false
    }

    if (!this.mayOwnSimulation(managed, claimant)) {
      return false
    }

    const owner = managed.session.sessionMeta.simulationOwner

    if (owner?.sourceId === claimant.sourceId) {
      return true
    }

    this.commit(managed, withSimulationOwner(managed.session, claimant), { sourceId: claimant.sourceId }, 'now')
    this.db.logAction({
      actor: claimant.sourceId,
      detail: owner ? `Taken from ${owner.sourceId}` : claimant.label,
      kind: 'simulation.owner',
      sessionId: managed.id,
    })

    return true
  }

  // Whether this window owns the traffic now or may take it over by the owner
  // rule (simulationOwner.ts). Changes nothing.
  private mayOwnSimulation(managed: ManagedSession, claimant: SimulationClaimant) {
    if (!claimant.sourceId || this.closedSources.has(claimant.sourceId)) {
      return false
    }

    return managed.session.sessionMeta.simulationOwner?.sourceId === claimant.sourceId
      || shouldOwnSimulation(managed.session, claimant, serverNowMs())
  }

  // Keeps the answer under the command's id (commandLedger.ts).
  private recordCommand(
    actor: SessionActor,
    meta: CommandMeta,
    command: SessionCommand,
    managed: ManagedSession,
    result: { accepted: boolean; reason?: string | null },
    error?: CommandRefusalCode,
  ) {
    if (!meta.commandId) {
      return
    }

    this.ledger.record(getCommandKey(actor.id ?? actor.name, meta.commandId), {
      accepted: result.accepted,
      ...(error ? { error } : {}),
      reason: result.reason ?? null,
      sessionId: managed.id,
      type: command.type,
      version: managed.version,
    }, command.type !== 'SIM_UPDATE')
  }

  // A closed window: it gives up the simulation at once and its monitor shows
  // as offline on the console (a lost Line Map is warned of there).
  // A signed-in window saying it closed: only the account the window reported
  // in as (also after a restart: the saved screens and simulation owner say
  // whose it is). 'unknown': no such window; nothing to close.
  closeScreenAs(sourceId: string, userId: string): 'closed' | 'not_yours' | 'unknown' {
    const accounts = new Set<string | undefined>()
    const known = this.sourceAccounts.get(sourceId)

    if (known) {
      accounts.add(known)
    }

    this.sessions.forEach((managed) => {
      Object.values(managed.session.sessionMeta.screens).forEach((screen) => {
        if (screen?.sourceId === sourceId) {
          accounts.add(screen.userId)
        }
      })

      if (managed.session.sessionMeta.simulationOwner?.sourceId === sourceId) {
        accounts.add(managed.session.sessionMeta.simulationOwner.userId)
      }
    })

    if (accounts.size === 0) {
      return 'unknown'
    }

    if ([...accounts].some((account) => account !== userId)) {
      return 'not_yours'
    }

    this.closeScreen(sourceId)

    return 'closed'
  }

  closeScreen(sourceId: string) {
    this.closedSources.add(sourceId)

    // Keep the list short: the oldest closed windows are long gone.
    if (this.closedSources.size > 1000) {
      this.closedSources.delete(this.closedSources.values().next().value!)
    }

    this.sessions.forEach((managed) => {
      const screens = Object.fromEntries(Object.entries(managed.session.sessionMeta.screens).map(([role, screen]) => [
        role,
        screen && screen.sourceId === sourceId ? { ...screen, status: 'OFFLINE' as const } : screen,
      ]))
      const owned = managed.session.sessionMeta.simulationOwner?.sourceId === sourceId
      const offline = Object.values(managed.session.sessionMeta.screens).some((screen) => screen?.sourceId === sourceId && screen.status !== 'OFFLINE')

      if (!owned && !offline) {
        return
      }

      const released = owned ? withoutSimulationOwner(managed.session) : managed.session

      this.commit(managed, { ...released, sessionMeta: { ...released.sessionMeta, screens } }, { sourceId }, 'now')

      if (owned) {
        this.db.logAction({ actor: sourceId, detail: 'Window closed', kind: 'simulation.released', sessionId: managed.id })
      }
    })
  }

  // The trainee pressed Sign out (POST /api/auth/logout): in their exercise
  // they are marked signed out, their windows close and a running lesson
  // pauses with that reason (traineeSignOut.ts), so the trainer is told the
  // actual cause rather than a lost Line Map (R10).
  traineeSignedOut(userId: string, now = serverNowMs()) {
    this.exercises().forEach((managed) => {
      const closed: string[] = []
      const next = signOutTrainee(managed.session, userId, now, closed)

      if (next === managed.session) {
        return
      }

      closed.forEach((sourceId) => this.closedSources.add(sourceId))
      this.commit(managed, finishServerChange(managed.session, next, now), {}, 'now')
      this.db.logAction({ actor: userId, detail: 'Trainee signed out', kind: 'simulation.released', sessionId: managed.id })
    })
  }

  // The server is alive now (a restart holds running clocks at this time).
  recordAlive(now = serverNowMs()) {
    this.db.setAliveAt(now)
  }

  // A clean stop: every running lesson is held and paused before saving, as
  // after a restart, so the trainer resumes it when the server is back.
  holdForShutdown(now = serverNowMs()) {
    this.exercises().forEach((managed) => {
      const held = holdSessionAfterServerStop(managed.session, now)

      if (held !== managed.session) {
        this.commit(managed, finishServerChange(managed.session, held, now), {}, 'now')
      }
    })
    this.recordAlive(now)
  }

  // Keeps the latest monitor launch with the session for the console's diagnostics.
  recordMonitorLaunch(managed: ManagedSession, launch: OccSessionState['sessionMeta']['lastMonitorLaunch']) {
    this.commit(managed, {
      ...managed.session,
      sessionMeta: { ...managed.session.sessionMeta, lastMonitorLaunch: launch },
    }, { sourceId: launch?.sourceId }, 'later')
  }

  // Starts a fresh session in place of the current one (or the first one).
  clearCurrent(sourceId: string) {
    const previous = this.current()

    if (!previous) {
      return this.createFirst(sourceId)
    }

    this.db.logAction({ actor: sourceId, kind: 'session.cleared', sessionId: previous.id })

    return this.replace(previous, createInitialSession(), { keepTrainees: false })
  }

  reportId(managed: ManagedSession) {
    return getRunId(managed.id, managed.session.sessionMeta.startedAt)
  }

  buildReportSummary(managed: ManagedSession): Record<string, unknown> {
    const session = managed.session

    return {
      ...buildScenarioReport(session).archiveSummary,
      completedAt: session.sessionMeta.completedAt,
      exercise: managed.exercise,
      generatedAt: getIsoNow(),
      lifecycle: session.sessionMeta.lifecycle,
      mode: session.trainingMode,
      sessionCode: session.sessionMeta.code,
      sessionId: managed.id,
      startedAt: session.sessionMeta.startedAt,
      trainees: session.trainees.map((trainee) => ({ id: trainee.email, name: trainee.name })),
    }
  }

  // The run's summary, always from the server's own session: saved when the
  // run ends (or is stopped), and as a draft record when notes are first
  // written on a run still going (not in History yet). Notes and sign-off are
  // never touched here (writeRunNotes).
  archiveReport(managed: ManagedSession, { draft = false }: { draft?: boolean } = {}): StoredReport {
    const id = this.reportId(managed)
    const report = this.db.saveReportSummary({ draft, id, summary: this.buildReportSummary(managed) }, managed.id)

    this.db.logAction({ detail: report.id, kind: 'report.archived', sessionId: managed.id })

    return report
  }

  // Every write of a run's notes, from the Report, History or any API, by one
  // rule (R3, OCC-02). The write names the run and the version it was made
  // over; any other version is refused with the record as it now stands, and
  // nothing is written. A sign-off is its own request and signs the exact
  // words and version it writes; only an ended run is signed. Words changed
  // after a sign-off leave the signed version, and who signed it, on record.
  // Unchanged words are no write. A run with no record yet gets one only while
  // it is the run going in an exercise (a draft).
  writeRunNotes(
    { notes, runId, signOff, version }: { notes: string; runId: string; signOff: boolean; version: number },
    signer: Pick<SessionActor, 'id' | 'name'>,
  ): { changed: boolean; record: RunNotesRecord; report: StoredReport | null } | NotesWriteRefusal {
    const stored = this.db.getReport(runId)
    const live = this.exercises().find((managed) => this.reportId(managed) === runId)

    if (!stored && !live) {
      return { error: 'stale_run', message: NOTES_MESSAGES.staleRun }
    }

    if (!stored && !live?.session.sessionMeta.startedAt) {
      return { error: 'no_run', message: NOTES_MESSAGES.noRun }
    }

    const current = stored?.notesVersion ?? 0

    if (version !== current) {
      return { current: this.getRunNotes(runId), error: 'stale_version', message: NOTES_MESSAGES.staleVersion }
    }

    if (signOff && (!stored || stored.draft)) {
      return { current: this.getRunNotes(runId), error: 'not_ended', message: NOTES_MESSAGES.notEnded }
    }

    const changed = notes !== (typeof stored?.notes === 'string' ? stored.notes : '')

    if (!changed && (!signOff || getNotesStatus(current, stored?.signed) === 'signed')) {
      return { changed: false, record: this.getRunNotes(runId), report: stored }
    }

    const base = stored ?? this.archiveReport(live!, { draft: true })
    const at = getIsoNow()
    const next: StoredReport = {
      ...base,
      notes,
      notesVersion: current + 1,
      ...(changed ? { notesSavedAt: at, notesSavedBy: signer.name } : {}),
      ...(signOff ? { signed: { at, by: signer.name, ...(signer.id ? { byId: signer.id } : {}), notes, version: current + 1 } } : {}),
    }
    const sessionId = typeof base.summary.sessionId === 'string' ? base.summary.sessionId : runId.split('#')[0]

    this.db.writeReportNotes(next, sessionId, { at, by: signer.name, byId: signer.id, kind: signOff ? 'signed' : 'saved', notes })
    this.db.logAction({ actor: { id: signer.id, name: signer.name, role: 'trainer' }, detail: runId, kind: signOff ? 'report.signed' : 'report.notes', sessionId })

    return { changed: true, record: this.getRunNotes(runId), report: next }
  }

  // A run's notes as the editors load them: words, version, sign-off and
  // every earlier version.
  getRunNotes(runId: string): RunNotesRecord {
    const stored = this.db.getReport(runId)
    const version = stored?.notesVersion ?? 0
    const signed = stored?.signed ?? null

    return {
      draft: !stored || stored.draft === true,
      exists: Boolean(stored),
      notes: typeof stored?.notes === 'string' ? stored.notes : '',
      revisions: stored ? this.db.listRevisions(runId) : [],
      runId,
      ...(stored?.notesSavedAt ? { savedAt: stored.notesSavedAt } : {}),
      ...(stored?.notesSavedBy ? { savedBy: stored.notesSavedBy } : {}),
      signed,
      status: getNotesStatus(version, signed),
      version,
    }
  }

  flush() {
    this.saveTimers.forEach((timer, id) => {
      clearTimeout(timer)

      const managed = this.sessions.get(id)

      if (managed) {
        this.db.saveSession(managed.session)
      }
    })
    this.saveTimers.clear()
  }

  // Versions start from the clock, so they keep rising across a server restart
  // and screens that stayed open accept the restarted server's session.
  private add(session: OccSessionState, exercise: number): ManagedSession {
    const otherCodes = new Set([...this.sessions.values()].map((managed) => managed.session.sessionMeta.code))
    let code = session.sessionMeta.code

    // Each exercise needs its own code for trainees to type.
    while (otherCodes.has(code)) {
      code = createSessionCode()
    }

    const numbered: OccSessionState = { ...session, sessionMeta: { ...session.sessionMeta, code, exercise } }
    const managed: ManagedSession = { exercise, id: getSessionId(numbered), session: numbered, version: serverNowMs() }

    this.sessions.set(managed.id, managed)

    return managed
  }

  // A whole-session reset gives the exercise a new session and code; its trainees stay in it.
  private replace(previous: ManagedSession, session: OccSessionState, options: { keepTrainees?: boolean } = {}): ManagedSession {
    this.saveNow(previous)
    this.sessions.delete(previous.id)

    const managed = this.add(
      options.keepTrainees === false ? session : { ...session, trainees: previous.session.trainees },
      previous.exercise,
    )

    if (this.currentId === previous.id) {
      this.currentId = managed.id
      this.db.setCurrentSession(managed.session)
    } else {
      this.db.setSecondSession(managed.session)
    }

    this.realtime.moveClients(previous.id, managed.id)
    this.db.logAction({ detail: managed.session.sessionMeta.code, kind: 'session.created', sessionId: managed.id })
    recordTransportEvent('session_reset', { detail: `New session ${managed.session.sessionMeta.code}.`, transport: 'backend' })

    return managed
  }

  private commit(
    managed: ManagedSession,
    next: OccSessionState,
    meta: { commandId?: string; sourceId?: string },
    persist: 'later' | 'now',
  ): SessionUpdateMessage | null {
    const delta = createSessionDelta(managed.session, next)

    managed.session = next

    if (!delta) {
      return null
    }

    const message: SessionUpdateMessage = {
      baseVersion: managed.version,
      ...(meta.commandId ? { commandId: meta.commandId } : {}),
      delta,
      serverNow: serverNowMs(),
      sessionId: managed.id,
      ...(meta.sourceId ? { sourceId: meta.sourceId } : {}),
      type: 'session:update',
      version: managed.version + 1,
    }

    managed.version = message.version
    this.realtime.send(managed.id, message)

    if (persist === 'now') {
      this.saveNow(managed)
    } else if (!this.saveTimers.has(managed.id)) {
      this.saveTimers.set(managed.id, setTimeout(() => this.saveNow(managed), SAVE_DELAY_MS))
    }

    return message
  }

  private saveNow(managed: ManagedSession) {
    const timer = this.saveTimers.get(managed.id)

    if (timer) {
      clearTimeout(timer)
      this.saveTimers.delete(managed.id)
    }

    this.db.saveSession(managed.session)
  }
}
