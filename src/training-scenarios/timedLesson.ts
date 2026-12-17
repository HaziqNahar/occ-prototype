import { normalizeLineMapRuntimeState } from '../screens/line-map/lineMapRuntimeState'
import { clearTrainOwnedRoutePlaybackState } from '../screens/line-map/trainRoutePlaybackState'
import { getTimetableClockSeconds } from '../timetableClockState'
import type { OccSessionState, TrainState } from '../types'
import { clearTrainRecovery } from './actionNeeded'
import { canLaunchLessonTrainAppear, stageLaunchLessonTrainAtRt1 } from './launchLesson'
import { formatLessonTime, getLaunchTrainAppearSeconds, launchLessons } from './launchLessonTrains'
import { DOOR_FAULT_LESSON_ID } from './doorFaultLesson'
import { failLesson, passLesson } from './lessonEnd'
import { getHeldLaunchText, hasLaunchTrainStopped } from './lessonScoring'
import type { TimedLessonTrain } from './launchLessonTrains'
import { LAUNCH_DEADLINE_STEP_ID, WITHDRAWAL_DEADLINE_STEP_ID } from './lessons'
import { isRunLedgerStepDone } from './runLedger'
import {
  canWithdrawalLessonTrainAppear,
  getWithdrawalTrainAppearSeconds,
  stageWithdrawalLessonTrainAtPgc,
} from './withdrawalLesson'
import { withdrawalLessons } from './withdrawalLessonTrains'
import type { WithdrawalLessonTrain } from './withdrawalLessonTrains'

// A timed lesson while it runs, whatever its kind: when each train appears,
// the line that fails the run, and the moment the lesson passes by itself.
// Launch trains appear at RT1, withdrawal trains at PGC NB (launchLesson.ts,
// withdrawalLesson.ts). Lesson time is the session's clock read at the
// server's time; nothing here reads a PC clock.

export type TimedLesson = {
  // Can this train appear now (its kind's own rule; one train at RT1 / PGC NB)?
  canAppear: (session: OccSessionState, train: TimedLessonTrain) => boolean
  // The step that frees the next train (it departed), suffixed with the train ("-313").
  deadlineStepId: string
  // The Fail's reason: "313 late: 314 held", "336 late: 338 held at PGC NB".
  failText: (train: TimedLessonTrain) => string
  // Launch: exactly at the line is on time, a moment later is the Fail.
  // Withdrawal: the train must be away before the line.
  failsAfterLine: boolean
  // The train did what its Fail line asks, but after the line (a launch train's
  // recorded stop time).
  isLate: (session: OccSessionState, train: TimedLessonTrain) => boolean
  id: string
  // Has the train done what its Fail line asks (a launch train stopped at SKG
  // NB, a withdrawal train departed PGC NB)?
  isDone: (session: OccSessionState, trainId: string) => boolean
  appearSeconds: (train: TimedLessonTrain) => number
  stage: (session: OccSessionState, trainId: string) => OccSessionState
  startSeconds: number
  trains: readonly TimedLessonTrain[]
}

