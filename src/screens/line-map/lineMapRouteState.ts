import type {
  LineMapRouteSegmentStatus,
  LineMapRuntimeState,
  RouteControlMode,
  TrainState,
  TrainStatus,
} from '../../types'
import {
  EXCLUSIVE_LINE_MAP_ROUTE_SEGMENT_GROUPS,
  MAP_SECTION_OFFSETS,
  commandData,
  getRouteSegmentIdForTrain,
  lowerTrackPieces,
  platformData,
  schematicAnnotations,
  upperTrackPieces,
} from './model'
import type { LineMapSignalData } from './model'
import {
  S610_LEGACY_ROUTE_SEGMENT_MIGRATIONS,
  S610_RETIRED_ROUTE_SEGMENT_IDS,
  S610_SIGNAL_TRACK_SEGMENT_IDS,
  SIGNAL_ROUTE_DEFINITIONS,
} from './routeDefinitions'
import {
  createSignalRouteSetPatch,
  createSignalRouteUnsetPatch,
} from './scadaRouteState'
import {
  getSignalRouteDefinition,
  isLineMapRouteSegmentActive,
  getSignalRouteLabels as getSignalRouteLabelsForSignalLabel,
  getSignalTrackSegmentId,
} from './signalRouteState'
import {
  normalizeLineMapRuntimeState,
  resetLineMapRouteSegmentState,
} from './lineMapRuntimeState'
import {
  TRAIN_FLAT_RAIL_OCCUPANCY_TOLERANCE,
  TRAIN_MARKER_LOWER_ROUTE_Y,
  TRAIN_MARKER_UPPER_ROUTE_Y,
  TRAIN_ROUTE_RENDER_STEPS,
} from './trainMovementRoutes'
import { TIMETABLE_PLAYBACK_PROFILE } from './timetablePlayback'
import {
  PGC_1115_CROSSOVER_POINT_RAIL_IDS,
  setPgc1115TimetableTrainPaint,
  type Pgc1115TimetableTrainPaint,
} from './railVisualState'
import {
  enforceLineMapRailStateOwnership,
  getOtherTrainRouteGrant,
} from './lineMapRailStateAuthority'
import {
  getTrainRouteStepFromLineMap,
} from './trainRoutePlaybackState'
import {
  clearLineMapRouteSegmentState,
  clearLineMapRouteSegmentStates,
  createLineMapRouteSegmentState,
  createLineMapRouteSegmentStates,
  setLineMapRouteSegmentState,
} from './lineMapRouteSegmentState'

export function createRouteAutomationSummary(routeControlModes: Record<string, RouteControlMode>) {
  const automaticPanels = commandData.filter((command) => (routeControlModes[command.code] ?? 'OCCA') === 'OCCA')
  const manualPanels = commandData.length - automaticPanels.length

  return {
    automaticPanels: automaticPanels.length,
    manualPanels,
    text: `TIMETABLE AUTO ${automaticPanels.length}/${commandData.length} ROUTE PANELS | ${TIMETABLE_PLAYBACK_PROFILE.label}`,
  }
}

export function isPanelTimetableAutomatic(panelCode: string, routeControlModes: Record<string, RouteControlMode>) {
  return (routeControlModes[panelCode] ?? 'OCCA') === 'OCCA'
}

export function getLineMapRouteStatus(status: TrainStatus): LineMapRouteSegmentStatus {
  if (status === 'RUN') {
    return 'DISPATCHED'
  }

  if (status === 'HOLD') {
    return 'HELD'
  }

  return 'SET'
}

export function updateLineMapRouteState(
  lineMap: Partial<LineMapRuntimeState> | undefined,
  train: Pick<TrainState, 'id'>,
  status: LineMapRouteSegmentStatus,
): LineMapRuntimeState {
  const current = normalizeLineMapRuntimeState(lineMap)
  const segmentId = getRouteSegmentIdForTrain(train)

  if (!segmentId) {
    return current
  }

  const routeSegments = {
    ...current.routeSegments,
  }

  setLineMapRouteSegmentState(routeSegments, segmentId, status, { trainId: train.id })
  enforceLineMapRailStateOwnership(routeSegments, { prioritySegmentIds: [segmentId] })

  return {
    ...current,
    routeSegments,
  }
}

export function createTrainOccupancyRouteSegmentStates(
  trains: readonly TrainState[],
  lineMap: Partial<LineMapRuntimeState> | undefined,
): LineMapRuntimeState['routeSegments'] {
  return Object.fromEntries([...getTrainHeadSegmentIds(trains, lineMap).values()].map((segmentId) => [
    segmentId,
    createLineMapRouteSegmentState(segmentId, 'DISPATCHED', { updatedAt: 0 }),
  ]))
}

