import type { LineMapRuntimeState } from '../../types'
import type { SignalRouteDefinition } from './routeDefinitions'
import { EXCLUSIVE_LINE_MAP_ROUTE_SEGMENT_GROUPS } from './model'
import { SIGNAL_ROUTE_DEFINITIONS } from './routeDefinitions'
import {
  getSignalRouteCommandMarkerSegmentIds,
  shouldClearCompletedRouteCommandState,
} from './scadaRouteState'
import {
  clearLineMapRouteSegmentState,
} from './lineMapRouteSegmentState'
import {
  isLineMapRouteSegmentActive,
  isSignalRouteCommandState,
} from './signalRouteState'

export type LineMapRailStateOwnershipOptions = {
  completedTrainId?: string
  prioritySegmentIds?: readonly string[]
}

export function enforceLineMapRailStateOwnership(
  routeSegments: LineMapRuntimeState['routeSegments'],
  options: LineMapRailStateOwnershipOptions = {},
) {
  enforceExclusiveRailGroupOwnership(routeSegments, options.prioritySegmentIds)

  if (options.completedTrainId) {
    clearCompletedSignalRouteCommandStates(routeSegments, options.completedTrainId)
  }
}

export function withLineMapRailStateOwnership(
  routeSegments: LineMapRuntimeState['routeSegments'],
  options: LineMapRailStateOwnershipOptions = {},
) {
  const next = { ...routeSegments }

  enforceLineMapRailStateOwnership(next, options)

  return next
}

export function getExclusiveLineMapRailSegmentIds(segmentIds: readonly string[]) {
  const segmentIdSet = new Set(segmentIds.filter(Boolean))
  const exclusiveSegmentIds = new Set<string>()

  EXCLUSIVE_LINE_MAP_ROUTE_SEGMENT_GROUPS.forEach((group) => {
    const hasRequestedSegment = group.sides.some((side) => (
      side.some((segmentId) => segmentIdSet.has(segmentId))
    ))

    if (!hasRequestedSegment) {
      return
    }

    group.sides.flat().forEach((segmentId) => {
      exclusiveSegmentIds.add(segmentId)
    })
  })

  segmentIdSet.forEach((segmentId) => {
    exclusiveSegmentIds.add(segmentId)
  })

  return [...exclusiveSegmentIds]
}

function enforceExclusiveRailGroupOwnership(
  routeSegments: LineMapRuntimeState['routeSegments'],
  prioritySegmentIds: readonly string[] = [],
) {
  const prioritySegmentIdSet = new Set(prioritySegmentIds)

  EXCLUSIVE_LINE_MAP_ROUTE_SEGMENT_GROUPS.forEach((group) => {
    const requestedSideIndex = group.sides.findIndex((side) => side.some((segmentId) => prioritySegmentIdSet.has(segmentId)))
    // A released (Unset) rail never clears a set or occupied rail on the
    // other side: only an active rail claims its side of a crossover.
    // A point lies one way at a time: a route set ahead (not yet occupied)
    // does not throw a point another train's route already holds (B6: the
    // two routes took the point in turn and the rails flashed). An occupied
    // rail always shows.
    const prioritySideIndex = requestedSideIndex >= 0 && (
      isReleasedSideAgainstActiveSide(routeSegments, group.sides, requestedSideIndex)
      || isSetSideAgainstAnotherTrainsSide(routeSegments, group.sides, requestedSideIndex)
    )
      ? -1
      : requestedSideIndex
    const keepSideIndex = prioritySideIndex >= 0
      ? prioritySideIndex
      : getExclusiveRailGroupSideToKeep(routeSegments, group.sides, group.preferredSide)

    if (keepSideIndex === undefined) {
      return
    }

    group.sides.forEach((side, sideIndex) => {
      if (sideIndex === keepSideIndex) {
        return
      }

      side.forEach((segmentId) => {
        clearLineMapRouteSegmentState(routeSegments, segmentId)
      })
    })
  })
}

function isSetSideAgainstAnotherTrainsSide(
  routeSegments: LineMapRuntimeState['routeSegments'],
  sides: readonly (readonly string[])[],
  sideIndex: number,
) {
  const requested = sides[sideIndex].map((segmentId) => routeSegments[segmentId]).filter(isLineMapRouteSegmentActive)

  if (requested.length === 0 || requested.some((state) => state!.status !== 'SET')) {
    return false
  }

  const requestingTrainIds = new Set(requested.map((state) => state!.trainId))

  return sides.some((side, index) => index !== sideIndex && side.some((segmentId) => {
    const state = routeSegments[segmentId]

    return isLineMapRouteSegmentActive(state) && Boolean(state!.trainId) && !requestingTrainIds.has(state!.trainId)
  }))
}

