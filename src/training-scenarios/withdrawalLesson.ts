import { S1104_TO_S608_HOLD_ROUTE_STEPS } from '../screens/line-map/trainMovementRoutes'
import type { OccSessionState, TrainState } from '../types'
import { clearTrainRecovery } from './actionNeeded'
import { hasLessonTrainMetDeadline } from './lessons'
import { stageTrainWithdrawalScenarioAtPlatform } from './runtimeState'
import { getWithdrawalLesson } from './withdrawalLessonTrains'
import type { WithdrawalLessonTrain } from './withdrawalLessonTrains'

// The timed withdrawal lessons' own rules (the hooks timedLesson.ts runs):
// when a train appears at PGC NB, how it is staged there, and where it goes
// once it has reached the depot. The lessons, trains and times come from
// withdrawalLessonTrains.ts.

type LessonSession = Pick<OccSessionState, 'activeScenario'>

// PGC NB (signal S1104) and the crossover to the SB track (P1103, P1100): the
// next train appears only once the one leaving has cleared them (one train at
// the platform, as at RT1 in a launch lesson).
const PGC_NB_SEGMENT_IDS = new Set(S1104_TO_S608_HOLD_ROUTE_STEPS
  .slice(0, S1104_TO_S608_HOLD_ROUTE_STEPS.findIndex((step) => step.segmentId === 'rail-1102'))
  .map((step) => step.segmentId))

export function isWithdrawalLesson(session: LessonSession) {
  return Boolean(getWithdrawalLesson(session.activeScenario.id))
}

export function getWithdrawalLessonTrains(session: LessonSession): readonly WithdrawalLessonTrain[] {
  return getWithdrawalLesson(session.activeScenario.id)?.trains ?? []
}

export function getWithdrawalLessonTrain(session: LessonSession, trainId: string) {
  return getWithdrawalLessonTrains(session).find((train) => train.trainId === trainId)
}

// When a withdrawal train appears at PGC NB: its timetable arrival there.
export function getWithdrawalTrainAppearSeconds(train: WithdrawalLessonTrain) {
  return train.arrivalSeconds
}

// A lesson train the trainee works on now: on the map (at PGC NB or on its
// way to the depot). It leaves the map in the depot.
export function isWithdrawalLessonTrainInPlay(session: OccSessionState, trainId: string) {
  return Boolean(
    getWithdrawalLessonTrain(session, trainId)
    && session.trains.some((train) => train.id === trainId && train.lineMapVisible === true),
  )
}

// The timetable never runs a lesson train during the lesson: the lesson
// brings it to PGC NB and the trainee withdraws it.
export function getWithdrawalLessonTimetableBlockedTrainIds(session: OccSessionState): Set<string> {
  if (session.scenarioMode === 'IDLE') {
    return new Set()
  }

  return new Set(getWithdrawalLessonTrains(session).map((train) => train.trainId))
}

// PGC NB holds one train at a time: a lesson train appears only once the
// train before it has departed PGC NB and the platform and its crossover are
// clear.
export function canWithdrawalLessonTrainAppear(session: OccSessionState, train: WithdrawalLessonTrain) {
  const trains = getWithdrawalLessonTrains(session)
  const previous = trains[trains.findIndex((item) => item.trainId === train.trainId) - 1]

  if (previous && !hasLessonTrainMetDeadline(session, previous.trainId)) {
    return false
  }

  return !session.trains.some((item) => (
    item.id !== train.trainId
    && item.lineMapVisible === true
    && item.occupancySegmentId !== undefined
    && PGC_NB_SEGMENT_IDS.has(item.occupancySegmentId)
  ))
}

// Withdrawal step 1: the train has arrived at PGC NB in service, as its
// timetable trip brought it (train number, that trip's schedule number),
// doors open, ends changed.
export function stageWithdrawalLessonTrainAtPgc(session: OccSessionState, trainId: string): OccSessionState {
  const lessonTrain = getWithdrawalLessonTrain(session, trainId)
  const ready: OccSessionState = {
    ...session,
    trains: session.trains.map((train) => {
      if (train.id !== trainId) {
        return train
      }

      const arrived: TrainState = {
        ...clearTrainRecovery(train),
        itamaGranted: true,
        itamaStatus: 'GRANTED',
        readinessMode: 'MAINLINE_SERVICE',
        scheduleNumber: lessonTrain?.arrivalScheduleNumber ?? train.scheduleNumber,
        timetablePlayback: false,
        trainNumber: trainId,
      }

      delete arrived.arrivalDestination
      delete arrived.movement
      return arrived
    }),
  }

  return stageTrainWithdrawalScenarioAtPlatform(ready, trainId)
}

// In the depot the train leaves the map, so the next train's run to the
// depot is not blocked by it.
export function stableWithdrawalLessonTrain(session: OccSessionState, trainId: string): OccSessionState {
  return {
    ...session,
    trains: session.trains.map((train) => {
      if (train.id !== trainId) {
        return train
      }

      const stabled: TrainState = { ...train, isMoving: false, lineMapVisible: false, status: 'WAIT' }

      delete stabled.occupancySegmentId
      return stabled
    }),
  }
}