// The block each train on the map is drawn on (its head block; on a crossover,
// the point leg it is on), by train id.
export function getTrainHeadSegmentIds(
  trains: readonly TrainState[],
  lineMap: Partial<LineMapRuntimeState> | undefined,
) {
  const current = normalizeLineMapRuntimeState(lineMap)
  const headSegmentIds = new Map<string, string>()

  trains.filter((train) => train.lineMapVisible !== false).forEach((train) => {
    const routeStep = getTrainRouteStepFromLineMap(current, train.id, TRAIN_ROUTE_RENDER_STEPS)
    const segmentId = train.occupancySegmentId ?? routeStep?.segmentId ?? getFlatRailSegmentIdForTrain(train)

    if (segmentId) {
      headSegmentIds.set(train.id, segmentId)
    }
  })

  return headSegmentIds
}

// One red block per train, always (Haziq, 17 Dec 2026): a rail is drawn red
// only where a train is drawn (its head block; on a crossover, the point leg).
// Drawing only: the route data keep the tail's occupancy, which movement,
// waits, collision checks, signal lamps, route release and lesson checks read.
// The block behind is drawn as what it goes back to once the train has left
// it (trainRoutePlaybackState.ts, releaseTrainRouteSegment): Set (white) for
// another train's route granted over it, otherwise released (yellow).
export function createRailPaintLineMap(
  lineMap: LineMapRuntimeState,
  trains: readonly TrainState[],
): LineMapRuntimeState {
  const headSegmentIds = getTrainHeadSegmentIds(trains, lineMap)
  let routeSegments: LineMapRuntimeState['routeSegments'] | undefined

  Object.entries(lineMap.routeSegments).forEach(([segmentId, state]) => {
    const headSegmentId = state.status === 'DISPATCHED' && state.trainId ? headSegmentIds.get(state.trainId) : undefined

    if (!headSegmentId || headSegmentId === segmentId) {
      return
    }

    const grant = getOtherTrainRouteGrant(lineMap.routeSegments, segmentId, state.trainId)

    routeSegments ??= { ...lineMap.routeSegments }
    routeSegments[segmentId] = grant
      ? { ...state, status: 'SET', trainId: grant.trainId }
      : { ...state, status: 'UNSET' }
  })

  // PGC crossover stays grey for background timetable trains (Haziq, 17 Dec
  // 2026, as before wave 9): their set and released legs over P1100-P1103 and
  // 1115 are not drawn. Drawing only: the route data keep them for movement,
  // waits and the one-train-per-block checks. The block a train is drawn on
  // still shows red (trainOccupancyRouteSegments); a route another train holds
  // over the leg still shows Set.
  const timetableTrainIds = new Set(trains.filter((train) => train.timetablePlayback).map((train) => train.id))

  if (timetableTrainIds.size > 0) {
    PGC_CROSSOVER_RAIL_IDS.forEach((segmentId) => {
      const state = (routeSegments ?? lineMap.routeSegments)[segmentId]

      if (!state?.trainId || !timetableTrainIds.has(state.trainId)) {
        return
      }

      const grant = getOtherTrainRouteGrant(lineMap.routeSegments, segmentId, state.trainId)

      routeSegments ??= { ...lineMap.routeSegments }

      if (grant && !timetableTrainIds.has(grant.trainId)) {
        routeSegments[segmentId] = { ...state, status: 'SET', trainId: grant.trainId }
      } else {
        clearLineMapRouteSegmentState(routeSegments, segmentId)
      }
    })
  }

  const painted = routeSegments ?? lineMap.routeSegments

  // No cut-off crossover leg (Haziq, 17 Dec 2026): a released leg is drawn
  // whole. The point rule (lineMapRailStateAuthority.ts) clears a released
  // point once its straight is set or occupied; the point is still drawn as
  // the leg's released state, beside the straight (which keeps showing).
  CROSSOVER_LEGS.forEach(({ between, points }) => {
    // Released by a train that ran over this leg (it holds one of its points:
    // PGC 1115 lies in both crossovers).
    const released = [...points, ...between]
      .map((segmentId) => painted[segmentId])
      .find((state) => (
        state?.status === 'UNSET'
        && Boolean(state.trainId)
        && points.some((pointId) => painted[pointId]?.trainId === state.trainId)
      ))

    if (!released) {
      return
    }

    points.forEach((pointId) => {
      if (painted[pointId] || !isPointStraightActive(lineMap.routeSegments, pointId)) {
        return
      }

      routeSegments ??= { ...lineMap.routeSegments }
      routeSegments[pointId] = { ...released, segmentId: pointId }
    })
  })

  const pgc1115Paints = getPgc1115TimetableTrainPaints(lineMap, routeSegments ?? lineMap.routeSegments, trains, headSegmentIds, timetableTrainIds)

  if (pgc1115Paints.size > 0) {
    const paintLineMap = { ...lineMap, routeSegments: routeSegments ?? lineMap.routeSegments }

    setPgc1115TimetableTrainPaint(paintLineMap, pgc1115Paints)
    return paintLineMap
  }

  return routeSegments ? { ...lineMap, routeSegments } : lineMap
}

