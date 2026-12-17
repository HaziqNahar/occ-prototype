import { normalizeNelTimetableName } from '../data/nelTimetable'
import type { NelTimetableName } from '../data/nelTimetable'
import { appendScenarioEvidence, createScenarioEvidence } from '../scenario'
import { clearPreviousScenarioRun, createResetSessionState } from '../sessionState'
import {
  applyTrainingScenarioRuntimeEvent,
  armTrainingScenario,
  completeTrainingScenarioDefinitionTask,
  createTrainingScenarioLoadSession,
  findTrainingScenarioDefinition,
  getTrainingScenarioCompletionBlockers,
  getTrainingScenarioDefinition,
  pickRandomFaultLocation,
  resetTrainingScenarioRuntime,
} from '../trainingScenarios'
import type { FaultLocation } from '../training-scenarios/faultLocation'
import { applyScenarioStartFleetRoutes, clearRunFleetRoutes } from '../training-scenarios/fleetRoutes'
import { LESSON_TIMETABLE } from '../training-scenarios/launchLessonTrains'
import { advanceTimedLesson, getTimedLesson, hasFixedLessonTime, prepareTimedLesson, startTimedLesson } from '../training-scenarios/timedLesson'
import type { TrainingScenarioKind } from '../training-scenarios/types'
import type { OccSessionState, TrainingMode } from '../types'
import { getNotFinishedLine } from '../training-scenarios/notFinished'
import { isLineMapNeededToResume, LINE_MAP_STILL_LOST_REASON } from './lineMapLost'
import { isTraineeSignedOut, TRAINEE_SIGNED_OUT_NOTE } from './traineeSignOut'
import { createTimetableStateAt } from '../screens/line-map/timetablePlaybackController'
import { getServerControlledTrainIds } from '../training-scenarios/trainMovement'
import { getTimetableClockNow } from '../timetableClockState'
import { checkRunPhaseGuard, isRunActive } from './runGuards'
import { appendRunControlEvidence, canTransitionRun, transitionRun } from './runState'
import type { SessionCommandResult } from './types'

// Trainer console commands: load, start, pause/resume/complete, confirm
// steps, reset. The run's phase and clock change only through runState.ts.

const CONSOLE = 'IOS Scenario Runtime'

const accepted = (session: OccSessionState): SessionCommandResult => ({ accepted: true, session })
// A refused trainer command leaves the session as it was: the reason goes back
// to the console that sent it, not into the notice the trainee's screens show.
const refused = (current: OccSessionState, guarded: OccSessionState): SessionCommandResult => ({
  accepted: false,
  reason: guarded.scenarioNotice.text,
  session: current,
})

export const TRAINING_MODES: readonly TrainingMode[] = ['PRACTICE', 'ASSESSMENT', 'PLAYER']
const SCENARIO_KINDS: readonly TrainingScenarioKind[] = [
  'TRAIN_LAUNCH',
  'TRAIN_WITHDRAWAL',
  'DOOR_FAULT',
  'PSD_FAULT',
  'SERVICE_DISRUPTION',
  'UNSCHEDULED_WITHDRAWAL',
]

export function isTrainingMode(value: unknown): value is TrainingMode {
  return TRAINING_MODES.includes(value as TrainingMode)
}

export function isTrainingScenarioKind(value: unknown): value is TrainingScenarioKind {
  return SCENARIO_KINDS.includes(value as TrainingScenarioKind)
}

// Run time target, mm:ss.
export function isScenarioDuration(value: unknown): value is string {
  return typeof value === 'string' && /^\d{2}:[0-5]\d$/.test(value) && value !== '00:00'
}

// Switching timetable rebuilds the trains, but the class is the same session:
// keep the joined trainees, the code they joined with and the screens.
function keepSessionPeople(reset: OccSessionState, loaded: OccSessionState): OccSessionState {
  return {
    ...reset,
    sessionMeta: {
      ...reset.sessionMeta,
      code: loaded.sessionMeta.code,
      createdAt: loaded.sessionMeta.createdAt,
      screens: loaded.sessionMeta.screens,
    },
    trainees: loaded.trainees,
    trainingAids: loaded.trainingAids,
  }
}

// Moves, hand-set destinations and routing modes belong to one run.
function clearRunMoves(session: OccSessionState): OccSessionState {
  return {
    ...session,
    routeControlModes: {},
    trains: session.trains.map((train) => {
      if (!train.movement && !train.arrivalDestination) {
        return train
      }

      const next = { ...train, ...(train.movement ? { isMoving: false } : {}) }

      delete next.movement
      delete next.arrivalDestination
      return next
    }),
  }
}

// The line as a new session has it: every train off the map at its roster
// place, the planned timetable, no route or platform door set.
function withCleanLine(session: OccSessionState, clean: OccSessionState): OccSessionState {
  return {
    ...session,
    lineMap: clean.lineMap,
    timetableRows: clean.timetableRows,
    trains: clean.trains,
  }
}