const timedLessons: readonly TimedLesson[] = [
  ...launchLessons.map((lesson) => ({
    appearSeconds: getLaunchTrainAppearSeconds,
    canAppear: canLaunchLessonTrainAppear,
    deadlineStepId: LAUNCH_DEADLINE_STEP_ID,
    failText: (train: TimedLessonTrain) => getHeldLaunchText(train.trainId, train.deadlineTrainId),
    failsAfterLine: true,
    id: lesson.id,
    isDone: hasLaunchTrainStopped,
    isLate: (session: OccSessionState, train: TimedLessonTrain) => (session.runLedger?.lessonStops?.[train.trainId] ?? 0) > train.deadlineSeconds,
    stage: stageLaunchLessonTrainAtRt1,
    startSeconds: lesson.startSeconds,
    trains: lesson.trains,
  })),
  ...withdrawalLessons.map((lesson) => ({
    appearSeconds: (train: TimedLessonTrain) => getWithdrawalTrainAppearSeconds(train as WithdrawalLessonTrain),
    canAppear: (session: OccSessionState, train: TimedLessonTrain) => canWithdrawalLessonTrainAppear(session, train as WithdrawalLessonTrain),
    deadlineStepId: WITHDRAWAL_DEADLINE_STEP_ID,
    failText: (train: TimedLessonTrain) => `${train.trainId} late: ${train.deadlineTrainId} held at PGC NB`,
    failsAfterLine: false,
    id: lesson.id,
    isLate: () => false,
    isDone: (session: OccSessionState, trainId: string) => isRunLedgerStepDone(session, `${WITHDRAWAL_DEADLINE_STEP_ID}-${trainId}`),
    stage: stageWithdrawalLessonTrainAtPgc,
    startSeconds: lesson.startSeconds,
    trains: lesson.trains,
  })),
]

export function getTimedLesson(scenarioId: string) {
  return timedLessons.find((lesson) => lesson.id === scenarioId)
}

export function isTimedLesson(session: Pick<OccSessionState, 'activeScenario'>) {
  return Boolean(getTimedLesson(session.activeScenario.id))
}

// A lesson with its own time: a timed lesson (its trains' deadlines) or the
// Train Door Fault (2 minutes). Its duration is the definition's; the trainer
// sets no time target for it (OCC-09, OCC-10).
export function hasFixedLessonTime(scenarioId: string) {
  return Boolean(getTimedLesson(scenarioId)) || scenarioId === DOOR_FAULT_LESSON_ID
}

// Load: the trainee starts on the lesson's first train.
export function prepareTimedLesson(session: OccSessionState): OccSessionState {
  const lesson = getTimedLesson(session.activeScenario.id)

  return lesson
    ? { ...session, activeScenario: { ...session.activeScenario, targetTrainId: lesson.trains[0]?.trainId } }
    : session
}

// Start: the lesson trains wait off the map until their time at RT1 / PGC NB
// (the clock jumps to the lesson's start time in the same step: runState.ts).
export function startTimedLesson(session: OccSessionState): OccSessionState {
  const lesson = getTimedLesson(session.activeScenario.id)

  if (!lesson) {
    return session
  }

  const lessonTrainIds = new Set(lesson.trains.map((train) => train.trainId))
  const hide = (train: TrainState): TrainState => {
    if (!lessonTrainIds.has(train.id)) {
      return train
    }

    const hidden: TrainState = { ...clearTrainRecovery(train), isMoving: false, lineMapVisible: false, status: 'WAIT', timetablePlayback: false }

    delete hidden.occupancySegmentId
    delete hidden.arrivalDestination
    delete hidden.movement
    return hidden
  }

  return {
    ...session,
    lineMap: lesson.trains.reduce(
      (lineMap, train) => clearTrainOwnedRoutePlaybackState(lineMap, train.trainId),
      normalizeLineMapRuntimeState(session.lineMap),
    ),
    trains: session.trains.map(hide),
  }
}

export function hasTimedLessonTrainMetDeadline(session: OccSessionState, lesson: TimedLesson, trainId: string) {
  return lesson.isDone(session, trainId)
}

// The train whose deadline runs now: the first whose deadline step is open.
export function getCurrentTimedLessonTrain(session: OccSessionState, lesson = getTimedLesson(session.activeScenario.id)) {
  return lesson?.trains.find((train) => !hasTimedLessonTrainMetDeadline(session, lesson, train.trainId))
}

// A missed line: the run ends at once with the result Fail, its clock held at
// the line.
function failTimedLesson(session: OccSessionState, lesson: TimedLesson, train: TimedLessonTrain, now: number): OccSessionState {
  return failLesson(session, now, {
    line: { deadlineSeconds: train.deadlineSeconds, deadlineTrainId: train.deadlineTrainId, trainId: train.trainId },
    seconds: train.deadlineSeconds,
    text: lesson.failText(train),
  })
}