// How each PGC crossover's 1115 piece is drawn for a background timetable
// train on it whose route state is not drawn: red where the train is on 1115
// (the leg its route data hold), grey where it is on a point (the point shows
// red). Only where nothing else is drawn on that crossover.
function getPgc1115TimetableTrainPaints(
  lineMap: LineMapRuntimeState,
  painted: LineMapRuntimeState['routeSegments'],
  trains: readonly TrainState[],
  headSegmentIds: ReadonlyMap<string, string>,
  timetableTrainIds: ReadonlySet<string>,
) {
  const paints = new Map<string, Pgc1115TimetableTrainPaint>()

  Object.entries(PGC_1115_CROSSOVER_POINT_RAIL_IDS).forEach(([guideId, pointRailIds]) => {
    if (painted['rail-1115'] || pointRailIds.some((railId) => painted[railId])) {
      return
    }

    trains.forEach((train) => {
      const headSegmentId = headSegmentIds.get(train.id)

      if (!timetableTrainIds.has(train.id) || !headSegmentId) {
        return
      }

      if ((pointRailIds as readonly string[]).includes(headSegmentId)) {
        paints.set(guideId, paints.get(guideId) ?? 'grey')
      } else if (headSegmentId === 'rail-1115' && pointRailIds.some((railId) => lineMap.routeSegments[railId]?.trainId === train.id)) {
        paints.set(guideId, 'train')
      }
    })
  })

  return paints
}

// The PGC scissors crossover: its four points and track 1115 between.
const PGC_CROSSOVER_RAIL_IDS = ['rail-P1100', 'rail-P1101', 'rail-P1102', 'rail-P1103', 'rail-1115'] as const

// Each point piece and its straight (model.ts).
const POINT_STRAIGHT_SEGMENT_IDS = new Map<string, readonly string[]>(EXCLUSIVE_LINE_MAP_ROUTE_SEGMENT_GROUPS.flatMap((group) => (
  group.sides[0].map((pointId) => [pointId, group.sides.slice(1).flat()] as const)
)))
const STRAIGHT_SEGMENT_IDS = new Set<string>(EXCLUSIVE_LINE_MAP_ROUTE_SEGMENT_GROUPS.flatMap((group) => group.sides.slice(1).flat()))

// Each crossover leg's two point pieces and the track between (PGC 1115), as
// the routes run over them. Two points with a straight track between (P606, 614,
// P610) are not a crossover.
const CROSSOVER_LEGS = [...new Map(SIGNAL_ROUTE_DEFINITIONS.flatMap((route) => {
  const ids = route.realSegmentIds as readonly string[]

  return ids.flatMap((id, start) => {
    const end = ids.findIndex((other, index) => index > start && POINT_STRAIGHT_SEGMENT_IDS.has(other))

    if (!POINT_STRAIGHT_SEGMENT_IDS.has(id) || end < 0 || ids.slice(start + 1, end).some((other) => STRAIGHT_SEGMENT_IDS.has(other))) {
      return []
    }

    const points = [id, ids[end]].sort()

    return [[points.join('|'), { between: ids.slice(start + 1, end), points }] as const]
  })
})).values()]

function isPointStraightActive(routeSegments: LineMapRuntimeState['routeSegments'], pointId: string) {
  return (POINT_STRAIGHT_SEGMENT_IDS.get(pointId) ?? []).some((segmentId) => isLineMapRouteSegmentActive(routeSegments[segmentId]))
}

export function getSignalNumber(signal: LineMapSignalData) {
  return signal.label.replace(/\D/g, '') || '000'
}