export function loadScenario(
  loaded: OccSessionState,
  options: {
    duration: string
    faultLocation?: FaultLocation
    incident: string
    kind: TrainingScenarioKind
    timetableName: NelTimetableName
    trainingMode: TrainingMode
  },
  now: number,
): SessionCommandResult {
  const definition = findTrainingScenarioDefinition(options.kind, options.incident)
  const lesson = getTimedLesson(definition.id)
  const timedLesson = Boolean(lesson)
  // A timed lesson always runs on the timetable its trains come from.
  const timetableName = timedLesson ? LESSON_TIMETABLE : normalizeNelTimetableName(options.timetableName)
  // A different timetable changes the train roster, so start from a clean
  // session. The run before is stopped first: its moves, hand-set
  // destinations and routing modes do not carry into this one.
  const base = loaded.timetableName === timetableName
    ? clearRunFleetRoutes(clearPreviousScenarioRun(clearRunMoves(loaded)))
    : keepSessionPeople(
        createResetSessionState(options.trainingMode, now, (loaded.scenarioRevision ?? 0) + 1, timetableName),
        loaded,
      )
  // A timed lesson's line is worked out afresh for its start time: no train,
  // trip, route or timetable mark from before the Load carries into it (P0,
  // 17 Dec 2026). The exercise, its people and the history stay.
  const start = timedLesson ? withCleanLine(base, createResetSessionState(options.trainingMode, now, 0, timetableName)) : base
  // Each run puts the fault on a different train, station and bound.
  const chosen = applyScenarioStartFleetRoutes(createTrainingScenarioLoadSession(
    { ...start, trainingMode: options.trainingMode },
    definition.kind,
    definition.incident,
    { faultLocation: options.faultLocation ?? pickRandomFaultLocation(base) },
  ), definition.kind)
  // Loaded, not started: the trainee can open the monitors; the run (and its
  // clock) starts with the trainer's Start. A timed lesson's timetable stops
  // where it is; any other scenario's timetable runs live.
  // A lesson with its own time (a timed lesson's deadlines, the Train Door
  // Fault's 2 minutes) keeps its definition's duration, whatever was sent:
  // the console does not show a time target for it (OCC-09, OCC-10).
  const duration = hasFixedLessonTime(definition.id) ? definition.duration : options.duration
  const ready = transitionRun({
    ...chosen,
    activeScenario: { ...chosen.activeScenario, duration },
  }, { startSeconds: lesson?.startSeconds, timedLesson, type: 'LOAD' }, { now })

  return accepted(lesson ? prepareTimedLesson(showLessonStartLine(ready, now)) : ready)
}

// A loaded lesson shows the line as it is at the lesson's start time (Haziq,
// 16 Dec 2026): the timetable put on the map by the playback's own steps
// (createTimetableStateAt), the lesson trains off the map until their time
// (as at Start), and the SOP's fleeted route still set and fleeted.
let lessonStartTrafficOn = true

// Tests only: a server test with no Line Map (so no timetable playback to move
// the traffic on) loads a lesson onto an empty line, as before (on again at its end).
export function setLessonStartTrafficForTests(on: boolean) {
  lessonStartTrafficOn = on
}

function showLessonStartLine(ready: OccSessionState, now: number): OccSessionState {
  if (!lessonStartTrafficOn) {
    return ready
  }

  const lessonTrainIds = new Set([
    ...(getTimedLesson(ready.activeScenario.id)?.trains.map((train) => train.trainId) ?? []),
    ...getServerControlledTrainIds(ready),
  ])
  const withoutLessonTrains = startTimedLesson(ready)

  return createTimetableStateAt(withoutLessonTrains, getTimetableClockNow(ready.timetableClock, now), lessonTrainIds)
}

// Start: the run begins and its time counts from now. The incident happens
// (armTrainingScenario). A timed lesson's timetable jumps to the lesson's
// start time and runs at real speed.
export function startScenario(current: OccSessionState, now: number): SessionCommandResult {
  if (!canTransitionRun(current, 'START')) {
    return { accepted: false, reason: 'No loaded scenario is waiting to start.', session: current }
  }

  const definition = getTrainingScenarioDefinition(current.activeScenario.id)
  const lesson = getTimedLesson(definition.id)
  const started = transitionRun(
    appendRunControlEvidence(current, 'Scenario start', `${definition.title} started by the trainer.`),
    { startSeconds: lesson?.startSeconds, type: 'START' },
    { now },
  )
  const armed = armTrainingScenario(started, now)

  return accepted(lesson ? advanceTimedLesson(startTimedLesson(armed), now) : armed)
}

