import assert from 'node:assert/strict'
import {
  PGC_TO_SKG_MAINLINE_ROUTE_STEPS,
  PGC_TO_RT2_DEPOT_TIMETABLE_ROUTE_STEPS,
  RT1_S655_TO_SKG_LAUNCH_ROUTE_STEPS,
  SKG_TO_PGC_MAINLINE_ROUTE_STEPS,
  TRAIN_MARKER_LOWER_ROUTE_Y,
  TRAIN_MARKER_UPPER_ROUTE_Y,
  TRAIN_ROUTE_RENDER_STEPS,
} from '../../src/screens/line-map/trainMovementRoutes'
import {
  createTrainMovementRouteSegmentStates,
  getTrainRouteStepFromRouteSegments,
} from '../../src/screens/line-map/scadaRouteState'
import { createLineMapRuntimeState } from '../../src/screens/line-map/lineMapRuntimeState'
import {
  getTrainRouteStepFromTrainOccupancyOrLineMap,
} from '../../src/screens/line-map/trainRoutePlaybackState'
import {
  resolveTrainMovementAuthority,
} from '../../src/screens/line-map/trainMovementAuthority'

function assertTimetableStepsExcludeGuideRails(routeName: string, segmentIds: readonly string[]) {
  assert.equal(
    // Only the PGC crossovers of R1104_704 (photo 20260226_102645).
    segmentIds.some((segmentId) => (segmentId.startsWith('rail-P') || segmentId === 'rail-1115') && !['rail-P1103', 'rail-1115', 'rail-P1100'].includes(segmentId)),
    false,
    `${routeName} must not include P-guide rails or rail-1115`,
  )
}

assertTimetableStepsExcludeGuideRails(
  'SKG to PGC timetable route',
  SKG_TO_PGC_MAINLINE_ROUTE_STEPS.map((step) => step.segmentId),
)
assertTimetableStepsExcludeGuideRails(
  'PGC to SKG timetable route',
  PGC_TO_SKG_MAINLINE_ROUTE_STEPS.map((step) => step.segmentId),
)
assertTimetableStepsExcludeGuideRails(
  'PGC/SKG to RT2 depot timetable route',
  PGC_TO_RT2_DEPOT_TIMETABLE_ROUTE_STEPS.map((step) => step.segmentId),
)

assert.equal(
  RT1_S655_TO_SKG_LAUNCH_ROUTE_STEPS.some((step) => step.segmentId === 'rail-P611'),
  true,
  'RT1 launch route should explicitly include rail-P611 before entering rail-613',
)

assert.equal(
  RT1_S655_TO_SKG_LAUNCH_ROUTE_STEPS.find((step) => step.segmentId === 'rail-P611')?.point.y,
  260,
  'rail-P611 marker point should sit below rail-611 instead of visually conflicting with it',
)

assert.equal(
  TRAIN_ROUTE_RENDER_STEPS.findIndex((step) => step.segmentId === 'rail-P611')
    < TRAIN_ROUTE_RENDER_STEPS.findIndex((step) => step.segmentId === 'rail-613'),
  true,
  'render lookup should prefer rail-P611 over the next mainline rail-613 during RT1 launch',
)

{
  const decision = resolveTrainMovementAuthority(
    {
      direction: 'right',
      id: '306',
      itamaStatus: 'GRANTED',
      lineMapVisible: true,
      occupancySegmentId: 'rail-653',
      readinessMode: 'MAINLINE_SERVICE',
      service: 'NB',
      status: 'WAIT',
      timetablePlayback: false,
      x: RT1_S655_TO_SKG_LAUNCH_ROUTE_STEPS[1].point.x,
      y: RT1_S655_TO_SKG_LAUNCH_ROUTE_STEPS[1].point.y,
    },
    {
      kind: 'arrival',
      peak: true,
      platformSiding: 'SKGN',
      regulationThreshold: 0,
      station: 'SKG',
      time: { hours: 0, minutes: 0, seconds: 0 },
    },
    {
      ...createLineMapRuntimeState(),
      routeSegments: {
        'route-r655-617-command': { segmentId: 'route-r655-617-command', status: 'SET', updatedAt: 1 },
      },
    },
  )

  assert.equal(decision.allowed, true)
  assert.equal(decision.allowed && decision.routeLabel, 'Manual RT1 launch to SKG northbound')
  assert.deepEqual(
    decision.allowed && decision.movementRouteSteps.map((step) => step.segmentId),
    ['rail-655', 'rail-653', 'rail-P609', 'rail-P611', 'rail-613', 'rail-615', 'rail-617'],
  )
}

{
  const p611StepIndex = RT1_S655_TO_SKG_LAUNCH_ROUTE_STEPS.findIndex((step) => step.segmentId === 'rail-P611')
  const routeSegments = createTrainMovementRouteSegmentStates(
    {},
    '306',
    RT1_S655_TO_SKG_LAUNCH_ROUTE_STEPS,
    p611StepIndex,
  )
  const renderStep = getTrainRouteStepFromRouteSegments(routeSegments, '306', TRAIN_ROUTE_RENDER_STEPS)

  assert.equal(renderStep?.segmentId, 'rail-P611')
}

{
  const p609StepIndex = RT1_S655_TO_SKG_LAUNCH_ROUTE_STEPS.findIndex((step) => step.segmentId === 'rail-P609')
  const lineMap = createLineMapRuntimeState()
  lineMap.routeSegments = createTrainMovementRouteSegmentStates(
    {},
    '306',
    RT1_S655_TO_SKG_LAUNCH_ROUTE_STEPS,
    p609StepIndex,
  )
  const renderStep = getTrainRouteStepFromTrainOccupancyOrLineMap(
    lineMap,
    { id: '306', occupancySegmentId: 'rail-P611' },
    TRAIN_ROUTE_RENDER_STEPS,
  )

  assert.equal(renderStep?.segmentId, 'rail-P611')
}

assert.equal(
  SKG_TO_PGC_MAINLINE_ROUTE_STEPS.every((step) => step.point.y === TRAIN_MARKER_UPPER_ROUTE_Y),
  true,
  'SKG to PGC timetable route should stay on the upper mainline marker lane',
)
assert.equal(
  PGC_TO_SKG_MAINLINE_ROUTE_STEPS.every((step) => step.point.y === TRAIN_MARKER_LOWER_ROUTE_Y),
  true,
  'PGC to SKG timetable route should stay on the lower mainline marker lane',
)

SKG_TO_PGC_MAINLINE_ROUTE_STEPS.slice(1).forEach((step, index) => {
  assert.equal(
    step.point.x > SKG_TO_PGC_MAINLINE_ROUTE_STEPS[index].point.x,
    true,
    'SKG to PGC timetable route should move right on each step',
  )
})

PGC_TO_SKG_MAINLINE_ROUTE_STEPS.slice(1).forEach((step, index) => {
  assert.equal(
    step.point.x < PGC_TO_SKG_MAINLINE_ROUTE_STEPS[index].point.x,
    true,
    'PGC to SKG timetable route should move left on each step',
  )
})
