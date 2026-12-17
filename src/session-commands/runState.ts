import { appendScenarioEvidence, createScenarioEvidence } from '../scenario'
import {
  getTimetableClockSeconds,
  holdTimetableClock,
  runTimetableClockFrom,
} from '../timetableClockState'
import { DEFAULT_TIMETABLE_CLOCK_STATE } from '../timetableClockState'
import { createRunLedger, getRunLedger } from '../training-scenarios/runLedger'
import type { OccSessionMeta, OccSessionState, RunOutcome, RunPause, SessionLifecycle } from '../types'

// The run's phase, in one place. Only transitionRun writes the phase
// (scenarioMode), the run's timings (sessionMeta lifecycle, startedAt,
// pausedAt, pausedSeconds, completedAt), the lesson clock, the pause reason
// and the run's result; it changes the clock in the same step as the phase.
//
//   LOAD    any               -> READY    clock: lesson HELD at its start, other LIVE; ledger emptied
//   START   READY             -> RUNNING  clock runs x1 (lesson: from its start time)
//   PAUSE   RUNNING           -> PAUSED   clock HELD at this instant's reading
//   RESUME  PAUSED            -> RUNNING  clock runs x1 from the held reading
//   END     RUNNING, PAUSED   -> COMPLETE clock HELD; result fixed in the ledger
//   STOP    any               -> IDLE     clock LIVE; ledger emptied

export type RunTransition =
  | { startSeconds?: number; timedLesson: boolean; type: 'LOAD' }
  // A timed lesson's clock jumps to its start time; any other run's clock
  // runs on from the time of day at Start.
  | { startSeconds?: number; type: 'START' }
  | { reason: RunPause['reason']; type: 'PAUSE' }
  | { type: 'RESUME' }
  | { outcome: Omit<RunOutcome, 'at' | 'simSeconds'>; seconds?: number; type: 'END' }
  | { type: 'STOP' }

export type RunTransitionContext = {
  now: number
}

const PHASE_AFTER = {
  END: 'COMPLETE',
  LOAD: 'READY',
  PAUSE: 'PAUSED',
  RESUME: 'RUNNING',
  START: 'RUNNING',
  STOP: 'IDLE',
} as const

const LIFECYCLE_AFTER: Record<RunTransition['type'], SessionLifecycle> = {
  END: 'COMPLETE',
  LOAD: 'CREATED',
  PAUSE: 'PAUSED',
  RESUME: 'RUNNING',
  START: 'RUNNING',
  STOP: 'CREATED',
}

// Whether the transition may happen from the run's phase now.
export function canTransitionRun(session: Pick<OccSessionState, 'scenarioMode'>, type: RunTransition['type']) {
  switch (type) {
    case 'START':
      return session.scenarioMode === 'READY'
    case 'PAUSE':
      return session.scenarioMode === 'RUNNING'
    case 'RESUME':
      return session.scenarioMode === 'PAUSED'
    case 'END':
      return session.scenarioMode === 'RUNNING' || session.scenarioMode === 'PAUSED'
    default:
      return true
  }
}

const iso = (ms: number) => new Date(ms).toISOString()

function getOpenPauseSeconds(meta: OccSessionMeta, now: number) {
  const pausedAtMs = meta.pausedAt ? Date.parse(meta.pausedAt) : Number.NaN

  return Number.isFinite(pausedAtMs) ? Math.max(0, now - pausedAtMs) / 1000 : 0
}

function nextMeta(meta: OccSessionMeta, transition: RunTransition, now: number): OccSessionMeta {
  const lifecycle = LIFECYCLE_AFTER[transition.type]
  const simEpoch = (meta.simEpoch ?? 0) + (transition.type === 'LOAD' || transition.type === 'START' || transition.type === 'STOP' ? 1 : 0)

  switch (transition.type) {
    case 'LOAD':
    case 'STOP':
      return { ...meta, completedAt: undefined, lifecycle, pausedAt: undefined, pausedSeconds: undefined, simEpoch, startedAt: undefined }
    case 'START':
      return { ...meta, completedAt: undefined, lifecycle, pausedAt: undefined, pausedSeconds: undefined, simEpoch, startedAt: iso(now) }
    case 'PAUSE':
      return { ...meta, lifecycle, pausedAt: meta.pausedAt ?? iso(now), simEpoch }
    case 'RESUME':
    case 'END':
      return {
        ...meta,
        ...(transition.type === 'END' ? { completedAt: meta.completedAt ?? iso(now) } : {}),
        lifecycle,
        pausedAt: undefined,
        pausedSeconds: meta.pausedAt ? (meta.pausedSeconds ?? 0) + getOpenPauseSeconds(meta, now) : meta.pausedSeconds,
        simEpoch,
      }
  }
}