function pauseOrResume(current: OccSessionState, action: 'PAUSE' | 'RESUME', now: number): SessionCommandResult {
  // A lesson resumes only with its trainee signed in and their Line Map back,
  // whatever paused it (R9, R10): otherwise it would pause again at once.
  if (action === 'RESUME' && isRunActive(current) && isTraineeSignedOut(current)) {
    return { accepted: false, reason: TRAINEE_SIGNED_OUT_NOTE, session: current }
  }

  if (action === 'RESUME' && isLineMapNeededToResume(current, now)) {
    return { accepted: false, reason: LINE_MAP_STILL_LOST_REASON, session: current }
  }

  const definition = getTrainingScenarioDefinition(current.activeScenario.id)
  const noticeText = `${definition.title} ${action === 'PAUSE' ? 'paused' : 'resumed'} by the trainer.`
  const recorded: OccSessionState = {
    ...appendRunControlEvidence(current, action === 'PAUSE' ? 'Run paused' : 'Run resumed', noticeText),
    scenarioNotice: { text: noticeText, tone: 'info' },
  }

  return accepted(transitionRun(recorded, action === 'PAUSE' ? { reason: 'TRAINER', type: 'PAUSE' } : { type: 'RESUME' }, { now }))
}

// Complete always ends the run. Every step done is a Pass; steps still open
// are recorded Not done and the result is Stopped (the trainer ended it before
// it finished). The console asks first when steps are open.
function completeRun(current: OccSessionState, now: number): SessionCommandResult {
  const openSteps = getTrainingScenarioCompletionBlockers(current)
  // The trainer's review step counts only where the scenario allows it now.
  const review = applyTrainingScenarioRuntimeEvent(current, { source: CONSOLE, type: 'SCENARIO_REVIEWED' })
  const reviewed = review.allowed ? review.next : current
  const detail = openSteps.length > 0
    ? `Ended by the trainer. ${getNotFinishedLine(current)}`
    : 'Ended by the trainer. Every step done.'
  const ended = transitionRun(appendRunControlEvidence(reviewed, 'Run completed', detail), {
    outcome: openSteps.length === 0
      ? { openStepIds: [], reason: 'COMPLETED', result: 'PASS' }
      : { openStepIds: openSteps.map((task) => task.id), reason: 'STOPPED', result: 'STOPPED' },
    type: 'END',
  }, { now })

  return accepted({
    ...ended,
    scenarioNotice: { text: openSteps.length === 0 ? 'Lesson ended: Pass.' : 'Lesson ended: Stopped.', tone: 'info' },
  })
}

export function setScenarioState(current: OccSessionState, action: 'PAUSE' | 'RESUME' | 'COMPLETE', now: number): SessionCommandResult {
  const refusal = checkRunPhaseGuard(current, { state: action, type: 'SET_SCENARIO_STATE' }, { name: CONSOLE, role: 'trainer' })

  if (refusal) {
    return { accepted: false, reason: refusal, session: current }
  }

  return action === 'COMPLETE' ? completeRun(current, now) : pauseOrResume(current, action, now)
}

// The trainer confirms a step they observed (a call, a radio message). It goes
// to the console's Live feed only; a paused run stays paused.
export function confirmTask(current: OccSessionState, taskId: string): SessionCommandResult {
  const refusal = checkRunPhaseGuard(current, { label: '', taskId, type: 'CONFIRM_TASK' }, { name: CONSOLE, role: 'trainer' })

  if (refusal) {
    return { accepted: false, reason: refusal, session: current }
  }

  const guard = completeTrainingScenarioDefinitionTask(current, taskId, CONSOLE)

  return guard.allowed ? accepted(guard.next) : refused(current, guard.next)
}

// The trainer's Tips switch. Tips never show in Assessment or Player, so the
// switch only exists for Practice runs.
export function setTrainingAids(current: OccSessionState, enabled: boolean): SessionCommandResult {
  if (current.trainingMode !== 'PRACTICE') {
    return { accepted: false, reason: 'Tips are only for Practice runs.', session: current }
  }

  if (current.trainingAids === enabled) {
    return accepted(current)
  }

  return accepted({
    ...current,
    evidenceLog: appendScenarioEvidence(
      current.evidenceLog,
      createScenarioEvidence(CONSOLE, `Tips ${enabled ? 'on' : 'off'}`, 'info', `Tips switched ${enabled ? 'on' : 'off'} by the trainer.`),
    ),
    trainingAids: enabled,
  })
}

export function resetScenario(current: OccSessionState, now: number): SessionCommandResult {
  return accepted(resetTrainingScenarioRuntime(current, now))
}

// A whole new session: new code, nobody joined, trains at baseline.
export function resetSession(current: OccSessionState, trainingMode: TrainingMode, timetableName: NelTimetableName, now: number): SessionCommandResult {
  return accepted(createResetSessionState(
    trainingMode,
    now,
    (current.scenarioRevision ?? 0) + 1,
    normalizeNelTimetableName(timetableName),
  ))
}
