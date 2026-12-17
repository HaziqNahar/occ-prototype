import { isManualMovementArrivalDestination, isRt2DepotArrivalDestination } from '../components/train-control/trainTimeOptions'
import { openScenarioTrainSaloonDoors } from '../components/train-control/scenarioTrainDisplay'
import { appendScenarioEvidence, createScenarioEvidence } from '../scenario'
import { createMonitorEvent } from '../scenarioWorkflow'
import { getManualTrainMovementAuthorityByPathId } from '../screens/line-map/trainMovementAuthority'
import { applyManualTrainRouteStepState, createManualTrainRoutePlan, getManualTrainRouteGrants } from '../screens/line-map/trainMovementState'
import type { AllowedTrainMovementAuthority } from '../screens/line-map/trainMovementState'
import { isTrainPointOccupied } from '../screens/line-map/trainOccupancy'
import { RT1_LAUNCH_ROUTE_LABEL, SKG_NORTHBOUND_PLATFORM_RAIL_ID } from '../screens/line-map/timetableLaunchHandoff'
import { getTimetableClockSeconds, wrapTimetableSeconds } from '../timetableClockState'
import type { OccSessionState, TrainMovement, TrainState } from '../types'
import { getTrainingScenarioDefinition } from './definitions'
import { getLaunchLessonTimetableBlockedTrainIds, giveSkgBackAfterLaunch } from './launchLesson'
import { getLaunchLesson } from './launchLessonTrains'
import { isActiveTrainingScenarioTargetTrain } from './targetSelection'
import { getWithdrawalLessonTimetableBlockedTrainIds, isWithdrawalLesson, stableWithdrawalLessonTrain } from './withdrawalLesson'
// trainingScenarios.ts runs this file's tick; the call back is made only at run time.
import { applyTrainingScenarioRuntimeEvent } from '../trainingScenarios'

// Commanded moves (a departure to SKG NB or to the depot), run by the server
// on lesson time. A move is part of the train's state (train.movement): the
// rail it stands on and when the next one is due. The server's tick steps it
// on one rail every 2.5 s of lesson time when the rail ahead is free, and
// tries again in 2 s when it is not. A held clock (Pause, the end of a run)
// means nothing is due. Screens only draw it, so a reload, a closed or covered
// window, or a slow PC cannot stop, lose or slow a move.

export const MOVE_STEP_SECONDS = 2.5
export const MOVE_BLOCKED_RETRY_SECONDS = 2
const LINE_MAP = 'Monitor 02 Line Map'
const HALF_DAY_SECONDS = 12 * 60 * 60

// Lesson time `at` has come at lesson time `seconds` (safe across midnight).
function isDue(seconds: number, at: number) {
  return wrapTimetableSeconds(seconds - at) < HALF_DAY_SECONDS
}

function isLaunchAuthority(authority: AllowedTrainMovementAuthority) {
  return authority.service === 'NB' && authority.routeLabels.includes(RT1_LAUNCH_ROUTE_LABEL)
}

function updateTrain(session: OccSessionState, trainId: string, update: (train: TrainState) => TrainState): OccSessionState {
  return { ...session, trains: session.trains.map((train) => (train.id === trainId ? update(train) : train)) }
}

function setMovement(session: OccSessionState, trainId: string, movement: TrainMovement | undefined, fields: Partial<TrainState> = {}) {
  return updateTrain(session, trainId, (train) => {
    const next: TrainState = { ...train, ...fields }

    if (movement) {
      next.movement = movement
    } else {
      delete next.movement
    }

    return next
  })
}

// Trains the timetable traffic must leave alone, because the server or the
// scenario has them: lesson trains not yet handed over, any train with a
// commanded move or a hand-set manual destination, a started fault scenario's
// train, the withdrawal train. The Line Map's timetable traffic skips them and
// the server ignores train-movement messages about them, so a browser can
// only move timetable trains.
export function getServerControlledTrainIds(session: OccSessionState): Set<string> {
  const ids = new Set<string>()
  const definition = getTrainingScenarioDefinition(session.activeScenario.id)
  const targetTrainId = session.activeScenario.targetTrainId

  session.trains.forEach((train) => {
    if (train.movement || isManualMovementArrivalDestination(train.arrivalDestination)) {
      ids.add(train.id)
    }
  })

  if (getLaunchLesson(session.activeScenario.id)) {
    getLaunchLessonTimetableBlockedTrainIds(session).forEach((trainId) => ids.add(trainId))
  } else if (isWithdrawalLesson(session)) {
    getWithdrawalLessonTimetableBlockedTrainIds(session).forEach((trainId) => ids.add(trainId))
  } else if (
    targetTrainId
    && (definition.fault || definition.heldAtStation || definition.kind === 'TRAIN_WITHDRAWAL')
    && (session.scenarioMode === 'RUNNING' || session.scenarioMode === 'PAUSED' || session.scenarioMode === 'COMPLETE')
  ) {
    ids.add(targetTrainId)
  }

  return ids
}

