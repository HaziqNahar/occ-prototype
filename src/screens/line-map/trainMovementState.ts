import type { TrainTimeSelection } from '../../components/train-control/trainTimeOptions'
import type { LineMapRuntimeState, RouteControlMode, RouteFleetStatus, TrainState } from '../../types'
import { getDefinedSignalRoutesByLabels } from './routeDefinitions'
import { getSignalRouteCommandMarkerSegmentIds } from './scadaRouteState'
import type { TimetablePlaybackPlan } from './timetablePlayback'
import { upsertTimetablePlaybackTrain } from './timetablePlayback'
import {
  getClosestTrainRoutePointIndex,
  getVisibleTrainRoutePointIndex,
  resolveTrainMovementAuthority,
} from './trainMovementAuthority'
import type {
  TrainRouteAnimationPoint,
  TrainRouteAnimationStep,
} from './trainMovementRoutes'
import {
  completeTrainRoutePlaybackState,
  getTrainRouteStepIndexFromLineMap,
  updateTrainRouteStepState,
} from './trainRoutePlaybackState'
import {
  clearLineMapRouteSegmentState,
} from './lineMapRouteSegmentState'
import {
  clearLineMapPlatformDoorStatesForTrain,
} from './platformDoorState'

export type AllowedTrainMovementAuthority = Extract<ReturnType<typeof resolveTrainMovementAuthority>, { allowed: true }>

export type ManualTrainRoutePlan = {
  allowed: true
  authority: AllowedTrainMovementAuthority
  currentPoint: TrainRouteAnimationPoint
  currentStepIndex: number
  lastStepIndex: number
  train: TrainState | undefined
} | {
  allowed: false
  reason: string
}

type TrainMovementSessionState = {
  lineMap: LineMapRuntimeState
  routeFleetStatuses?: Record<string, RouteFleetStatus>
  selectedTrainId: string
  trains: readonly TrainState[]
}

export function createManualTrainRoutePlan({
  arrivalDestinations,
  fallbackStepIndex,
  lineMap,
  routeControlModes,
  trainId,
  trains,
}: {
  arrivalDestinations: Record<string, TrainTimeSelection>
  fallbackStepIndex?: number | null
  lineMap: LineMapRuntimeState
  routeControlModes: Record<string, RouteControlMode>
  trainId: string
  trains: readonly TrainState[]
}): ManualTrainRoutePlan {
  const arrivalDestination = arrivalDestinations[trainId]
  const currentTrain = trains.find((train) => train.id === trainId)
  void routeControlModes
  const authority = resolveTrainMovementAuthority(currentTrain, arrivalDestination, lineMap)

  if (!authority.allowed) {
    return authority
  }

  const routePoints = authority.movementRouteSteps.map((step) => step.point)
  const currentStepIndex = getManualTrainRouteCurrentStepIndex({
    authority,
    fallbackStepIndex,
    lineMap,
    routePoints,
    train: currentTrain,
    trainId,
  })

  return {
    allowed: true,
    authority,
    currentPoint: authority.movementRouteSteps[currentStepIndex].point,
    currentStepIndex,
    lastStepIndex: authority.movementRouteSteps.length - 1,
    train: currentTrain,
  }
}

export function applyManualTrainRouteStepState<T extends TrainMovementSessionState>(
  current: T,
  trainId: string,
  authority: AllowedTrainMovementAuthority,
  stepIndex: number,
  grants?: Readonly<Record<string, number>>,
): T {
  const lastStepIndex = authority.movementRouteSteps.length - 1
  const boundedStepIndex = Math.min(Math.max(0, stepIndex), lastStepIndex)
  const currentStep = authority.movementRouteSteps[boundedStepIndex]
  const updateManualTrain = (train?: TrainState): TrainState => ({
    ...train,
    direction: authority.direction,
    id: train?.id ?? trainId,
    isMoving: boundedStepIndex < lastStepIndex,
    lineMapVisible: true,
    occupancySegmentId: currentStep.segmentId,
    service: authority.service,
    status: 'RUN',
    timetablePlayback: false,
    x: currentStep.point.x,
    y: currentStep.point.y,
  })
  const hasTrain = current.trains.some((train) => train.id === trainId)
  const lineMap = updateTrainRouteStepState(
    current.lineMap,
    trainId,
    authority.stateRouteSteps,
    authority.getStateRouteStepIndex(boundedStepIndex),
    boundedStepIndex >= lastStepIndex,
  )

  return {
    ...current,
    lineMap: boundedStepIndex >= lastStepIndex
      ? normaliseManualTrainRoutes(lineMap, authority, current.routeFleetStatuses, trainId, grants)
      : lineMap,
    selectedTrainId: trainId,
    trains: hasTrain
      ? current.trains.map((train) => (train.id === trainId ? updateManualTrain(train) : train))
      : [...current.trains, updateManualTrain()],
  }
}

