import { getLessonIdentity } from '../runWindows'
import type { LessonIdentity } from '../runWindows'
import type { OccSessionState } from '../types'
import type { SessionActor, SessionCommand } from './types'

// A run in progress: started and not yet completed or stopped.
export function isRunActive(session: Pick<OccSessionState, 'scenarioMode'>) {
  return session.scenarioMode === 'RUNNING' || session.scenarioMode === 'PAUSED'
}

// Commands that end a trainee's run without completing it. The server saves
// that run to History as not completed before applying them (a run without a
// trainee, such as Player playback, is not kept).
export function endsRunUnfinished(session: OccSessionState, command: SessionCommand) {
  return isRunActive(session)
    && session.trainees.length > 0
    && (command.type === 'RESET_SCENARIO' || command.type === 'LOAD_SCENARIO' || command.type === 'RESET_SESSION')
}

// A command, train-movement patch or simulation claim made for a lesson or
// run that has since been replaced (OCC-06). The server checks this before
// anything else, so it changes nothing.
export const STALE_LESSON_REASON = 'This was for an earlier lesson. Nothing was changed.'
export const RUN_STARTED_SINCE_REASON = 'The run started after this was sent. Nothing was changed.'
export const STALE_RUN_REASON = 'That run has ended. Nothing was changed.'
// A request without the lesson and run: a page from an older build.
export const OUTDATED_CLIENT_REASON = 'This page is out of date. Reload it.'

// Whether `identity` (what the sender's screen showed) is the lesson and run
// now loaded. Returns the refusal, or null.
export function checkLessonIdentity(
  session: Pick<OccSessionState, 'scenarioRevision' | 'sessionMeta' | 'trainees'>,
  identity: LessonIdentity,
): string | null {
  const current = getLessonIdentity(session)

  if (identity.lessonKey !== current.lessonKey) {
    return STALE_LESSON_REASON
  }

  if (identity.runId !== current.runId) {
    return identity.runId.endsWith('#not-started') ? RUN_STARTED_SINCE_REASON : STALE_RUN_REASON
  }

  return null
}

export const NO_TRAINEE_REASON = 'Assign a trainee or wait for one to join first.'
export const TRAINER_END_RUN_REASON = 'Stop or complete the run first.'
export const TRAINEE_END_RUN_REASON = 'Your trainer must end the run first.'
export const NOT_STARTED_TRAINEE_REASON = 'Wait for your trainer to start the run.'

export const PAUSED_TRAINEE_REASON = 'Paused by your trainer.'
export const RESTART_PAUSED_REASON = 'Paused. The system restarted.'
export const PAUSED_TRAINER_REASON = 'The run is paused.'
// Paused by the server (a lost Line Map or connection, a sign-out), not by the trainer.
export const PAUSED_LESSON_REASON = 'The lesson is paused.'
export const RUN_ENDED_REASON = 'The run has ended.'
export const NOT_STARTED_REASON = 'Press Start first.'
export const NO_SCENARIO_REASON = 'No scenario is loaded.'

// Commands that are not operator actions on a monitor: joining and leaving
// (checked below), the timetable view and the timetable traffic (checked by
// the clock: applySessionCommand).
const PHASE_FREE_COMMANDS = new Set<SessionCommand['type']>([
  'SET_TIMETABLE_VIEW',
  'SIM_UPDATE',
  'TRAINEE_JOIN',
  'TRAINEE_LEAVE',
])

// The trainer's run controls, by phase (design B.2). Load, Stop, Reset
// session, Assign and the Aids switch work in every phase.
function checkTrainerRunControl(session: OccSessionState, command: SessionCommand): string | null {
  const phase = session.scenarioMode
  const action = command.type === 'SET_SCENARIO_STATE' ? command.state : command.type

  if (action === 'START_SCENARIO') {
    return phase === 'READY' ? null : phase === 'COMPLETE' ? RUN_ENDED_REASON : phase === 'IDLE' ? NO_SCENARIO_REASON : 'The run has already started.'
  }

  if (action !== 'PAUSE' && action !== 'RESUME' && action !== 'COMPLETE' && action !== 'CONFIRM_TASK') {
    return null
  }

  switch (phase) {
    case 'IDLE':
      return NO_SCENARIO_REASON
    case 'READY':
      return NOT_STARTED_REASON
    case 'COMPLETE':
      return RUN_ENDED_REASON
    case 'RUNNING':
      return action === 'RESUME' ? 'The run is not paused.' : null
    case 'PAUSED':
      return action === 'PAUSE' ? 'Already paused.' : null
  }
}