function isReleasedSideAgainstActiveSide(
  routeSegments: LineMapRuntimeState['routeSegments'],
  sides: readonly (readonly string[])[],
  sideIndex: number,
) {
  const sideIsActive = (side: readonly string[]) => side.some((segmentId) => isLineMapRouteSegmentActive(routeSegments[segmentId]))

  return !sideIsActive(sides[sideIndex]) && sides.some((side, index) => index !== sideIndex && sideIsActive(side))
}

function clearCompletedRouteCommandState(
  routeSegments: LineMapRuntimeState['routeSegments'],
  trainId: string,
  commandSegmentId: string,
  routeSegmentIds: readonly string[],
) {
  if (
    shouldClearCompletedRouteCommandState(
      routeSegments,
      trainId,
      commandSegmentId,
      routeSegmentIds,
      isSignalRouteCommandState,
    )
  ) {
    clearLineMapRouteSegmentState(routeSegments, commandSegmentId)
  }
}

// A movement completes only its own route grants: a marker another train (or
// no train: a fleeted route) holds is a newer or separate grant and stays.
function clearCompletedSignalRouteCommandStates(
  routeSegments: LineMapRuntimeState['routeSegments'],
  trainId: string,
) {
  const activeRouteDefinitions = SIGNAL_ROUTE_DEFINITIONS.filter((routeDefinition) => (
    getSignalRouteCommandMarkerSegmentIds(routeDefinition).some((commandSegmentId) => (
      isSignalRouteCommandState(routeSegments[commandSegmentId])
    ))
  ))

  SIGNAL_ROUTE_DEFINITIONS.forEach((routeDefinition) => {
    getSignalRouteCommandMarkerSegmentIds(routeDefinition).forEach((commandSegmentId) => {
      if (routeSegments[commandSegmentId]?.trainId !== trainId) {
        return
      }

      clearCompletedRouteCommandState(
        routeSegments,
        trainId,
        commandSegmentId,
        getRouteSegmentIdsForCommandClear(routeDefinition, activeRouteDefinitions),
      )
    })
  })
}

function getRouteSegmentIdsForCommandClear(
  routeDefinition: SignalRouteDefinition,
  activeRouteDefinitions: readonly SignalRouteDefinition[],
) {
  const activeSharedSegmentIds = new Set(
    activeRouteDefinitions
      .filter((activeRouteDefinition) => activeRouteDefinition !== routeDefinition)
      .flatMap((activeRouteDefinition) => activeRouteDefinition.realSegmentIds),
  )

  return routeDefinition.realSegmentIds.filter((segmentId) => (
    !activeSharedSegmentIds.has(segmentId)
  ))
}

function getExclusiveRailGroupSideToKeep(
  routeSegments: LineMapRuntimeState['routeSegments'],
  sides: readonly (readonly string[])[],
  preferredSide: number,
) {
  const sideScores = sides.map((side) => Math.max(...side.map((segmentId) => getRailGroupOwnershipScore(routeSegments[segmentId]))))
  const presentSides = sideScores.filter((score) => score > 0).length

  if (presentSides <= 1) {
    return undefined
  }

  const highestScore = Math.max(...sideScores)
  const highestScoreSideIndexes = sideScores
    .map((score, sideIndex) => ({ score, sideIndex }))
    .filter(({ score }) => score === highestScore)
    .map(({ sideIndex }) => sideIndex)

  return highestScoreSideIndexes.includes(preferredSide) ? preferredSide : highestScoreSideIndexes[0]
}

function getRailGroupOwnershipScore(state: LineMapRuntimeState['routeSegments'][string] | undefined) {
  if (!state) {
    return 0
  }

  if (isSeededLineMapRouteSegmentState(state)) {
    return 1
  }

  if (isLineMapRouteSegmentActive(state)) {
    return 3
  }

  return state.updatedAt > 0 ? 2 : 1
}

export function isSeededLineMapRouteSegmentState(state: LineMapRuntimeState['routeSegments'][string] | undefined) {
  return Boolean(state && state.updatedAt === 0 && state.trainId === '')
}

// The route grant of another train that runs over a real rail: the command
// marker (Define Route -> Set) of a route through the rail, active and held by
// a train other than `trainId`. A fleeted route (no train) is not counted.
export function getOtherTrainRouteGrant(
  routeSegments: LineMapRuntimeState['routeSegments'],
  segmentId: string,
  trainId: string,
) {
  for (const routeDefinition of SIGNAL_ROUTE_DEFINITIONS) {
    if (!(routeDefinition.realSegmentIds as readonly string[]).includes(segmentId)) {
      continue
    }

    for (const markerSegmentId of getSignalRouteCommandMarkerSegmentIds(routeDefinition)) {
      const marker = routeSegments[markerSegmentId]

      if (isSignalRouteCommandState(marker) && marker && marker.trainId && marker.trainId !== trainId) {
        return marker
      }
    }
  }

  return undefined
}
