import { RT1_S655_TO_SKG_LAUNCH_ROUTE_STEPS } from '../screens/line-map/trainMovementRoutes'
import type { OccSessionState, TrainState } from '../types'
import { appendScenarioEvidence, createScenarioEvidence } from '../scenario'
import { clearTrainRecovery, startTrainRecovery } from './actionNeeded'
import { setFleetRoute, setRouteFleetStatus } from './fleetRoutes'
import { getLaunchLesson, getLaunchTrainAppearSeconds } from './launchLessonTrains'
import type { LaunchLesson, TimedLessonTrain } from './launchLessonTrains'
import { getCurrentLessonTrainId, hasLessonTrainMetDeadline, LAUNCH_DEADLINE_STEP_ID } from './lessons'
import { recordLessonStop } from './lessonScoring'
import { isRunLedgerStepDone } from './runLedger'
import { upsertScenarioWorkflowTrain } from './runtimeState'
import { addTrainerPopup, LAUNCH_GIVE_BACK_POPUP } from './trainerPopups'

// The timed launch lessons' own rules (the hooks timedLesson.ts runs): when a
// train appears at RT1 and how it is staged there. The lessons, trains and
// times come from launchLessonTrains.ts.

type LessonSession = Pick<OccSessionState, 'activeScenario'>

const LAUNCH_HANDED_OVER_STEP_ID = 'launch-route-normalised'
// RT1 (up to signal S655) and the points just past it (P609, P611), which
// are drawn within a train's width of S655: the next train appears only once
// the one leaving has cleared them (one train per block).
const RT1_SEGMENT_IDS = new Set(RT1_S655_TO_SKG_LAUNCH_ROUTE_STEPS
  .slice(0, RT1_S655_TO_SKG_LAUNCH_ROUTE_STEPS.findIndex((step) => step.segmentId === 'rail-613'))
  .map((step) => step.segmentId))

export { LAUNCH_DEADLINE_STEP_ID }

export function isLaunchLesson(session: LessonSession) {
  return Boolean(getLaunchLesson(session.activeScenario.id))
}

export function getLaunchLessonTrains(session: LessonSession): readonly TimedLessonTrain[] {
  return getLaunchLesson(session.activeScenario.id)?.trains ?? []
}

export function getLaunchLessonTrain(session: LessonSession, trainId: string) {
  return getLaunchLessonTrains(session).find((train) => train.trainId === trainId)
}

// "Launched": the train departed RT1 (its step "Train departs from RT1 to SKG NB").
export function hasLaunchLessonTrainDeparted(session: OccSessionState, trainId: string) {
  return isLaunchLesson(session) && hasLessonTrainMetDeadline(session, trainId)
}

// Step 13 done: the train stopped at SKG NB and runs on as its timetable service.
export function isLaunchLessonTrainHandedOver(session: OccSessionState, trainId: string) {
  return isRunLedgerStepDone(session, `${LAUNCH_HANDED_OVER_STEP_ID}-${trainId}`)
}

// The train the trainee is on: the first not yet departed RT1 (the last once all have).
export function getCurrentLaunchLessonTrainId(session: OccSessionState) {
  return isLaunchLesson(session) ? getCurrentLessonTrainId(session) : undefined
}

// A lesson train the trainee works on now: on the map (at RT1 or on its way to
// SKG NB) and not yet handed over to the timetable.
export function isLaunchLessonTrainInPlay(session: OccSessionState, trainId: string) {
  return Boolean(
    getLaunchLessonTrain(session, trainId)
    && session.trains.some((train) => train.id === trainId && train.lineMapVisible === true)
    && !isLaunchLessonTrainHandedOver(session, trainId),
  )
}

// The timetable does not run a lesson train until its launch hands it over at
// SKG NB, so it never starts the same service a second time.
export function getLaunchLessonTimetableBlockedTrainIds(session: OccSessionState): Set<string> {
  if (session.scenarioMode === 'IDLE') {
    return new Set()
  }

  return new Set(getLaunchLessonTrains(session)
    .filter((train) => !isLaunchLessonTrainHandedOver(session, train.trainId))
    .map((train) => train.trainId))
}

// RT1 holds one train at a time (Haziq, 11 Dec): a lesson train appears only
// once the train before it has departed RT1 and RT1 and its points are clear.
export function canLaunchLessonTrainAppear(session: OccSessionState, train: TimedLessonTrain) {
  const trains = getLaunchLessonTrains(session)
  const previous = trains[trains.findIndex((item) => item.trainId === train.trainId) - 1]

  if (previous && !hasLaunchLessonTrainDeparted(session, previous.trainId)) {
    return false
  }

  return !session.trains.some((item) => (
    item.id !== train.trainId
    && item.lineMapVisible === true
    && item.occupancySegmentId !== undefined
    && RT1_SEGMENT_IDS.has(item.occupancySegmentId)
  ))
}

// Launch step 3: the train arrives at RT1, at signal S655, in Depot Movement
// with train and schedule number 0 and Action Needed YES.
export function stageLaunchLessonTrainAtRt1(session: OccSessionState, trainId: string): OccSessionState {
  const signalStep = RT1_S655_TO_SKG_LAUNCH_ROUTE_STEPS[1]
  const trains = upsertScenarioWorkflowTrain(session.trains, trainId, signalStep, {
    direction: 'right',
    isMoving: false,
    readinessMode: 'DEPOT_MOVEMENT',
    service: 'NB',
    status: 'WAIT',
  }).map((train) => {
    if (train.id !== trainId) {
      return train
    }

    const staged: TrainState = startTrainRecovery({ ...clearTrainRecovery(train), scheduleNumber: '0', timetablePlayback: false, trainNumber: '0' })

    delete staged.arrivalDestination
    delete staged.movement
    return staged
  })

  return { ...session, trains }
}

// Every lesson train does SKG Manual, UNFLEET and UNSET R613_617 (steps 5-7).
// After each train has stopped at SKG NB the system gives them back: R613_617
// set and fleeted, SKG in Auto (OCCA). The next train's steps 5-7 wait for it.
// `seconds` is the lesson time the train stopped. The trainer's console shows
// a short notice (the trainee's does not).
export const LAUNCH_ROUTE_GIVEN_BACK = 'Route R613_617'
export const LAUNCH_GIVEN_BACK_STATION = 'SKG'

export function giveSkgBackAfterLaunch(session: OccSessionState, trainId: string, seconds: number): OccSessionState {
  const stopped = recordLessonStop(session, trainId, seconds)
  const timed = stopped
  const given: OccSessionState = {
    ...setRouteFleetStatus({
      ...timed,
      lineMap: setFleetRoute(timed.lineMap, LAUNCH_ROUTE_GIVEN_BACK),
      routeControlModes: { ...timed.routeControlModes, [LAUNCH_GIVEN_BACK_STATION]: 'OCCA' },
    }, LAUNCH_ROUTE_GIVEN_BACK, 'Fleet'),
    evidenceLog: appendScenarioEvidence(
      timed.evidenceLog,
      createScenarioEvidence('Scenario Runtime', 'SKG back in Auto (OCCA)', 'info', `After Train ${trainId} stopped at SKG NB: ${LAUNCH_ROUTE_GIVEN_BACK} set and fleeted, SKG routing mode Auto (OCCA).`),
    ),
  }

  return addTrainerPopup(given, LAUNCH_GIVE_BACK_POPUP)
}

export type { LaunchLesson }
export { getLaunchTrainAppearSeconds }
