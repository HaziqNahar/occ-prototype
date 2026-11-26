import assert from 'node:assert/strict'
import type { TrainTimeSelection } from '../../src/components/train-control/trainTimeOptions'
import { createLineMapRuntimeState } from '../../src/screens/line-map/lineMapRuntimeState'
import {
  PGC_TO_RT2_DEPOT_ROUTE_STEPS,
  PGC_TO_SKG_UPPER_MAINLINE_ROUTE_STEPS,
  RT1_S655_TO_SKG_LAUNCH_ROUTE_STEPS,
  TRAIN_S608_TO_RT2_DEPOT_ROUTE_STEPS,
} from '../../src/screens/line-map/trainMovementRoutes'
import { getDefinedSignalRoutesByLabels } from '../../src/screens/line-map/routeDefinitions'
import type { TimetablePlaybackPlan } from '../../src/screens/line-map/timetablePlayback'
import {
  applyManualTrainRouteStepState,
  applyTimetablePlaybackStepState,
  clearManualTrainRouteSegmentOverrides,
  completeTimetablePlaybackStepState,
  createManualTrainRoutePlan,
} from '../../src/screens/line-map/trainMovementState'
import type { LineMapRuntimeState, TrainState } from '../../src/types'

function train(id: string, overrides: Partial<TrainState> = {}): TrainState {
  return {
    direction: 'left',
    id,
    service: 'SB',
    status: 'WAIT',
    x: 0,
    y: 0,
    ...overrides,
  }
}

function arrivalSelection(station = 'SKG', platformSiding = 'SKGS'): TrainTimeSelection {
  return {
    command: `${platformSiding} - 0:0:0 - 1 - 0`,
    kind: 'arrival',
    platformSiding,
    station,
  }
}

function routeState(segmentId: string, updatedAt = 1) {
  return {
    segmentId,
    status: 'SET' as const,
    trainId: '312',
    updatedAt,
  }
}

const manualRouteModes = { SKG: 'OCCM' as const, PGL: 'OCCM' as const, PGC: 'OCCM' as const }

// A line map with these signal routes set (Define Route → Set).
function routesSet(...routeLabels: string[]): LineMapRuntimeState {
  return {
    ...createLineMapRuntimeState(),
    routeSegments: Object.fromEntries(getDefinedSignalRoutesByLabels(routeLabels)
      .flatMap((route) => route.commandStateSegmentIds)
      .map((segmentId) => [segmentId, routeState(segmentId)])),
  }
}

// A manual movement needs the route from the signal ahead of the train set:
// no closest-path fallback moves a train on a route nobody set.
{
  const atS655 = RT1_S655_TO_SKG_LAUNCH_ROUTE_STEPS[1]
  const launchTrain = train('301', { direction: 'right', service: 'NB', x: atS655.point.x, y: atS655.point.y })
  const launchPlan = (lineMap: LineMapRuntimeState) => createManualTrainRoutePlan({
    arrivalDestinations: { '301': arrivalSelection('SKG', 'SKGN') },
    lineMap,
    routeControlModes: manualRouteModes,
    trainId: '301',
    trains: [launchTrain],
  })
  const refused = launchPlan(createLineMapRuntimeState())
  const otherRouteOnly = launchPlan(routesSet('Route R613_617'))
  const allowed = launchPlan(routesSet('Route R655_617'))

  assert.equal(refused.allowed, false)
  assert.equal(!refused.allowed && refused.reason, 'Train 301 departure rejected. Set the route from S655 first.')
  assert.equal(otherRouteOnly.allowed, false)
  assert.equal(allowed.allowed, true)
  assert.equal(allowed.allowed && allowed.authority.routeLabel, 'Manual RT1 launch to SKG northbound')
}

