import { serverNowMs } from '../../serverTime'
import type { LineMapRouteSegmentStatus, LineMapRuntimeState, TrainState } from '../../types'
import type { SignalRouteDefinition } from './routeDefinitions'
import type { TrainRouteAnimationStep } from './trainMovementRoutes'
import {
  createLineMapRouteSegmentStates,
  setLineMapRouteSegmentState,
} from './lineMapRouteSegmentState'

type CreateTrainMovementRouteSegmentStateOptions = {
  // The train stands at a platform: it fits the platform block, so no block
  // behind it is occupied (144457 06:16).
  stopped?: boolean
  shouldPreserveSegmentState?: (
    segmentId: string,
    currentState: LineMapRuntimeState['routeSegments'][string] | undefined,
    nextStatus: LineMapRouteSegmentStatus,
  ) => boolean
}

export function createRouteCommandSegmentStates(
  segmentIds: readonly string[],
  train: Pick<TrainState, 'id'>,
  status: LineMapRouteSegmentStatus,
): LineMapRuntimeState['routeSegments'] {
  return createLineMapRouteSegmentStates(segmentIds, status, { trainId: train.id })
}

export function createUnsetRouteSegmentStates(
  routeSegmentIds: readonly string[],
): LineMapRuntimeState['routeSegments'] {
  return createLineMapRouteSegmentStates(routeSegmentIds, 'UNSET')
}

export function createSignalRouteSetPatch(
  routeDefinition: SignalRouteDefinition,
  train: Pick<TrainState, 'id'>,
  status: LineMapRouteSegmentStatus,
) {
  return {
    prioritySegmentIds: routeDefinition.realSegmentIds,
    routeSegments: createRouteCommandSegmentStates(routeDefinition.commandSegmentIds, train, status),
  }
}

export function createSignalRouteUnsetPatch(routeDefinition: SignalRouteDefinition) {
  if (routeDefinition.keepRealSegmentsUnsetOnUnset) {
    return {
      prioritySegmentIds: routeDefinition.realSegmentIds,
      removeSegmentIds: routeDefinition.commandStateSegmentIds,
      resetSegmentIds: [] as string[],
      routeSegments: createUnsetRouteSegmentStates(routeDefinition.realSegmentIds),
    }
  }

  return {
    prioritySegmentIds: [] as string[],
    removeSegmentIds: [] as string[],
    resetSegmentIds: routeDefinition.commandSegmentIds,
    routeSegments: {},
  }
}

export function getSignalRouteCommandMarkerSegmentIds(routeDefinition: SignalRouteDefinition) {
  const realSegmentIdSet = new Set(routeDefinition.realSegmentIds)

  return routeDefinition.commandStateSegmentIds.filter((segmentId) => !realSegmentIdSet.has(segmentId))
}

export function shouldClearCompletedRouteCommandState(
  routeSegments: LineMapRuntimeState['routeSegments'],
  trainId: string,
  commandSegmentId: string,
  routeSegmentIds: readonly string[],
  isCommandState: (state: LineMapRuntimeState['routeSegments'][string] | undefined) => boolean,
) {
  if (!isCommandState(routeSegments[commandSegmentId])) {
    return false
  }

  return routeSegmentIds.every((segmentId) => {
    const state = routeSegments[segmentId]

    return state?.status === 'UNSET' && state.trainId === trainId
  })
}

export function createTrainMovementRouteSegmentStates(
  currentRouteSegments: LineMapRuntimeState['routeSegments'],
  trainId: string,
  routeSteps: readonly TrainRouteAnimationStep[],
  currentStepIndex: number,
  options: CreateTrainMovementRouteSegmentStateOptions = {},
) {
  const routeSegments = { ...currentRouteSegments }
  const updatedAt = serverNowMs()
  const tailStepIndex = options.stopped ? undefined : getTrainMovementTailStepIndex(routeSteps, currentStepIndex)
  const statuses = new Map<string, LineMapRouteSegmentStatus>()

  // One status per block: a block two steps share takes the stronger one.
  routeSteps.forEach((step, stepIndex) => {
    const status = getTrainMovementStepStatus(stepIndex, currentStepIndex, tailStepIndex)
    const previous = statuses.get(step.segmentId)

    if (!previous || TRAIN_MOVEMENT_STATUS_RANK[status] > TRAIN_MOVEMENT_STATUS_RANK[previous]) {
      statuses.set(step.segmentId, status)
    }
  })

  statuses.forEach((nextStatus, segmentId) => {
    if (options.shouldPreserveSegmentState?.(segmentId, routeSegments[segmentId], nextStatus)) {
      return
    }

    setLineMapRouteSegmentState(
      routeSegments,
      segmentId,
      nextStatus,
      { trainId, updatedAt },
    )
  })

  return routeSegments
}

const TRAIN_MOVEMENT_STATUS_RANK: Readonly<Record<LineMapRouteSegmentStatus, number>> = {
  DISPATCHED: 3,
  HELD: 3,
  SET: 2,
  UNSET: 1,
}

// The block behind the head block, which the tail of a moving train still
// occupies (144457 06:20: head in 708, 710 still red; 152808 03:50: head in
// 704, 706 still red). Undefined at the start of the route.
function getTrainMovementTailStepIndex(routeSteps: readonly TrainRouteAnimationStep[], currentStepIndex: number) {
  const headSegmentId = routeSteps[currentStepIndex]?.segmentId

  for (let stepIndex = currentStepIndex - 1; stepIndex >= 0; stepIndex -= 1) {
    if (routeSteps[stepIndex].segmentId !== headSegmentId) {
      return stepIndex
    }
  }

  return undefined
}

// A train shows red (occupied) on the block its head is in and on the block
// its tail is still in; the blocks ahead stay white (set) and the blocks it
// has left are released. SBST 144457 06:12-06:20 and 152808 03:40-03:50: the
// block ahead of the head is never red.
export function getTrainMovementStepStatus(
  stepIndex: number,
  currentStepIndex: number,
  tailStepIndex?: number,
): LineMapRouteSegmentStatus {
  if (stepIndex === currentStepIndex || (tailStepIndex !== undefined && stepIndex >= tailStepIndex && stepIndex < currentStepIndex)) {
    return 'DISPATCHED'
  }

  if (stepIndex < currentStepIndex) {
    return 'UNSET'
  }

  return 'SET'
}

export function getTrainRouteStepIndexFromRouteSegments(
  routeSegments: LineMapRuntimeState['routeSegments'],
  trainId: string,
  routeSteps: readonly TrainRouteAnimationStep[],
) {
  // The head: the furthest occupied block (the tail block behind it is red too).
  const dispatchedStepIndex = routeSteps.findLastIndex((step) => {
    const state = routeSegments[step.segmentId]

    return state?.status === 'DISPATCHED' && state.trainId === trainId
  })

  return dispatchedStepIndex >= 0 ? dispatchedStepIndex : undefined
}

export function getTrainRouteStepFromRouteSegments(
  routeSegments: LineMapRuntimeState['routeSegments'],
  trainId: string,
  routeSteps: readonly TrainRouteAnimationStep[],
) {
  return routeSteps.findLast((step) => {
    const state = routeSegments[step.segmentId]

    return state?.status === 'DISPATCHED' && state.trainId === trainId
  })
}
