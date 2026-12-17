import assert from 'node:assert/strict'
import {
  LINE_MAP_ROUTE_PATH_DEFINITIONS,
  MANUAL_LINE_MAP_ROUTE_PATH_DEFINITIONS,
  TIMETABLE_LINE_MAP_ROUTE_PATH_DEFINITIONS,
  getManualLineMapRoutePath,
  getManualLineMapRoutePathSegmentIds,
} from '../../src/screens/line-map/lineMapRoutePaths'
import { resolveTimetableRailPath } from '../../src/screens/line-map/timetablePathResolver'
import { isTimetableIneligibleGuideRailId } from '../../src/screens/line-map/timetableRouteStateCleanup'
import {
  PGC_TO_RT2_DEPOT_ROUTE_STEPS,
  RT1_S655_TO_SKG_LAUNCH_ROUTE_STEPS,
  SKG_TIMETABLE_LAUNCH_PLATFORM_STEP_INDEX,
} from '../../src/screens/line-map/trainMovementRoutes'
import {
  S655_R655_617_REAL_ROUTE_SEGMENT_IDS,
  getDefinedSignalRoutesByLabels,
} from '../../src/screens/line-map/routeDefinitions'

assert.equal(
  new Set(LINE_MAP_ROUTE_PATH_DEFINITIONS.map((routePath) => routePath.id)).size,
  LINE_MAP_ROUTE_PATH_DEFINITIONS.length,
)

// Train Withdrawal: one manual path from PGC NB to the RT2 depot. The trainee
// sets R1104_704 and R608_803; R704_700 and R700_608 count as fleeted.
{
  const path = getManualLineMapRoutePath('312', 'RT2_DEPOT')

  assert.equal(path?.id, 'manual-pgc-nb-to-rt2-depot')
  assert.strictEqual(path?.movementRouteSteps, PGC_TO_RT2_DEPOT_ROUTE_STEPS)
  assert.equal(path?.movementRouteSteps[0].segmentId, 'rail-1109', 'starts at the PGC NB platform')
  assert.equal(path?.movementRouteSteps.at(-1)?.segmentId, 'rail-652', 'ends in the RT2 depot')
  assert.deepEqual(path?.routeLabels, ['Route R1104_704', 'Route R704_700', 'Route R700_608', 'Route R608_803'])
  assert.deepEqual(path?.fleetedRouteLabels, ['Route R704_700', 'Route R700_608'])
  assert.equal(path?.requiresTrainOnPath, true)
  assert.deepEqual(
    path?.stateRouteSteps.map((step) => step.segmentId),
    PGC_TO_RT2_DEPOT_ROUTE_STEPS.map((step) => step.segmentId),
  )
}

// The old SKG / SKGS hold paths are gone: no scenario uses them.
assert.equal(getManualLineMapRoutePath('347', 'SKG'), undefined)
assert.deepEqual(MANUAL_LINE_MAP_ROUTE_PATH_DEFINITIONS.map((path) => path.id), [
  'manual-pgc-nb-to-rt2-depot',
  'manual-rt1-launch-to-skg-northbound',
])

assert.equal(getManualLineMapRoutePath('999', 'ANY'), undefined)
assert.equal(getManualLineMapRoutePath('314', 'ANY'), undefined)

MANUAL_LINE_MAP_ROUTE_PATH_DEFINITIONS.forEach((path) => {
  const stateSegmentIds = path.stateRouteSteps.map((step) => step.segmentId)
  const routeDefinitionSegmentIds = [...getManualLineMapRoutePathSegmentIds(path)]

  assert.ok(
    stateSegmentIds.every((segmentId) => routeDefinitionSegmentIds.includes(segmentId)),
    `${path.id} state rails must come from its backing signal route definitions`,
  )
})

{
  const path = resolveTimetableRailPath({
    destinationPoint: 'RT2D',
    originPoint: 'PGC',
    run: 'SB',
    stationPoint: 'SKGS',
  })

  assert.equal(path?.routeLabel, 'Timetable path PGC/SKG to RT2 depot')
  assert.equal(path?.panelCode, 'SKG')
  assert.equal(path?.from, 'PGC')
  assert.deepEqual(path?.via, ['SKG'])
  assert.equal(path?.to, 'RT2_DEPOT')
}

{
  const path = resolveTimetableRailPath({
    destinationPoint: 'PGL',
    originPoint: 'SKG',
    run: 'NB',
    stationPoint: 'SKGS',
  })

  assert.equal(path?.routeLabel, 'Timetable path RT1 launch to SKG/PGL upper mainline')
  assert.equal(path?.from, 'SKG')
  assert.equal(path?.to, 'PGL')
  assert.deepEqual(path?.platformStops.map((stop) => `${stop.platformCode}:${stop.stepIndex}:${stop.track}`), [
    `SKG:${SKG_TIMETABLE_LAUNCH_PLATFORM_STEP_INDEX}:NB`,
    `PGL:${SKG_TIMETABLE_LAUNCH_PLATFORM_STEP_INDEX + 7}:NB`,
  ])
  assert.deepEqual(
    path?.steps.slice(0, RT1_S655_TO_SKG_LAUNCH_ROUTE_STEPS.length).map((step) => step.segmentId),
    RT1_S655_TO_SKG_LAUNCH_ROUTE_STEPS.map((step) => step.segmentId),
  )
  assert.deepEqual(
    path?.steps.slice(0, S655_R655_617_REAL_ROUTE_SEGMENT_IDS.length).map((step) => step.segmentId),
    [...S655_R655_617_REAL_ROUTE_SEGMENT_IDS],
  )
  assert.deepEqual(
    path?.steps.slice(S655_R655_617_REAL_ROUTE_SEGMENT_IDS.length, S655_R655_617_REAL_ROUTE_SEGMENT_IDS.length + 2).map((step) => step.segmentId),
    ['rail-619', 'rail-621'],
  )
  assert.equal(path?.steps.at(-1)?.segmentId, 'rail-709')
}