{
  const atS608 = TRAIN_S608_TO_RT2_DEPOT_ROUTE_STEPS[0]
  const depotPlan = (lineMap: LineMapRuntimeState) => createManualTrainRoutePlan({
    arrivalDestinations: { '314': arrivalSelection('NED', 'RT2D') },
    lineMap,
    routeControlModes: manualRouteModes,
    trainId: '314',
    trains: [train('314', { x: atS608.point.x, y: atS608.point.y })],
  })
  const refused = depotPlan(createLineMapRuntimeState())

  assert.equal(!refused.allowed && refused.reason, 'Train 314 departure rejected. Set the route from S608 first.')
  assert.equal(depotPlan(routesSet('Route R608_803')).allowed, true)
}

{
  const plan = createManualTrainRoutePlan({
    arrivalDestinations: {},
    lineMap: createLineMapRuntimeState(),
    routeControlModes: {},
    trainId: '314',
    trains: [train('314')],
  })

  assert.equal(plan.allowed, false)
  assert.equal(plan.reason.includes('Set Arrival Time Station and Platform / Siding first'), true)
}

{
  const routeStepAtS655 = RT1_S655_TO_SKG_LAUNCH_ROUTE_STEPS[1]
  const plan = createManualTrainRoutePlan({
    arrivalDestinations: { '359': arrivalSelection('SKG', 'SKGN') },
    lineMap: {
      ...createLineMapRuntimeState(),
      routeSegments: {
        'route-r655-617-command': routeState('route-r655-617-command'),
      },
    },
    routeControlModes: manualRouteModes,
    trainId: '359',
    trains: [train('359', {
      direction: 'right',
      service: 'NB',
      x: routeStepAtS655.point.x,
      y: routeStepAtS655.point.y,
    })],
  })

  assert.equal(plan.allowed, true)

  if (plan.allowed) {
    assert.equal(plan.authority.routeLabel, 'Manual RT1 launch to SKG northbound')
    assert.deepEqual(
      plan.authority.movementRouteSteps.map((step) => step.segmentId),
      ['rail-655', 'rail-653', 'rail-P609', 'rail-P611', 'rail-613', 'rail-615', 'rail-617'],
    )
    assert.equal(plan.currentStepIndex, 1)

    const p609StepIndex = plan.authority.movementRouteSteps.findIndex((step) => step.segmentId === 'rail-P609')
    const p609 = applyManualTrainRouteStepState({
      lineMap: createLineMapRuntimeState(),
      selectedTrainId: '',
      trains: [train('359')],
    }, '359', plan.authority, p609StepIndex)

    assert.equal(p609.trains[0].direction, 'right')
    assert.equal(p609.trains[0].occupancySegmentId, 'rail-P609')
    assert.equal(p609.trains[0].service, 'NB')
    assert.equal(p609.trains[0].timetablePlayback, false)

    const final = applyManualTrainRouteStepState(p609, '359', plan.authority, plan.lastStepIndex)

    assert.equal(final.trains[0].direction, 'right')
    assert.equal(final.trains[0].occupancySegmentId, 'rail-617')
    assert.equal(final.trains[0].service, 'NB')
    assert.equal(final.trains[0].isMoving, false)
    assert.equal(final.lineMap.routeSegments['rail-617'].status, 'DISPATCHED')

    const appended = applyManualTrainRouteStepState({
      lineMap: createLineMapRuntimeState(),
      selectedTrainId: '',
      trains: [],
    }, '359', plan.authority, 1)

    assert.equal(appended.trains.length, 1)
    assert.equal(appended.trains[0].id, '359')
    assert.equal(appended.trains[0].direction, 'right')
    assert.equal(appended.trains[0].occupancySegmentId, 'rail-653')
    assert.equal(appended.trains[0].service, 'NB')
  }
}

{
  const firstStep = TRAIN_S608_TO_RT2_DEPOT_ROUTE_STEPS[0]
  const plan = createManualTrainRoutePlan({
    arrivalDestinations: { '314': arrivalSelection('NED', 'RT2D') },
    lineMap: routesSet('Route R608_803'),
    routeControlModes: {},
    trainId: '314',
    trains: [train('314', { x: firstStep.point.x, y: firstStep.point.y })],
  })

  assert.equal(plan.allowed, true)
}

