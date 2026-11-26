import type { TrainTimeSelection } from '../../components/train-control/trainTimeOptions'
import type { LineMapRuntimeState, RouteControlMode, RouteFleetStatus, TrainState } from '../../types'
import { getDefinedSignalRoutesByLabels } from './routeDefinitions'
import { getSignalRouteCommandMarkerSegmentIds } from './scadaRouteState'
import type { TimetablePlaybackPlan } from './timetablePlayback'
import { upsertTimetablePlaybackTrain } from './timetablePlayback'
import { getSignalRouteSegmentIds } from './lineMapRoutePaths'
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
  withLineMapRailStateOwnership,
} from './lineMapRailStateAuthority'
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

export function clearManualTrainRouteSegmentOverrides(
  currentRouteSegments: LineMapRuntimeState['routeSegments'],
  authority: AllowedTrainMovementAuthority,
) {
  const next = { ...currentRouteSegments }

  authority.movementRouteSteps.forEach((step) => {
    clearLineMapRouteSegmentState(next, step.segmentId)
  })

  getManualTrainRouteOverrideSegmentIds(authority).forEach((segmentId) => {
    clearLineMapRouteSegmentState(next, segmentId)
  })

  return withLineMapRailStateOwnership(next)
}

export function applyManualTrainRouteStepState<T extends TrainMovementSessionState>(
  current: T,
  trainId: string,
  authority: AllowedTrainMovementAuthority,
  stepIndex: number,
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
  )

  return {
    ...current,
    lineMap: boundedStepIndex >= lastStepIndex
      ? normaliseManualTrainRoutes(lineMap, authority, current.routeFleetStatuses)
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
      : updateTrainRouteStepState(current.lineMap, plan.trainId, plan.routeSteps, stepIndex),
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
): LineMapRuntimeState {
  return { ...lineMap, routeSegments: clearNormalisedManualTrainRouteStates(lineMap.routeSegments, authority, routeFleetStatuses) }
}

// The same normalisation for the Line Map's own route overrides (Define Route →
// Set shows there at once). Without it the override shows through once the
// session clears the route, so the route still reads Set and its lamp stays WHITE.
export function clearNormalisedManualTrainRouteStates(
  currentRouteSegments: LineMapRuntimeState['routeSegments'],
  authority: AllowedTrainMovementAuthority,
  routeFleetStatuses: Record<string, RouteFleetStatus> | undefined,
): LineMapRuntimeState['routeSegments'] {
  const routeSegments = { ...currentRouteSegments }

  getDefinedSignalRoutesByLabels(authority.routeLabels)
    .filter((route) => routeFleetStatuses?.[route.routeLabel] !== 'Fleet')
    .forEach((route) => {
      getSignalRouteCommandMarkerSegmentIds(route).forEach((segmentId) => {
        clearLineMapRouteSegmentState(routeSegments, segmentId)
      })
    })

  return routeSegments
}

function getManualTrainRouteOverrideSegmentIds(authority: AllowedTrainMovementAuthority) {
  return getSignalRouteSegmentIds(authority.routeLabels)
}