export type DepartureResult = { accepted: true; session: OccSessionState } | { accepted: false; reason: string }

// A departure (Departure Time confirmed): checked by the server with the same
// rules and texts the Line Map used (readiness, ITAMA, destination, routes
// ahead set). The route comes from the session, not from the message. The
// train starts at once if the rail ahead is free; otherwise it waits at the
// signal and starts when it clears.
export function startTrainDeparture(session: OccSessionState, trainId: string, now: number): DepartureResult {
  const train = session.trains.find((item) => item.id === trainId)

  if (train?.movement) {
    return { accepted: false, reason: `Train ${trainId} is already moving.` }
  }

  const plan = createManualTrainRoutePlan({
    arrivalDestinations: train?.arrivalDestination ? { [trainId]: train.arrivalDestination } : {},
    lineMap: session.lineMap,
    routeControlModes: session.routeControlModes ?? {},
    trainId,
    trains: session.trains,
  })

  if (!plan.allowed) {
    return { accepted: false, reason: plan.reason }
  }

  if (plan.currentStepIndex >= plan.lastStepIndex) {
    return { accepted: false, reason: `Train ${trainId} departure rejected. The train is already at its destination.` }
  }

  const seconds = getTimetableClockSeconds(session.timetableClock, now)
  const movement: TrainMovement = {
    grants: getManualTrainRouteGrants(session.lineMap.routeSegments, plan.authority, trainId),
    kind: 'DEPARTURE',
    lastStepIndex: plan.lastStepIndex,
    nextStepAtSeconds: seconds,
    pathId: plan.authority.pathId,
    routeLabel: plan.authority.routeLabel,
    state: 'WAITING_FOR_TRACK',
    stepIndex: plan.currentStepIndex,
  }

  return { accepted: true, session: tryToMoveOff(setMovement(session, trainId, movement), trainId, plan.authority, seconds) }
}

// A waiting train moves off its rail if the rail ahead is free: its move
// starts now (the departure time is this instant).
function tryToMoveOff(session: OccSessionState, trainId: string, authority: AllowedTrainMovementAuthority, seconds: number): OccSessionState {
  const movement = session.trains.find((train) => train.id === trainId)?.movement

  if (!movement) {
    return session
  }

  const ahead = authority.movementRouteSteps[movement.stepIndex + 1]

  if (ahead && isTrainPointOccupied(session.trains, trainId, ahead.point, ahead.segmentId)) {
    return setMovement(session, trainId, {
      ...movement,
      nextStepAtSeconds: wrapTimetableSeconds(seconds + MOVE_BLOCKED_RETRY_SECONDS),
      state: 'WAITING_FOR_TRACK',
    }, { isMoving: false, status: 'WAIT' })
  }

  const stepped = applyManualTrainRouteStepState(session, trainId, authority, movement.stepIndex, movement.grants)

  return setMovement(stepped, trainId, {
    ...movement,
    departedAtSeconds: movement.departedAtSeconds ?? seconds,
    nextStepAtSeconds: wrapTimetableSeconds(seconds + MOVE_STEP_SECONDS),
    state: 'MOVING',
  })
}

// One due move: step on to the next rail, wait for it, or arrive.
function advanceMove(session: OccSessionState, train: TrainState, seconds: number): OccSessionState {
  const movement = train.movement!
  const authority = getManualTrainMovementAuthorityByPathId(movement.pathId)

  if (!authority) {
    return setMovement(session, train.id, undefined, { isMoving: false })
  }

  if (movement.state === 'WAITING_FOR_TRACK') {
    return tryToMoveOff(session, train.id, authority, seconds)
  }

  const target = movement.stepIndex + 1
  const step = authority.movementRouteSteps[target]

  if (!step) {
    return arrive(session, train.id, authority, movement)
  }

  if (isTrainPointOccupied(session.trains, train.id, step.point, step.segmentId)) {
    return setMovement(session, train.id, {
      ...movement,
      nextStepAtSeconds: wrapTimetableSeconds(seconds + MOVE_BLOCKED_RETRY_SECONDS),
      state: 'WAITING_FOR_TRACK',
    }, { isMoving: false, status: 'WAIT' })
  }

  const stepped = setMovement(applyManualTrainRouteStepState(session, train.id, authority, target, movement.grants), train.id, {
    ...movement,
    nextStepAtSeconds: wrapTimetableSeconds(seconds + MOVE_STEP_SECONDS),
    stepIndex: target,
  })

  return target >= movement.lastStepIndex ? arrive(stepped, train.id, authority, movement) : stepped
}