export function getSignalStationCode(signal: LineMapSignalData) {
  return platformData.reduce((closest, platform) => (
    Math.abs(platform.x - signal.x) < Math.abs(closest.x - signal.x) ? platform : closest
  )).code
}

export function getSignalEquipmentLabel(signal: LineMapSignalData) {
  const equipmentOverrides: Record<string, string> = {
    S608: 'SIG/SKG/S03/SIGN0608',
    S613: 'SIG/SKG/N03/SIGN0613',
    S655: 'SIG/SKG/RT1/SIGN0655',
    S700: 'SIG/PGL/S02/SIGN0700',
    S1104: 'SIG/PGC/N01/SIGN1104',
  }

  if (equipmentOverrides[signal.label]) {
    return equipmentOverrides[signal.label]
  }

  return `SIG/${getSignalStationCode(signal)}/S01/SIGN${getSignalNumber(signal).padStart(4, '0')}`
}

export function getSignalRouteLabels(signal: LineMapSignalData) {
  return getSignalRouteLabelsForSignalLabel(signal.label)
}

export function updateLineMapSignalTrackState(
  lineMap: Partial<LineMapRuntimeState> | undefined,
  signal: LineMapSignalData,
  train: Pick<TrainState, 'id'>,
  status: LineMapRouteSegmentStatus,
  routeLabel: string,
): LineMapRuntimeState {
  const current = normalizeLineMapRuntimeState(lineMap)
  const routeSegments = { ...current.routeSegments }
  const routeDefinition = getSignalRouteDefinition(signal.label, routeLabel)

  if (!routeDefinition) {
    return current
  }

  if (signal.label === 'S610') {
    clearLineMapRouteSegmentStates(routeSegments, S610_SIGNAL_TRACK_SEGMENT_IDS)
    clearLineMapRouteSegmentStates(routeSegments, S610_RETIRED_ROUTE_SEGMENT_IDS)
    S610_LEGACY_ROUTE_SEGMENT_MIGRATIONS.forEach(([legacySegmentId, migratedSegmentId]) => {
      clearLineMapRouteSegmentState(routeSegments, legacySegmentId)
      clearLineMapRouteSegmentState(routeSegments, migratedSegmentId)
    })
  }

  const routePatch = createSignalRouteSetPatch(routeDefinition, train, status)

  Object.assign(routeSegments, routePatch.routeSegments)
  enforceLineMapRailStateOwnership(routeSegments, { prioritySegmentIds: routePatch.prioritySegmentIds })

  return {
    ...current,
    routeSegments,
  }
}

export function clearLineMapSignalTrackState(
  lineMap: Partial<LineMapRuntimeState> | undefined,
  signal: LineMapSignalData,
  routeLabel: string,
): LineMapRuntimeState {
  const current = normalizeLineMapRuntimeState(lineMap)
  const routeSegments = { ...current.routeSegments }
  const routeDefinition = getSignalRouteDefinition(signal.label, routeLabel)

  resetLineMapRouteSegmentState(routeSegments, getSignalTrackSegmentId(signal))

  if (routeDefinition) {
    // The route's crossover legs that are set now: after Unset they read
    // unset (yellow), like straight track, not blank (slide 17).
    const setLegSegmentIds = routeDefinition.commandSegmentIds.filter((segmentId) => (
      /^rail-P[0-9]+$/.test(segmentId) && isLineMapRouteSegmentActive(routeSegments[segmentId])
    ))

    routeDefinition.commandStateSegmentIds.forEach((segmentId) => {
      resetLineMapRouteSegmentState(routeSegments, segmentId)
    })

    const routePatch = createSignalRouteUnsetPatch(routeDefinition)

    clearLineMapRouteSegmentStates(routeSegments, routePatch.removeSegmentIds)
    routePatch.resetSegmentIds.forEach((segmentId) => {
      resetLineMapRouteSegmentState(routeSegments, segmentId)
    })
    Object.assign(routeSegments, routePatch.routeSegments)
    enforceLineMapRailStateOwnership(routeSegments, { prioritySegmentIds: routePatch.prioritySegmentIds })
    Object.assign(routeSegments, createLineMapRouteSegmentStates(setLegSegmentIds, 'UNSET'))
    enforceLineMapRailStateOwnership(routeSegments)

    if (signal.label === 'S610') {
      clearLineMapRouteSegmentStates(routeSegments, S610_RETIRED_ROUTE_SEGMENT_IDS)
      S610_LEGACY_ROUTE_SEGMENT_MIGRATIONS.forEach(([legacySegmentId]) => {
        clearLineMapRouteSegmentState(routeSegments, legacySegmentId)
      })
    }

    return {
      ...current,
      routeSegments,
    }
  }

  return current
}

