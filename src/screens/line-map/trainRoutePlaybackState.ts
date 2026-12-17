import { serverNowMs } from '../../serverTime'
import type { LineMapRouteSegmentState, LineMapRouteSegmentStatus, LineMapRuntimeState, TrainState } from '../../types'
import {
  enforceLineMapRailStateOwnership,
  getOtherTrainRouteGrant,
} from './lineMapRailStateAuthority'
import { isLineMapRouteSegmentActive } from './signalRouteState'
import {
  clearLineMapRouteSegmentState,
  setLineMapRouteSegmentState,
} from './lineMapRouteSegmentState'
import {
  createTrainMovementRouteSegmentStates,
  getTrainRouteStepFromRouteSegments,
  getTrainRouteStepIndexFromRouteSegments,
} from './scadaRouteState'
import type { TrainRouteAnimationStep } from './trainMovementRoutes'
import { SIGNAL_ROUTE_DEFINITIONS } from './routeDefinitions'
import { getSignalRouteCommandMarkerSegmentIds } from './scadaRouteState'

const ROUTE_GRANT_MARKER_IDS: ReadonlySet<string> = new Set(
  SIGNAL_ROUTE_DEFINITIONS.flatMap((routeDefinition) => getSignalRouteCommandMarkerSegmentIds(routeDefinition)),
)

export function completeTrainRoutePlaybackState(
  lineMap: LineMapRuntimeState,
  trainId: string,
  routeSteps: readonly TrainRouteAnimationStep[],
): LineMapRuntimeState {
  const routeSegments = { ...lineMap.routeSegments }
  const routeSegmentIds = routeSteps.map((step) => step.segmentId)
  const updatedAt = serverNowMs()

  routeSegmentIds.forEach((segmentId) => {
    if (isOwnedByAnotherTrain(routeSegments[segmentId], trainId)) {
      return
    }

    releaseTrainRouteSegment(routeSegments, segmentId, trainId, updatedAt)
  })

  enforceLineMapRailStateOwnership(routeSegments, {
    completedTrainId: trainId,
    prioritySegmentIds: routeSegmentIds,
  })

  return {
    ...lineMap,
    routeSegments,
  }
}

export function updateTrainRouteStepState(
  lineMap: LineMapRuntimeState,
  trainId: string,
  routeSteps: readonly TrainRouteAnimationStep[],
  currentStepIndex: number,
  stopped = false,
): LineMapRuntimeState {
  // The train's route grants stay while it runs: each is cleared once the
  // train has passed all of its rails (clearCompletedSignalRouteCommandStates)
  // or at arrival, so a signal ahead keeps its route (144457 06:12: S700 white
  // ahead of train 017).
  const cleanedLineMap = clearTrainOwnedRoutePlaybackState(lineMap, trainId, { keepRouteGrants: true })
  const routeSegments = createTrainMovementRouteSegmentStates(
    cleanedLineMap.routeSegments,
    trainId,
    routeSteps,
    currentStepIndex,
    {
      stopped,
      shouldPreserveSegmentState: (_segmentId, state, nextStatus) => (
        shouldKeepOtherTrainRouteState(state, trainId, nextStatus)
      ),
    },
  )

  releaseTrainRouteSegmentsBehind(routeSegments, trainId, routeSteps, currentStepIndex)
  enforceLineMapRailStateOwnership(routeSegments, {
    completedTrainId: trainId,
    prioritySegmentIds: routeSteps.map((step) => step.segmentId),
  })

  return {
    ...cleanedLineMap,
    routeSegments,
  }
}

export function clearTrainOwnedRoutePlaybackState(
  lineMap: LineMapRuntimeState,
  trainId: string,
  { keepRouteGrants = false }: { keepRouteGrants?: boolean } = {},
): LineMapRuntimeState {
  const routeSegments = { ...lineMap.routeSegments }

  Object.entries(routeSegments).forEach(([segmentId, state]) => {
    if (state.trainId === trainId && !(keepRouteGrants && ROUTE_GRANT_MARKER_IDS.has(segmentId))) {
      clearLineMapRouteSegmentState(routeSegments, segmentId)
    }
  })

  enforceLineMapRailStateOwnership(routeSegments)

  return {
    ...lineMap,
    routeSegments,
  }
}

export function getTrainRouteStepIndexFromLineMap(
  lineMap: LineMapRuntimeState,
  trainId: string,
  routeSteps: readonly TrainRouteAnimationStep[],
) {
  return getTrainRouteStepIndexFromRouteSegments(lineMap.routeSegments, trainId, routeSteps)
}

export function getTrainRouteStepFromLineMap(
  lineMap: LineMapRuntimeState,
  trainId: string,
  routeSteps: readonly TrainRouteAnimationStep[],
) {
  return getTrainRouteStepFromRouteSegments(lineMap.routeSegments, trainId, routeSteps)
}

export function getTrainRouteStepFromTrainOccupancyOrLineMap(
  lineMap: LineMapRuntimeState,
  train: Pick<TrainState, 'id' | 'occupancySegmentId'>,
  routeSteps: readonly TrainRouteAnimationStep[],
) {
  const occupancyStep = train.occupancySegmentId
    ? routeSteps.find((step) => step.segmentId === train.occupancySegmentId)
    : undefined

  return occupancyStep ?? getTrainRouteStepFromLineMap(lineMap, train.id, routeSteps)
}

function isOwnedByAnotherTrain(
  state: LineMapRouteSegmentState | undefined,
  trainId: string,
) {
  return Boolean(state?.trainId && state.trainId !== trainId)
}

// A moving train writes only its own footprint (SBST 144457 05:26-07:05,
// 152808 03:40-03:52: the route behind a train goes back block by block as it
// leaves each block). Another train's active rail stays as it is: its
// occupancy (DISPATCHED, HELD) always; its route grant (SET) unless this train
// now stands on the rail, where the occupancy shows.
function shouldKeepOtherTrainRouteState(
  state: LineMapRouteSegmentState | undefined,
  trainId: string,
  nextStatus: LineMapRouteSegmentStatus,
) {
  if (!isOwnedByAnotherTrain(state, trainId) || !isLineMapRouteSegmentActive(state)) {
    return false
  }

  return state?.status !== 'SET' || nextStatus !== 'DISPATCHED'
}

// A rail the train has left goes back to the grant that holds it: Unset, or
// Set for another train whose route was granted over it meanwhile.
function releaseTrainRouteSegment(
  routeSegments: LineMapRuntimeState['routeSegments'],
  segmentId: string,
  trainId: string,
  updatedAt: number,
) {
  const grant = getOtherTrainRouteGrant(routeSegments, segmentId, trainId)

  if (grant) {
    setLineMapRouteSegmentState(routeSegments, segmentId, 'SET', { trainId: grant.trainId, updatedAt: grant.updatedAt })
    return
  }

  setLineMapRouteSegmentState(routeSegments, segmentId, 'UNSET', { trainId, updatedAt })
}

function releaseTrainRouteSegmentsBehind(
  routeSegments: LineMapRuntimeState['routeSegments'],
  trainId: string,
  routeSteps: readonly TrainRouteAnimationStep[],
  currentStepIndex: number,
) {
  routeSteps.slice(0, Math.max(0, currentStepIndex)).forEach((step) => {
    const state = routeSegments[step.segmentId]

    if (state?.trainId === trainId && state.status === 'UNSET') {
      releaseTrainRouteSegment(routeSegments, step.segmentId, trainId, state.updatedAt)
    }
  })
}