export function applyTimetablePlaybackStepState<T extends TrainMovementSessionState>(
  current: T,
  plan: TimetablePlaybackPlan,
  step: TrainRouteAnimationStep,
  stepIndex: number,
  lastStepIndex: number,
  isStationStopped = false,
): T {
  const routePlaybackComplete = stepIndex >= lastStepIndex && !isStationStopped

  return {
    ...current,
    lineMap: routePlaybackComplete
      ? completeTrainRoutePlaybackState(current.lineMap, plan.trainId, plan.routeSteps)
      : updateTrainRouteStepState(current.lineMap, plan.trainId, plan.routeSteps, stepIndex, isStationStopped),
    // Background timetable traffic must not take over the trainee's train selection.
    selectedTrainId: current.selectedTrainId,
    trains: upsertTimetablePlaybackTrain(current.trains, plan, step, stepIndex, lastStepIndex, isStationStopped),
  }
}

export function completeTimetablePlaybackStepState<T extends TrainMovementSessionState>(
  current: T,
  plan: TimetablePlaybackPlan,
): T {
  const completedLineMap = completeTrainRoutePlaybackState(current.lineMap, plan.trainId, plan.routeSteps)

  return {
    ...current,
    lineMap: clearLineMapPlatformDoorStatesForTrain(completedLineMap, plan.trainId),
    trains: current.trains.map((train) => (
      train.id === plan.trainId
        ? {
            ...train,
            isMoving: false,
            lineMapVisible: false,
            occupancySegmentId: undefined,
            status: 'WAIT',
            timetablePlayback: false,
          }
        : train
    )),
  }
}

function getManualTrainRouteCurrentStepIndex({
  authority,
  fallbackStepIndex,
  lineMap,
  routePoints,
  train,
  trainId,
}: {
  authority: AllowedTrainMovementAuthority
  fallbackStepIndex?: number | null
  lineMap: LineMapRuntimeState
  routePoints: readonly TrainRouteAnimationPoint[]
  train: TrainState | undefined
  trainId: string
}) {
  return getVisibleTrainRoutePointIndex(train, routePoints)
    ?? getTrainRouteStepIndexFromLineMap(lineMap, trainId, authority.movementRouteSteps)
    ?? fallbackStepIndex
    ?? getClosestTrainRoutePointIndex(train, routePoints)
}

// The train has arrived: the routes it ran on are normalised (Launch step 13,
// "route from S655 to S617 normalised"). A route the trainee left Fleet stays set.
function normaliseManualTrainRoutes(
  lineMap: LineMapRuntimeState,
  authority: AllowedTrainMovementAuthority,
  routeFleetStatuses: Record<string, RouteFleetStatus> | undefined,
  trainId: string,
  grants: Readonly<Record<string, number>> | undefined,
): LineMapRuntimeState {
  return { ...lineMap, routeSegments: clearNormalisedManualTrainRouteStates(lineMap.routeSegments, authority, routeFleetStatuses, trainId, grants) }
}

// The route grants a move departs on: each route marker of its path held by
// the train (or set for no train), with the instant it was set. Arrival normalises these grants
// only, so a route set again meanwhile (the same label for the next train, or
// for this train) is a newer grant and stays.
export function getManualTrainRouteGrants(
  routeSegments: LineMapRuntimeState['routeSegments'],
  authority: Pick<AllowedTrainMovementAuthority, 'routeLabels'>,
  trainId: string,
): Record<string, number> {
  return Object.fromEntries(getDefinedSignalRoutesByLabels(authority.routeLabels)
    .flatMap((route) => getSignalRouteCommandMarkerSegmentIds(route))
    .flatMap((segmentId) => {
      const state = routeSegments[segmentId]

      return state && isOwnRouteGrant(state, trainId) && state.status === 'SET' ? [[segmentId, state.updatedAt]] : []
    }))
}

// Clears the arriving train's own route grants (and a route set for no train
// that is not Fleet): a marker held by another train, or set after this move
// departed, is a newer grant and is kept.
export function clearNormalisedManualTrainRouteStates(
  currentRouteSegments: LineMapRuntimeState['routeSegments'],
  authority: AllowedTrainMovementAuthority,
  routeFleetStatuses: Record<string, RouteFleetStatus> | undefined,
  trainId: string,
  grants?: Readonly<Record<string, number>>,
): LineMapRuntimeState['routeSegments'] {
  const routeSegments = { ...currentRouteSegments }

  getDefinedSignalRoutesByLabels(authority.routeLabels)
    .filter((route) => routeFleetStatuses?.[route.routeLabel] !== 'Fleet')
    .forEach((route) => {
      getSignalRouteCommandMarkerSegmentIds(route).forEach((segmentId) => {
        const state = routeSegments[segmentId]

        if (!state || !isOwnRouteGrant(state, trainId) || (grants && grants[segmentId] !== state.updatedAt)) {
          return
        }

        clearLineMapRouteSegmentState(routeSegments, segmentId)
      })
    })

  return routeSegments
}

function isOwnRouteGrant(state: LineMapRuntimeState['routeSegments'][string], trainId: string) {
  return state.trainId === trainId || state.trainId === ''
}