// The last rail: the move ends. At SKG NB a launch train stops with its doors
// open, R655_617 normalises and the train goes back to the timetable (Launch
// step 13). At the depot the endpoint is reached (Withdrawal step 15).
function arrive(session: OccSessionState, trainId: string, authority: AllowedTrainMovementAuthority, movement: TrainMovement): OccSessionState {
  const train = session.trains.find((item) => item.id === trainId)
  const depotLeg = isRt2DepotArrivalDestination(train?.arrivalDestination)
  const launchHandoff = isLaunchAuthority(authority)
  const ended = setMovement(session, trainId, undefined, { isMoving: false })
  const settled = launchHandoff
    ? updateTrain(ended, trainId, (item) => {
        const next = { ...item }

        delete next.arrivalDestination
        return next
      })
    : ended

  // The train is at its last rail when its last step falls due.
  return completeServerMove(settled, { depotLeg, launchHandoff, routeLabel: movement.routeLabel, seconds: movement.nextStepAtSeconds, trainId })
}

// What the end of a move means for the scenario train.
function completeServerMove(
  current: OccSessionState,
  { depotLeg, launchHandoff, routeLabel, seconds, trainId }: { depotLeg: boolean; launchHandoff: boolean; routeLabel: string; seconds: number; trainId: string },
): OccSessionState {
  if (!isActiveTrainingScenarioTargetTrain(current, trainId)) {
    return current
  }

  const kind = getTrainingScenarioDefinition(current.activeScenario.id).kind

  if (kind === 'TRAIN_LAUNCH' && launchHandoff) {
    const arrived: OccSessionState = {
      ...current,
      scenarioNotice: { text: `Train ${trainId} reached SKGN and returned to automatic timetable control.`, tone: 'success' },
      trains: current.trains.map((train) => (
        train.id === trainId
          ? openScenarioTrainSaloonDoors(
              { ...train, isMoving: false, readinessMode: 'MAINLINE_SERVICE' as const, status: 'WAIT' as const, timetablePlayback: true },
              SKG_NORTHBOUND_PLATFORM_RAIL_ID,
            )
          : train
      )),
    }
    const stopped = applyTrainingScenarioRuntimeEvent(arrived, {
      platform: 'SKG NB',
      routeLabel,
      source: LINE_MAP,
      trainId,
      type: 'TRAIN_STOPPED_AT_PLATFORM',
    })

    const normalised = applyTrainingScenarioRuntimeEvent(stopped.next, {
      routeLabel: RT1_LAUNCH_ROUTE_LABEL,
      source: LINE_MAP,
      trainId,
      type: 'ROUTE_NORMALISED',
    }).next

    // The system gives SKG back (launchLesson.ts): the stop's lesson time is
    // what the scoring lines read.
    return giveSkgBackAfterLaunch(normalised, trainId, seconds)
  }

  if (kind === 'TRAIN_WITHDRAWAL' && !depotLeg) {
    return current
  }

  const event = createMonitorEvent(trainId, `Train ${trainId}: reached depot endpoint on ${routeLabel}`, 'ENDPOINT', 'yellow')
  const reached = applyTrainingScenarioRuntimeEvent({
    ...current,
    eventRows: [event, ...current.eventRows].slice(0, 4),
    evidenceLog: appendScenarioEvidence(
      current.evidenceLog,
      createScenarioEvidence(LINE_MAP, 'Depot endpoint reached', 'accepted', `Train ${trainId} reached depot endpoint on ${routeLabel}.`),
    ),
    scenarioNotice: { text: `Train ${trainId} reached depot endpoint on ${routeLabel}.`, tone: 'success' },
  }, {
    routeLabel,
    source: LINE_MAP,
    trainId,
    type: 'DEPOT_ENDPOINT_REACHED',
  }).next

  // A withdrawal lesson's train leaves the map in the depot (withdrawalLesson.ts).
  return isWithdrawalLesson(reached) ? stableWithdrawalLessonTrain(reached, trainId) : reached
}

// Every due move at the server instant `now`. Unchanged when nothing is due,
// and nothing is due while the clock is held.
export function advanceTrainMovements(session: OccSessionState, now: number): OccSessionState {
  if (session.timetableClock.mode === 'HELD' || !session.trains.some((train) => train.movement)) {
    return session
  }

  const seconds = getTimetableClockSeconds(session.timetableClock, now)

  return session.trains
    .filter((train) => train.movement)
    .reduce((current, { id }) => {
      // Several steps may be due at once (a slow tick); each is taken in turn.
      let next = current

      for (let guard = 0; guard < 64; guard += 1) {
        const train = next.trains.find((item) => item.id === id)

        if (!train?.movement || !isDue(seconds, train.movement.nextStepAtSeconds)) {
          break
        }

        const before = train.movement
        next = advanceMove(next, train, seconds)

        const after = next.trains.find((item) => item.id === id)?.movement

        if (!after || after.nextStepAtSeconds === before.nextStepAtSeconds) {
          break
        }
      }

      return next
    }, session)
}

// Whether a train is moving now: it has a move under way and the clock runs.
export function isTrainMovingNow(session: Pick<OccSessionState, 'timetableClock'>, train: Pick<TrainState, 'isMoving' | 'movement'>) {
  return Boolean(train.isMoving) && session.timetableClock.mode !== 'HELD'
}
