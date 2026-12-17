import type { LineMapRuntimeState } from '../../types'
import { getLineMapBaseRailVisualState } from './lineMapBaseRailVisualState'
import { EXCLUSIVE_LINE_MAP_ROUTE_SEGMENT_GROUPS, routeSegmentData } from './model'
import { getRouteSegmentRailId } from './railIds'

const BLOCKED_STRAIGHT_RAIL_COLOR = '#63869a'
const BLOCKED_STRAIGHT_RAIL_OPACITY = 0.28

export const DEFAULT_RAIL_VISUAL_PAINT = { color: '#63869a', opacity: 0.28 } as const

const STRAIGHT_RAIL_BLOCKING_SLANTED_SEGMENT_IDS = EXCLUSIVE_LINE_MAP_ROUTE_SEGMENT_GROUPS.reduce<Record<string, string[]>>((mapping, group) => {
  const slantedSegmentIds = group.sides[0].filter((segmentId) => /^rail-P/i.test(segmentId))

  group.sides.slice(1).flat().forEach((segmentId) => {
    if (!/^rail-(?!P)/i.test(segmentId)) {
      return
    }

    mapping[segmentId] = [
      ...(mapping[segmentId] ?? []),
      ...slantedSegmentIds,
    ]
  })

  return mapping
}, {})

const ROUTE_SEGMENTS_BY_RAIL_ID = new Map(routeSegmentData.map((segment) => [
  getRouteSegmentRailId(segment),
  segment,
]))

const STATELESS_VISUAL_RAIL_IDS = new Set([
  'rail-1107-to-1115-background',
  'rail-1115',
  'rail-1115-to-1104-background',
])

export type RailRuntimeState = LineMapRuntimeState['routeSegments'][string]

export type RailVisualPaint = {
  color?: string
  opacity?: number
}

const RAIL_DISPLAY_STATE_PRIORITY: Record<LineMapRuntimeState['routeSegments'][string]['status'], number> = {
  DISPATCHED: 4,
  UNSET: 3,
  HELD: 2,
  SET: 1,
}

export function isStatelessVisualRail(railId: string) {
  return STATELESS_VISUAL_RAIL_IDS.has(railId) || railId.endsWith('-background')
}

export function isRouteRailDisplaySuppressed(lineMap: LineMapRuntimeState, railId: string) {
  return isStatelessVisualRail(railId) || isStraightRailBlockedBySlantedRoute(lineMap, railId)
}

function isStraightRailBlockedBySlantedRoute(lineMap: LineMapRuntimeState, railId: string) {
  const blockingSlantedSegmentIds = STRAIGHT_RAIL_BLOCKING_SLANTED_SEGMENT_IDS[railId]
  // A set or occupied straight always shows: a released point beside it (a
  // crossover leg drawn whole) never hides it.
  const straightActive = ['DISPATCHED', 'HELD', 'SET'].includes(lineMap.routeSegments[railId]?.status ?? '')

  return Boolean(blockingSlantedSegmentIds?.some((segmentId) => {
    const slantedState = lineMap.routeSegments[segmentId]

    if (straightActive && slantedState?.status === 'UNSET') {
      return false
    }

    return isRouteStateBlockingStraightRail(slantedState) || isIdleRouteSegmentBlockingStraightRail(segmentId)
  }))
}

function isRouteStateBlockingStraightRail(state?: RailRuntimeState) {
  return Boolean(state && ['DISPATCHED', 'HELD', 'SET', 'UNSET'].includes(state.status))
}

function isIdleRouteSegmentBlockingStraightRail(segmentId: string) {
  const segment = ROUTE_SEGMENTS_BY_RAIL_ID.get(segmentId)

  return Boolean(
    segment
    && 'idleColor' in segment
    && segment.idleColor === '#eedc7f'
    && (!('idleOpacity' in segment) || segment.idleOpacity === undefined || segment.idleOpacity >= 1),
  )
}

function getRouteRailRouteState(
  lineMap: LineMapRuntimeState,
  railId: string,
  segmentRailId: string,
  fallbackRouteState: RailRuntimeState | undefined,
) {
  const safeFallbackRouteState = isRouteRailDisplaySuppressed(lineMap, segmentRailId) ? undefined : fallbackRouteState

  return railId === segmentRailId
    ? safeFallbackRouteState
    : selectRailVisualDisplayState(lineMap.routeSegments[railId], safeFallbackRouteState)
}

export function selectRailVisualDisplayState(...states: (RailRuntimeState | undefined)[]) {
  return states.reduce<RailRuntimeState | undefined>((selectedState, candidateState) => {
    if (!candidateState) {
      return selectedState
    }

    if (!selectedState) {
      return candidateState
    }

    return RAIL_DISPLAY_STATE_PRIORITY[candidateState.status] > RAIL_DISPLAY_STATE_PRIORITY[selectedState.status]
      ? candidateState
      : selectedState
  }, undefined)
}

export function resolveRailVisualPaint({
  lineMap,
  railId,
  modelPaint = DEFAULT_RAIL_VISUAL_PAINT,
  baseState,
  occupancyState,
  routeState,
  suppressedPaint,
}: {
  lineMap: LineMapRuntimeState
  railId: string
  modelPaint?: RailVisualPaint
  baseState?: RailRuntimeState
  occupancyState?: RailRuntimeState
  routeState?: RailRuntimeState
  suppressedPaint?: RailVisualPaint
}) {
  const suppressed = isRouteRailDisplaySuppressed(lineMap, railId)
  const displayState = suppressed ? undefined : selectRailVisualDisplayState(occupancyState, routeState)
  const basePaint = baseState ? getRouteSegmentPaint(baseState) : undefined

  if (displayState) {
    return {
      ...getRouteSegmentPaint(displayState),
      displayState,
      suppressed,
    }
  }

  return {
    ...(suppressed ? suppressedPaint ?? modelPaint : basePaint ?? modelPaint),
    displayState,
    suppressed,
  }
}