{
  const firstStep = PGC_TO_SKG_UPPER_MAINLINE_ROUTE_STEPS[0]
  const plan = createManualTrainRoutePlan({
    arrivalDestinations: { '335': arrivalSelection('NED', 'RT2D') },
    lineMap: createLineMapRuntimeState(),
    routeControlModes: manualRouteModes,
    trainId: '335',
    trains: [train('335', {
      readinessMode: 'MAINLINE_OFF_SERVICE',
      x: firstStep.point.x,
      y: firstStep.point.y,
    })],
  })

  // At PGC NB the departure needs R1104_704 (and R608_803) set first.
  assert.equal(plan.allowed, false)
  assert.equal(plan.reason, 'Train 335 departure rejected. Set the route from S1104 first.')
}

{
  const firstStep = TRAIN_S608_TO_RT2_DEPOT_ROUTE_STEPS[0]
  const plan = createManualTrainRoutePlan({
    arrivalDestinations: { '314': arrivalSelection('NED', 'RT2D') },
    lineMap: createLineMapRuntimeState(),
    routeControlModes: manualRouteModes,
    trainId: '314',
    trains: [train('314', {
      readinessMode: 'ASLEEP',
      x: firstStep.point.x,
      y: firstStep.point.y,
    })],
  })

  assert.equal(plan.allowed, false)
  assert.equal(plan.reason.includes('Mainline Service or Mainline Off Service'), true)
}

{
  const firstStep = TRAIN_S608_TO_RT2_DEPOT_ROUTE_STEPS[0]
  const plan = createManualTrainRoutePlan({
    arrivalDestinations: { '314': arrivalSelection('NED', 'RT2D') },
    lineMap: routesSet('Route R608_803'),
    routeControlModes: manualRouteModes,
    trainId: '314',
    trains: [train('314', {
      readinessMode: 'MAINLINE_OFF_SERVICE',
      x: firstStep.point.x,
      y: firstStep.point.y,
    })],
  })

  assert.equal(plan.allowed, true)
}

{
  const firstStep = TRAIN_S608_TO_RT2_DEPOT_ROUTE_STEPS[0]
  const plan = createManualTrainRoutePlan({
    arrivalDestinations: { '314': arrivalSelection('NED', 'RT2D') },
    lineMap: createLineMapRuntimeState(),
    routeControlModes: manualRouteModes,
    trainId: '314',
    trains: [train('314', {
      itamaStatus: 'NOT_GRANTED',
      x: firstStep.point.x,
      y: firstStep.point.y,
    })],
  })

  assert.equal(plan.allowed, false)
  assert.equal(plan.reason.includes('ITAMA status must be Granted'), true)
}

{
  const firstStep = TRAIN_S608_TO_RT2_DEPOT_ROUTE_STEPS[0]
  const plan = createManualTrainRoutePlan({
    arrivalDestinations: { '314': arrivalSelection('NED', 'RT2D') },
    lineMap: routesSet('Route R608_803'),
    routeControlModes: manualRouteModes,
    trainId: '314',
    trains: [train('314', { x: firstStep.point.x, y: firstStep.point.y })],
  })

  assert.equal(plan.allowed, true)

  // A train held at S608 continues on the same one-run path.
  if (plan.allowed) {
    assert.equal(plan.authority.movementRouteSteps[plan.currentStepIndex].segmentId, 'rail-618')
    assert.equal(plan.lastStepIndex, PGC_TO_RT2_DEPOT_ROUTE_STEPS.length - 1)
  }
}

