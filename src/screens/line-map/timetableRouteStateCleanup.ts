import type { LineMapRuntimeState } from '../../types'
import { clearLineMapRouteSegmentState } from './lineMapRouteSegmentState'

// Crossovers timetable trains run over: the RT1 launch (P609, P611), and the
// PGC crossovers to and from the platform the timetable names (photo
// 20260226_102645, Line 04: PGCN departure over P1103, 1115, P1100; PGCS
// arrival over P1101, 1115, P1102).
const TIMETABLE_ALLOWED_GUIDE_RAIL_IDS = new Set([
  'rail-P609',
  'rail-P611',
  'rail-P1100',
  'rail-P1101',
  'rail-P1102',
  'rail-P1103',
  'rail-1115',
])

export function isTimetableIneligibleGuideRailId(segmentId: string) {
  if (TIMETABLE_ALLOWED_GUIDE_RAIL_IDS.has(segmentId)) {
    return false
  }

  return segmentId.startsWith('rail-P')
    || segmentId === 'rail-1115'
    || segmentId.endsWith('-background')
}

export function clearTimetableGuideRouteState(
  lineMap: LineMapRuntimeState,
  timetableTrainIds: ReadonlySet<string>,
): LineMapRuntimeState {
  if (timetableTrainIds.size === 0) {
    return lineMap
  }

  let changed = false
  const routeSegments = { ...lineMap.routeSegments }

  Object.entries(routeSegments).forEach(([segmentId, state]) => {
    if (!timetableTrainIds.has(state.trainId) || !isTimetableIneligibleGuideRailId(segmentId)) {
      return
    }

    clearLineMapRouteSegmentState(routeSegments, segmentId)
    changed = true
  })

  return changed
    ? {
        ...lineMap,
        routeSegments,
      }
    : lineMap
}