export function resolveRouteRailVisualPaint({
  fallbackRouteState,
  lineMap,
  modelPaint,
  railId,
  segmentRailId,
  trainOccupancyRouteSegments,
}: {
  fallbackRouteState?: RailRuntimeState
  lineMap: LineMapRuntimeState
  modelPaint: RailVisualPaint
  railId: string
  segmentRailId: string
  trainOccupancyRouteSegments: LineMapRuntimeState['routeSegments']
}) {
  return resolveRailVisualPaint({
    lineMap,
    railId,
    modelPaint,
    baseState: selectRailVisualDisplayState(
      getLineMapBaseRailVisualState(railId),
      getLineMapBaseRailVisualState(segmentRailId),
    ),
    occupancyState: trainOccupancyRouteSegments[railId] ?? trainOccupancyRouteSegments[segmentRailId],
    routeState: getRouteRailRouteState(lineMap, railId, segmentRailId, fallbackRouteState),
  })
}

// Track 1115 is the middle of both PGC scissors crossovers. Each crossover
// draws its own 1115 piece, shown only while a route or train uses that
// crossover (its points carry a state); otherwise it stays a grey outline.
export const PGC_1115_CROSSOVER_POINT_RAIL_IDS: Readonly<Record<string, readonly [string, string]>> = {
  'pgc-1107-to-1104-guide': ['rail-P1103', 'rail-P1100'],
  'pgc-1115-p1101-p1102-guide': ['rail-P1101', 'rail-P1102'],
}

// A background timetable train on a PGC crossover whose route state is not
// drawn (lineMapRouteState.ts, createRailPaintLineMap): per crossover, how its
// 1115 piece is drawn. 'train': the train is on 1115, drawn red there;
// 'grey': the train is on a point, which shows red by itself.
export type Pgc1115TimetableTrainPaint = 'train' | 'grey'

const PGC_1115_TIMETABLE_TRAIN_PAINT = new WeakMap<LineMapRuntimeState, ReadonlyMap<string, Pgc1115TimetableTrainPaint>>()

export function setPgc1115TimetableTrainPaint(lineMap: LineMapRuntimeState, paints: ReadonlyMap<string, Pgc1115TimetableTrainPaint>) {
  PGC_1115_TIMETABLE_TRAIN_PAINT.set(lineMap, paints)
}

export function resolvePgc1115CrossoverPaint({
  guideId,
  lineMap,
  modelPaint = DEFAULT_RAIL_VISUAL_PAINT,
  trainOccupancyRouteSegments,
}: {
  guideId: string
  lineMap: LineMapRuntimeState
  modelPaint?: RailVisualPaint
  trainOccupancyRouteSegments: LineMapRuntimeState['routeSegments']
}) {
  const pointRailIds = PGC_1115_CROSSOVER_POINT_RAIL_IDS[guideId]

  if (!pointRailIds) {
    return undefined
  }

  const timetableTrainPaint = PGC_1115_TIMETABLE_TRAIN_PAINT.get(lineMap)?.get(guideId)
  const trainOn1115 = trainOccupancyRouteSegments['rail-1115']

  if (timetableTrainPaint === 'train' && trainOn1115) {
    return { ...getRouteSegmentPaint(trainOn1115), displayState: trainOn1115, suppressed: false }
  }

  if (timetableTrainPaint === 'grey') {
    return { ...modelPaint, displayState: undefined, suppressed: true }
  }

  const pointState = selectRailVisualDisplayState(...pointRailIds.flatMap((railId) => [
    trainOccupancyRouteSegments[railId],
    lineMap.routeSegments[railId],
  ]))
  const displayState = pointState
    ? selectRailVisualDisplayState(
        trainOccupancyRouteSegments['rail-1115'],
        lineMap.routeSegments['rail-1115'],
      ) ?? pointState
    : undefined

  return displayState
    ? { ...getRouteSegmentPaint(displayState), displayState, suppressed: false }
    : { ...modelPaint, displayState, suppressed: true }
}

export function getBlockedStraightRailPaint(piece: object) {
  return {
    color: 'color' in piece && typeof piece.color === 'string' ? piece.color : BLOCKED_STRAIGHT_RAIL_COLOR,
    opacity: 'opacity' in piece && typeof piece.opacity === 'number' ? piece.opacity : BLOCKED_STRAIGHT_RAIL_OPACITY,
  }
}

export function getRouteSegmentPaint(state?: RailRuntimeState) {
  if (state?.status === 'DISPATCHED') {
    return { color: '#ff0000', opacity: 1 }
  }

  // Yellow: no route set (at rest, after Unset, after a train has passed);
  // white: route set (SBST, OCC - Withdraw & Launch Trains, slide 17).
  if (state?.status === 'UNSET') {
    return { color: '#eedc7f', opacity: 1 }
  }

  if (state) {
    return { color: '#ffffff', opacity: 1 }
  }

  return DEFAULT_RAIL_VISUAL_PAINT
}