{
  const firstStep = TRAIN_S608_TO_RT2_DEPOT_ROUTE_STEPS[0]
  const plan = createManualTrainRoutePlan({
    arrivalDestinations: { '314': arrivalSelection('NED', 'RT2D') },
    lineMap: routesSet('Route R608_803'),
    routeControlModes: manualRouteModes,
    trainId: '314',
    trains: [train('314', { x: firstStep.point.x, y: firstStep.point.y })],
  })

  assert.equal(plan.allowed, true)

  if (plan.allowed) {
    const firstDepotLegStepIndex = plan.currentStepIndex
    const middleDepotLegStepIndex = plan.currentStepIndex + 2
    const first = applyManualTrainRouteStepState({
      lineMap: createLineMapRuntimeState(),
      selectedTrainId: '',
      trains: [train('314')],
    }, '314', plan.authority, firstDepotLegStepIndex)

    assert.equal(first.lineMap.routeSegments['rail-618'].status, 'DISPATCHED')
    assert.equal(first.lineMap.routeSegments['rail-616'].status, 'DISPATCHED')
    assert.equal(first.lineMap.routeSegments['rail-614'].status, 'SET')
    assert.equal(first.trains[0].occupancySegmentId, 'rail-618')
    assert.equal(first.trains[0].isMoving, true)

    const middle = applyManualTrainRouteStepState(first, '314', plan.authority, middleDepotLegStepIndex)

    assert.equal(middle.lineMap.routeSegments['rail-618'].status, 'UNSET')
    assert.equal(middle.lineMap.routeSegments['rail-616'].status, 'UNSET')
    assert.equal(middle.lineMap.routeSegments['rail-614'].status, 'DISPATCHED')
    assert.equal(middle.lineMap.routeSegments['rail-P606'].status, 'DISPATCHED')

    const finalStepIndex = plan.lastStepIndex
    const final = applyManualTrainRouteStepState(middle, '314', plan.authority, finalStepIndex)
    const finalStep = PGC_TO_RT2_DEPOT_ROUTE_STEPS[finalStepIndex]

    assert.equal(final.lineMap.routeSegments['rail-616'].status, 'UNSET')
    assert.equal(final.lineMap.routeSegments[finalStep.segmentId].status, 'DISPATCHED')
    assert.equal(final.trains[0].occupancySegmentId, finalStep.segmentId)
    assert.equal(final.trains[0].x, finalStep.point.x)
    assert.equal(final.trains[0].y, finalStep.point.y)
    assert.equal(final.trains[0].isMoving, false)
  }
}

{
  const firstStep = TRAIN_S608_TO_RT2_DEPOT_ROUTE_STEPS[0]
  const plan = createManualTrainRoutePlan({
    arrivalDestinations: { '314': arrivalSelection('NED', 'RT2D') },
    lineMap: routesSet('Route R608_803'),
    routeControlModes: manualRouteModes,
    trainId: '314',
    trains: [train('314', { x: firstStep.point.x, y: firstStep.point.y })],
  })

  assert.equal(plan.allowed, true)

  if (plan.allowed) {
    const current: LineMapRuntimeState['routeSegments'] = {
      'rail-618': routeState('rail-618'),
      'rail-616': routeState('rail-616'),
      unrelated: routeState('unrelated'),
    }
    const cleared = clearManualTrainRouteSegmentOverrides(current, plan.authority)

    assert.equal(cleared['rail-618'], undefined)
    assert.equal(cleared['rail-616'], undefined)
    assert.equal(cleared.unrelated.status, 'SET')
  }
}