{
  const path = resolveTimetableRailPath({
    destinationPoint: 'PGC',
    originPoint: 'SKG',
    run: 'NB',
    stationPoint: 'SKGS',
  })

  assert.equal(path?.routeLabel, 'Timetable path RT1 launch to SKG/PGL/PGC upper mainline')
  assert.equal(path?.from, 'SKG')
  assert.equal(path?.to, 'PGC')
  assert.deepEqual(path?.platformStops.map((stop) => `${stop.platformCode}:${stop.stepIndex}:${stop.track}`), [
    `SKG:${SKG_TIMETABLE_LAUNCH_PLATFORM_STEP_INDEX}:NB`,
    `PGL:${SKG_TIMETABLE_LAUNCH_PLATFORM_STEP_INDEX + 7}:NB`,
    `PGC:${SKG_TIMETABLE_LAUNCH_PLATFORM_STEP_INDEX + 14}:NB`,
  ])
}

{
  const path = resolveTimetableRailPath({
    destinationPoint: 'HBF',
    originPoint: 'PGC',
    run: 'SB',
    stationPoint: 'PGLS',
  })

  assert.equal(path?.routeLabel, 'Timetable path PGC to HGN lower mainline')
  assert.equal(path?.from, 'PGC')
  assert.equal(path?.to, 'HGN')
  assert.deepEqual(path?.platformStops.map((stop) => `${stop.platformCode}:${stop.stepIndex}:${stop.track}`), [
    'PGC:0:SB',
    'PGL:7:SB',
    'SKG:15:SB',
    'BGK:20:SB',
  ])
  assert.equal(path?.steps.at(-1)?.segmentId, 'rail-518', 'a southbound train runs on to the HGN platform and leaves the map there')
}

{
  const path = resolveTimetableRailPath({
    destinationPoint: 'HBF',
    originPoint: 'PGL',
    run: 'SB',
    stationPoint: 'SKGS',
  })

  assert.equal(path?.routeLabel, 'Timetable path PGL to HGN lower mainline')
  assert.equal(path?.from, 'PGL')
  assert.equal(path?.to, 'HGN')
  assert.deepEqual(path?.platformStops.map((stop) => `${stop.platformCode}:${stop.stepIndex}:${stop.track}`), [
    'PGL:0:SB',
    'SKG:8:SB',
    'BGK:13:SB',
  ])
  assert.equal(path?.steps[0]?.segmentId, 'rail-710')
  assert.equal(path?.steps.at(-1)?.segmentId, 'rail-518')
}

TIMETABLE_LINE_MAP_ROUTE_PATH_DEFINITIONS.forEach((routePath) => {
  assert.equal(routePath.steps.length > 0, true, `${routePath.id} should have station route rails`)

  const signalRouteRefs = routePath.signalRouteRefs ?? []

  assert.equal(signalRouteRefs.length > 0, true, `${routePath.id} should be backed by signal route refs`)
  assert.equal(
    new Set(signalRouteRefs).size,
    signalRouteRefs.length,
    `${routePath.id} should not duplicate signal route refs`,
  )
  assert.equal(
    getDefinedSignalRoutesByLabels(signalRouteRefs).length,
    signalRouteRefs.length,
    `${routePath.id} signal route refs should all exist`,
  )

  // Confirmed crossovers only: the RT1 launch (P609, P611), and at PGC the
  // platform the timetable names. Photo 20260226_102645 (Line 04, 10:26:43):
  // 342 at PGCN leaves over P1103, 1115, P1100 (R1104_704); 343 came into
  // PGCS over P1101, 1115, P1102 (R1101_1109).
  const allowedPRails = new Set([
    ...(routePath.signalRouteRefs?.includes('Route R655_617') ? ['rail-P609', 'rail-P611'] : []),
    ...(routePath.signalRouteRefs?.includes('Route R1101_1109') ? ['rail-P1101', 'rail-1115', 'rail-P1102'] : []),
    ...(routePath.signalRouteRefs?.includes('Route R1104_704') ? ['rail-P1103', 'rail-1115', 'rail-P1100'] : []),
  ])

  routePath.steps.forEach((step) => {
    assert.equal(
      (step.segmentId.startsWith('rail-P') || step.segmentId === 'rail-1115') && !allowedPRails.has(step.segmentId),
      false,
      `${routePath.id} should not timetable-drive ${step.segmentId}: not a confirmed crossover for this path`,
    )
  })

  routePath.platformStops?.forEach((platformStop) => {
    assert.ok(
      routePath.steps[platformStop.stepIndex],
      `${routePath.id} platform stop ${platformStop.platformCode} should point to an existing route step`,
    )
  })

  assert.equal(
    routePath.steps.some((step) => (
      isTimetableIneligibleGuideRailId(step.segmentId)
      && !allowedPRails.has(step.segmentId)
    )),
    false,
    `${routePath.id} should not include guide rails outside the confirmed crossovers`,
  )
})