// The run's phase guard, checked inside applySessionCommand before a command
// runs, so a screen's own preview and the server always agree. A refusal here
// is answered to the sender; it is not a wrong action and costs nothing.
// Returns the refusal, or null.
export function checkRunPhaseGuard(session: OccSessionState, command: SessionCommand, actor: SessionActor): string | null {
  if (isTrainerRunCommand(command.type)) {
    return actor.role === 'trainer' ? checkTrainerRunControl(session, command) : null
  }

  if (PHASE_FREE_COMMANDS.has(command.type) || isTrainerOnlyCommand(command.type)) {
    return null
  }

  const trainee = actor.role === 'trainee'

  switch (session.scenarioMode) {
    case 'READY':
      return trainee ? NOT_STARTED_TRAINEE_REASON : NOT_STARTED_REASON
    case 'PAUSED':
      return trainee ? getPausedTraineeRefusal(session.runPause?.reason) : PAUSED_TRAINER_REASON
    case 'COMPLETE':
      return RUN_ENDED_REASON
    default:
      return null
  }
}

// A monitor command refused while paused, as the trainee reads it: only the
// trainer's own Pause is put down to the trainer (R11).
function getPausedTraineeRefusal(reason: NonNullable<OccSessionState['runPause']>['reason'] | undefined) {
  if (reason === 'SERVER_RESTART') return RESTART_PAUSED_REASON
  return reason === undefined || reason === 'TRAINER' ? PAUSED_TRAINEE_REASON : PAUSED_LESSON_REASON
}

const TRAINER_RUN_COMMANDS = new Set<SessionCommand['type']>(['CONFIRM_TASK', 'SET_SCENARIO_STATE', 'START_SCENARIO'])
const TRAINER_ONLY_COMMANDS = new Set<SessionCommand['type']>(['ASSIGN_TRAINEE', 'LOAD_SCENARIO', 'RESET_SCENARIO', 'RESET_SESSION', 'SET_TRAINING_AIDS'])

function isTrainerRunCommand(type: SessionCommand['type']) {
  return TRAINER_RUN_COMMANDS.has(type)
}

function isTrainerOnlyCommand(type: SessionCommand['type']) {
  return TRAINER_ONLY_COMMANDS.has(type)
}

// The run's guardrails, checked by the server before a command is applied:
// the phase guard, and what needs the other exercise.
// `traineeRunElsewhere` is true when the trainee a join or assign would move
// is in the other exercise's active run. Returns the refusal, or null.
export function checkRunGuard(
  session: OccSessionState,
  command: SessionCommand,
  actor: SessionActor,
  traineeRunElsewhere = false,
): string | null {
  const phaseRefusal = checkRunPhaseGuard(session, command, actor)

  if (phaseRefusal) {
    return phaseRefusal
  }

  switch (command.type) {
    case 'LOAD_SCENARIO':
      // Player mode is playback for review, without a trainee.
      return command.trainingMode !== 'PLAYER' && session.trainees.length === 0 ? NO_TRAINEE_REASON : null
    case 'TRAINEE_LEAVE':
      if (!isRunActive(session) || !session.trainees.some((trainee) => trainee.email === command.traineeId)) return null
      return actor.role === 'trainee' ? TRAINEE_END_RUN_REASON : TRAINER_END_RUN_REASON
    case 'TRAINEE_JOIN':
    case 'ASSIGN_TRAINEE':
      if (!traineeRunElsewhere) return null
      return actor.role === 'trainee' ? TRAINEE_END_RUN_REASON : `That trainee's run in the other exercise is still going. ${TRAINER_END_RUN_REASON}`
    default:
      return null
  }
}

export const NOT_STARTED_NEUTRAL_REASON = 'The run has not started.'

// Why a monitor command (a call) cannot be sent in the run's current phase,
// worded for whoever is at the monitor: the dialog disables Send and says so.
// Mirrors checkRunPhaseGuard; null when the server would take it.
export function getMonitorCommandBlockedReason(session: Pick<OccSessionState, 'scenarioMode'>): string | null {
  switch (session.scenarioMode) {
    case 'READY':
      return NOT_STARTED_NEUTRAL_REASON
    case 'PAUSED':
      return PAUSED_TRAINER_REASON
    case 'COMPLETE':
      return RUN_ENDED_REASON
    default:
      return null
  }
}