{
  const plan: TimetablePlaybackPlan = {
    endSeconds: 1200,
    firstStepIndex: 0,
    from: 'PGC',
    panelCode: 'SKG',
    routeLabel: 'Route R608_803',
    routeSteps: TRAIN_S608_TO_RT2_DEPOT_ROUTE_STEPS,
    platformStops: [],
    scheduleNumber: '001',
    service: 'SB',
    signalRouteRefs: ['Route R608_803'],
    startSeconds: 0,
    stationRouteId: 'timetable-pgc-skg-to-rt2-depot',
    stepOffsetsMs: TRAIN_S608_TO_RT2_DEPOT_ROUTE_STEPS.map(() => 0),
    stepSignedOffsetsMs: TRAIN_S608_TO_RT2_DEPOT_ROUTE_STEPS.map(() => 0),
    steps: TRAIN_S608_TO_RT2_DEPOT_ROUTE_STEPS,
    to: 'RT2_DEPOT',
    trainId: '312',
    via: ['SKG'],
  }
  const first = applyTimetablePlaybackStepState({
    lineMap: {
      ...createLineMapRuntimeState(),
      routeSegments: {
        'rail-stale': routeState('rail-stale'),
      },
    },
    selectedTrainId: '',
    trains: [],
  }, plan, plan.steps[0], 0, plan.steps.length - 1)

  assert.equal(first.lineMap.routeSegments['rail-stale'], undefined)
  assert.equal(first.lineMap.routeSegments['rail-618'].status, 'DISPATCHED')
  assert.equal(first.lineMap.routeSegments['rail-616'].status, 'DISPATCHED')
  // Background timetable playback leaves the trainee's selection alone.
  assert.equal(first.selectedTrainId, '')
  assert.equal(first.trains[0].lineMapVisible, true)

  const finalStepIndex = plan.steps.length - 1
  const final = applyTimetablePlaybackStepState(first, plan, plan.steps[finalStepIndex], finalStepIndex, finalStepIndex)

  assert.equal(final.lineMap.routeSegments['rail-618'].status, 'UNSET')
  assert.equal(final.lineMap.routeSegments['rail-652'].status, 'UNSET')
  assert.equal(final.trains[0].lineMapVisible, false)
  assert.equal(final.trains[0].status, 'WAIT')
}

{
  const plan: TimetablePlaybackPlan = {
    endSeconds: 1200,
    firstStepIndex: 0,
    from: 'PGC',
    panelCode: 'SKG',
    routeLabel: 'Route R608_803',
    routeSteps: TRAIN_S608_TO_RT2_DEPOT_ROUTE_STEPS,
    platformStops: [{ platformCode: 'SKG', stepIndex: TRAIN_S608_TO_RT2_DEPOT_ROUTE_STEPS.length - 1, track: 'SB' }],
    scheduleNumber: '001',
    service: 'SB',
    signalRouteRefs: ['Route R608_803'],
    startSeconds: 0,
    stationRouteId: 'timetable-pgc-skg-to-rt2-depot',
    stepOffsetsMs: TRAIN_S608_TO_RT2_DEPOT_ROUTE_STEPS.map(() => 0),
    stepSignedOffsetsMs: TRAIN_S608_TO_RT2_DEPOT_ROUTE_STEPS.map(() => 0),
    steps: TRAIN_S608_TO_RT2_DEPOT_ROUTE_STEPS,
    to: 'RT2_DEPOT',
    trainId: '312',
    via: ['SKG'],
  }
  const first = applyTimetablePlaybackStepState({
    lineMap: createLineMapRuntimeState(),
    selectedTrainId: '',
    trains: [],
  }, plan, plan.steps[0], 0, plan.steps.length - 1)
  const finalStepIndex = plan.steps.length - 1
  const finalStep = plan.steps[finalStepIndex]
  const finalStop = applyTimetablePlaybackStepState(first, plan, finalStep, finalStepIndex, finalStepIndex, true)
  const finalStopWithDoorState = {
    ...finalStop,
    lineMap: {
      ...finalStop.lineMap,
      platformDoorStates: {
        'SKG-SB': {
          platformCode: 'SKG',
          status: 'CYCLING',
          track: 'SB',
          trainId: '312',
          updatedAt: 1,
        },
      },
    },
  }

  assert.equal(finalStop.lineMap.routeSegments[finalStep.segmentId].status, 'DISPATCHED')
  assert.equal(finalStop.trains[0].lineMapVisible, true)
  assert.equal(finalStop.trains[0].occupancySegmentId, finalStep.segmentId)
  assert.equal(finalStop.trains[0].isMoving, false)

  const cleaned = completeTimetablePlaybackStepState(finalStopWithDoorState, plan)

  assert.equal(cleaned.lineMap.routeSegments[finalStep.segmentId].status, 'UNSET')
  assert.deepEqual(cleaned.lineMap.platformDoorStates, {})
  assert.equal(cleaned.trains[0].lineMapVisible, false)
  assert.equal(cleaned.trains[0].occupancySegmentId, undefined)
  assert.equal(cleaned.trains[0].timetablePlayback, false)
}