function getFlatRailSegmentIdForTrain(train: TrainState) {
  const track = getFlatRailTrackForTrain(train)

  if (!track) {
    return ''
  }

  const pieces = track === 'upper' ? upperTrackPieces : lowerTrackPieces
  const section = getOccupancyRailSection(train.x)
  const nearestPiece = pieces
    .filter((piece) => getOccupancyRailSection(piece.x).name === section.name)
    .reduce<(typeof pieces)[number] | undefined>((closest, piece) => {
      if (!closest) {
        return piece
      }

      const pieceDistance = getTrainDistanceFromTrackPiece(train.x, piece)
      const closestDistance = getTrainDistanceFromTrackPiece(train.x, closest)
      const pieceCenterDistance = Math.abs(train.x - (piece.x + piece.width / 2))
      const closestCenterDistance = Math.abs(train.x - (closest.x + closest.width / 2))

      return pieceDistance < closestDistance || (pieceDistance === closestDistance && pieceCenterDistance < closestCenterDistance)
        ? piece
        : closest
    }, undefined)

  if (!nearestPiece || getTrainDistanceFromTrackPiece(train.x, nearestPiece) > TRAIN_FLAT_RAIL_OCCUPANCY_TOLERANCE) {
    return ''
  }

  const label = getOccupancyTrackPieceLabel(nearestPiece, track)

  return label
    ? `rail-${normalizeOccupancyRailLabel(label)}`
    : `rail-unlabelled-${track}-${section.name}-${Math.round(nearestPiece.x - section.start)}-${Math.round(nearestPiece.width)}`
}

function getFlatRailTrackForTrain(train: TrainState): 'lower' | 'upper' | '' {
  const upperDistance = Math.abs(train.y - TRAIN_MARKER_UPPER_ROUTE_Y)
  const lowerDistance = Math.abs(train.y - TRAIN_MARKER_LOWER_ROUTE_Y)
  const closestDistance = Math.min(upperDistance, lowerDistance)

  if (closestDistance > TRAIN_FLAT_RAIL_OCCUPANCY_TOLERANCE) {
    return ''
  }

  return upperDistance <= lowerDistance ? 'upper' : 'lower'
}

function getTrainDistanceFromTrackPiece(
  trainX: number,
  piece: (typeof upperTrackPieces)[number] | (typeof lowerTrackPieces)[number],
) {
  if (trainX >= piece.x && trainX <= piece.x + piece.width) {
    return 0
  }

  return Math.min(Math.abs(trainX - piece.x), Math.abs(trainX - (piece.x + piece.width)))
}

function getOccupancyTrackPieceLabel(
  piece: (typeof upperTrackPieces)[number] | (typeof lowerTrackPieces)[number],
  track: 'lower' | 'upper',
) {
  const section = getOccupancyRailSection(piece.x)
  const labelY = track === 'upper' ? 211 : 478
  const centerX = piece.x + piece.width / 2
  const candidates = schematicAnnotations.filter((annotation) => (
    annotation.y === labelY
    && getOccupancyRailSection(annotation.x).name === section.name
  ))
  const labelsOnPiece = candidates.filter((annotation) => (
    annotation.x >= piece.x - 4 && annotation.x <= piece.x + piece.width + 4
  ))
  const labelsToCompare = labelsOnPiece.length ? labelsOnPiece : candidates
  const closest = labelsToCompare.reduce<(typeof labelsToCompare)[number] | undefined>((current, annotation) => {
    if (!current) {
      return annotation
    }

    return Math.abs(annotation.x - centerX) < Math.abs(current.x - centerX) ? annotation : current
  }, undefined)

  return closest && Math.abs(closest.x - centerX) <= 96 ? closest.label : ''
}

function getOccupancyRailSection(x: number) {
  const sections = [
    { name: 'section01', start: MAP_SECTION_OFFSETS.section01 },
    { name: 'section02', start: MAP_SECTION_OFFSETS.section02 },
    { name: 'section03', start: MAP_SECTION_OFFSETS.section03 },
    { name: 'section04', start: MAP_SECTION_OFFSETS.section04 },
  ] as const

  return sections.reduce((current, section) => (
    x >= section.start ? section : current
  ), sections[0])
}

function normalizeOccupancyRailLabel(label: string) {
  return label.replace(/[^A-Za-z0-9]+/g, '-').replace(/^-|-$/g, '')
}