function nextClock(session: OccSessionState, transition: RunTransition, now: number) {
  const reading = getTimetableClockSeconds(session.timetableClock, now)

  switch (transition.type) {
    case 'LOAD':
      // A lesson loads held at its start time, its line shown as it is then.
      return transition.timedLesson ? holdTimetableClock(transition.startSeconds ?? reading) : DEFAULT_TIMETABLE_CLOCK_STATE
    case 'START':
      return runTimetableClockFrom(transition.startSeconds ?? reading, now)
    case 'PAUSE':
      return holdTimetableClock(reading)
    case 'RESUME':
      return runTimetableClockFrom(reading, now)
    case 'END':
      return holdTimetableClock(transition.seconds ?? reading)
    case 'STOP':
      return DEFAULT_TIMETABLE_CLOCK_STATE
  }
}

const RUN_CONTROL_SOURCE = 'IOS Scenario Runtime'

// A run-control row for the console's Live feed (never the SCADA monitors).
export function appendRunControlEvidence(session: OccSessionState, action: string, detail: string): OccSessionState {
  return {
    ...session,
    evidenceLog: appendScenarioEvidence(session.evidenceLog, { ...createScenarioEvidence(RUN_CONTROL_SOURCE, action, 'info', detail), kind: 'run-control' }),
  }
}

// Applies a run transition. Returns the session unchanged when the run's phase
// does not allow it (callers check canTransitionRun to give a reason).
export function transitionRun(session: OccSessionState, transition: RunTransition, { now }: RunTransitionContext): OccSessionState {
  if (!canTransitionRun(session, transition.type)) {
    return session
  }

  const timetableClock = nextClock(session, transition, now)
  const next: OccSessionState = {
    ...session,
    scenarioMode: PHASE_AFTER[transition.type],
    sessionMeta: nextMeta(session.sessionMeta, transition, now),
    timetableClock,
  }

  if (transition.type === 'PAUSE') {
    next.runPause = { at: now, reason: transition.reason, simSeconds: getTimetableClockSeconds(timetableClock, now) }
  } else {
    delete next.runPause
  }

  if (transition.type === 'LOAD' || transition.type === 'STOP') {
    next.runLedger = createRunLedger()
  }

  if (transition.type === 'END') {
    next.runLedger = {
      ...getRunLedger(session),
      outcome: { ...transition.outcome, at: now, simSeconds: getTimetableClockSeconds(timetableClock, now) },
    }
    // The run's end stops the trains where they are (Haziq, 11 Dec): no move
    // goes on, and with the clock held the timetable traffic stands still.
    next.trains = session.trains.map((train) => {
      if (!train.movement && !train.isMoving) {
        return train
      }

      const stopped = { ...train, isMoving: false }

      delete stopped.movement
      return stopped
    })
  }

  return next
}

// The fields only transitionRun may write, as they are now.
export function getRunPhaseFields(session: OccSessionState) {
  const { completedAt, lifecycle, pausedAt, pausedSeconds, startedAt } = session.sessionMeta

  return {
    completedAt,
    lifecycle,
    outcome: session.runLedger?.outcome,
    pausedAt,
    pausedSeconds,
    runPause: session.runPause,
    scenarioMode: session.scenarioMode,
    startedAt,
    timetableClock: session.timetableClock,
  }
}

// Puts back the run's phase, timings, clock and result after a command that
// is not a run control (belt and braces: no other code may move them).
export function keepRunPhase(before: OccSessionState, after: OccSessionState): OccSessionState {
  const fields = getRunPhaseFields(before)
  const now = getRunPhaseFields(after)

  if (
    fields.scenarioMode === now.scenarioMode
    && fields.lifecycle === now.lifecycle
    && fields.startedAt === now.startedAt
    && fields.pausedAt === now.pausedAt
    && fields.pausedSeconds === now.pausedSeconds
    && fields.completedAt === now.completedAt
    && fields.runPause === now.runPause
    && fields.outcome === now.outcome
    && fields.timetableClock === now.timetableClock
  ) {
    return after
  }

  const restored: OccSessionState = {
    ...after,
    runLedger: { ...getRunLedger(after), outcome: fields.outcome },
    scenarioMode: fields.scenarioMode,
    sessionMeta: {
      ...after.sessionMeta,
      completedAt: fields.completedAt,
      lifecycle: fields.lifecycle,
      pausedAt: fields.pausedAt,
      pausedSeconds: fields.pausedSeconds,
      startedAt: fields.startedAt,
    },
    timetableClock: fields.timetableClock,
  }

  if (fields.runPause) {
    restored.runPause = fields.runPause
  } else {
    delete restored.runPause
  }

  if (!fields.outcome) {
    delete restored.runLedger.outcome
  }

  return restored
}