// The last train done: the lesson passes by itself.
function passTimedLesson(session: OccSessionState, lesson: TimedLesson, now: number): OccSessionState {
  const stops = Object.values(session.runLedger.lessonStops ?? {})

  return passLesson(session, now, lesson.deadlineStepId === LAUNCH_DEADLINE_STEP_ID && stops.length > 0 ? { seconds: Math.max(...stops) } : {})
}

// The lesson at the server instant `now`: the last train done passes the run;
// a train not done by its line fails it; trains due appear (their kind's rule
// permitting). Unchanged when nothing is due. Runs only while the run is
// RUNNING and its clock runs.
export function advanceTimedLesson(session: OccSessionState, now: number): OccSessionState {
  const lesson = getTimedLesson(session.activeScenario.id)

  if (!lesson || session.scenarioMode !== 'RUNNING' || session.timetableClock.mode !== 'PLAYBACK') {
    return session
  }

  const seconds = getTimetableClockSeconds(session.timetableClock, now)
  // A train that did it, but after its line, has already failed the lesson.
  const missed = lesson.trains.find((train) => (
    lesson.isLate(session, train)
    || ((lesson.failsAfterLine ? seconds > train.deadlineSeconds : seconds >= train.deadlineSeconds) && !hasTimedLessonTrainMetDeadline(session, lesson, train.trainId))
  ))

  if (!missed && lesson.trains.length > 0 && lesson.trains.every((train) => hasTimedLessonTrainMetDeadline(session, lesson, train.trainId))) {
    return passTimedLesson(session, lesson, now)
  }

  if (missed) {
    return failTimedLesson(session, lesson, missed, now)
  }

  return lesson.trains
    .filter((train) => seconds >= lesson.appearSeconds(train) && !hasTimedLessonTrainMetDeadline(session, lesson, train.trainId))
    .filter((train) => !session.trains.some((item) => item.id === train.trainId && item.lineMapVisible === true))
    .reduce((current, train) => (lesson.canAppear(current, train) ? lesson.stage(current, train.trainId) : current), session)
}

export type LessonTrainStatus = {
  deadlineSeconds: number
  deadlineTrainId: string
  done: boolean
  trainId: string
}

export type LessonStatus = {
  // Lesson time of day now, seconds.
  lessonSeconds: number
  // The train whose deadline runs now, its deadline and the seconds left.
  next?: LessonTrainStatus & { secondsLeft: number }
  trains: LessonTrainStatus[]
}

// What the console (and, in Practice with Tips on, the trainee's tips panel)
// shows of a timed lesson: lesson time and the next deadline.
export function getLessonStatus(session: OccSessionState, nowMs: number): LessonStatus | undefined {
  const lesson = getTimedLesson(session.activeScenario.id)

  if (!lesson) {
    return undefined
  }

  const lessonSeconds = getTimetableClockSeconds(session.timetableClock, nowMs)
  const trains = lesson.trains.map((train) => ({
    deadlineSeconds: train.deadlineSeconds,
    deadlineTrainId: train.deadlineTrainId,
    done: hasTimedLessonTrainMetDeadline(session, lesson, train.trainId),
    trainId: train.trainId,
  }))
  const current = trains.find((train) => !train.done)
  const started = session.scenarioMode === 'RUNNING' || session.scenarioMode === 'PAUSED'

  return {
    lessonSeconds,
    ...(current && started ? { next: { ...current, secondsLeft: Math.max(0, current.deadlineSeconds - lessonSeconds) } } : {}),
    trains,
  }
}

// "313 by 07:04:18": the Fail line of the train the trainee is on.
export function formatLessonDeadline(next: Pick<LessonTrainStatus, 'deadlineSeconds' | 'trainId'>) {
  return `${next.trainId} by ${formatLessonTime(next.deadlineSeconds)}`
}
