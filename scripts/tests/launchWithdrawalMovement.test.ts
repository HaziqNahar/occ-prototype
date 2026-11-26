import assert from 'node:assert/strict'
import type { TrainTimeSelection } from '../../src/components/train-control/trainTimeOptions'
import {
  SCENARIO_SALOON_DOORS_CLOSE_DELAY_MS,
  TRAIN_RUNNING_SPEED_KPH,
  areScenarioTrainSaloonDoorsOpen,
  getTrainDisplaySpeedKph,
} from '../../src/components/train-control/scenarioTrainDisplay'
import { applySessionCommand } from '../../src/session-commands/applySessionCommand'
import type { SessionActor, SessionCommand } from '../../src/session-commands/types'
import { createLineMapRuntimeState } from '../../src/screens/line-map/lineMapRuntimeState'
import { getDefinedSignalRoutesByLabels } from '../../src/screens/line-map/routeDefinitions'
import { lowerSignals, upperSignals } from '../../src/screens/line-map/model'
import type { LineMapSignalData } from '../../src/screens/line-map/model'
import { getSignalRouteLampTone, getSignalRouteSetLabels } from '../../src/screens/line-map/signalRouteState'
import { createSignalRouteSetOverrideSegments } from '../../src/screens/line-map/signalRouteCommands'
import {
  PGC_TO_RT2_DEPOT_ROUTE_STEPS,
  RT1_S655_TO_SKG_LAUNCH_ROUTE_STEPS,
} from '../../src/screens/line-map/trainMovementRoutes'
import {
  applyManualTrainRouteStepState,
  clearManualTrainRouteSegmentOverrides,
  clearNormalisedManualTrainRouteStates,
  createManualTrainRoutePlan,
} from '../../src/screens/line-map/trainMovementState'
import { createInitialSession } from '../../src/sessionState'
import type { TrainingScenarioKind } from '../../src/training-scenarios/types'
import type { LineMapRuntimeState, OccSessionState, TrainState } from '../../src/types'

// Train movement and train state for Train Launch and Train Withdrawal, as in
// the client's procedure document (OCC Sims Scenario 1&2).

const trainer: SessionActor = { name: 'Trainer', role: 'trainer' }
const trainee: SessionActor = { id: 'alex.tan@trainee.local', name: 'Alex Tan', role: 'trainee' }
const manualRouteModes = { PGC: 'OCCM' as const, PGL: 'OCCM' as const, SKG: 'OCCM' as const }

function apply(session: OccSessionState, actor: SessionActor, command: SessionCommand) {
  const result = applySessionCommand(session, command, { actor })

  assert.equal(result.accepted, true, `${command.type}: ${result.reason}`)
  return result.session
}

function load(kind: TrainingScenarioKind, incident: string) {
  const session = createInitialSession()

  return apply(session, trainer, {
    duration: '06:00',
    incident,
    kind,
    timetableName: session.timetableName,
    trainingMode: 'PRACTICE',
    type: 'LOAD_SCENARIO',
  })
}

function train(id: string, overrides: Partial<TrainState> = {}): TrainState {
  return { direction: 'left', id, service: 'SB', status: 'WAIT', x: 0, y: 0, ...overrides }
}

function arrival(station: string, platformSiding: string): TrainTimeSelection {
  return { command: `${platformSiding} - 0:0:0 - 1 - 0`, kind: 'arrival', platformSiding, station }
}

// A line map with these signal routes set (Define Route → Set), owned by `owner`.
function routesSet(owner: string, ...routeLabels: string[]): LineMapRuntimeState {
  return {
    ...createLineMapRuntimeState(),
    routeSegments: Object.fromEntries(getDefinedSignalRoutesByLabels(routeLabels)
      .flatMap((route) => route.commandStateSegmentIds)
      .map((segmentId) => [segmentId, { segmentId, status: 'SET' as const, trainId: owner, updatedAt: 1 }])),
  }
}

const findTrain = (session: Pick<OccSessionState, 'trains'>, trainId: string) => session.trains.find((item) => item.id === trainId)!
const atPgcNb = PGC_TO_RT2_DEPOT_ROUTE_STEPS[0]

// 1. Withdrawal: one run from PGC NB to the depot (steps 7, 11, 13, 15).
{
  const withdrawalTrain = train('312', { readinessMode: 'MAINLINE_OFF_SERVICE', x: atPgcNb.point.x, y: atPgcNb.point.y })
  const plan = (lineMap: LineMapRuntimeState, trains = [withdrawalTrain]) => createManualTrainRoutePlan({
    arrivalDestinations: { '312': arrival('NED', 'RT2D') },
    lineMap,
    routeControlModes: manualRouteModes,
    trainId: '312',
    trains,
  })

  const noRoutes = plan(createLineMapRuntimeState())
  assert.equal(!noRoutes.allowed && noRoutes.reason, 'Train 312 departure rejected. Set the route from S1104 first.')

  // R1104_704 alone: the train may not run past S608 without R608_803.
  const noDepotRoute = plan(routesSet('312', 'Route R1104_704'))
  assert.equal(!noDepotRoute.allowed && noDepotRoute.reason, 'Train 312 departure rejected. Set the route from S608 first.')

  // R608_803 alone is not enough either.
  const noStartRoute = plan(routesSet('312', 'Route R608_803'))
  assert.equal(!noStartRoute.allowed && noStartRoute.reason, 'Train 312 departure rejected. Set the route from S1104 first.')

  // A train somewhere else is never moved onto the path.
  const elsewhere = plan(routesSet('312', 'Route R1104_704', 'Route R608_803'), [train('312', { x: 10, y: 10 })])
  assert.equal(!elsewhere.allowed && elsewhere.reason, 'Train 312 departure rejected. The train must be at PGC NB to move to NED / RT2D.')

  // R1104_704 and R608_803 set: R704_700 and R700_608 count as fleeted.
  const allowed = plan(routesSet('312', 'Route R1104_704', 'Route R608_803'))
  assert.equal(allowed.allowed, true)

  if (allowed.allowed) {
    assert.equal(allowed.authority.routeLabel, 'Manual PGC NB to RT2 depot')
    assert.equal(allowed.currentStepIndex, 0)
    assert.equal(allowed.lastStepIndex, PGC_TO_RT2_DEPOT_ROUTE_STEPS.length - 1)

    let state = {
      lineMap: routesSet('312', 'Route R1104_704', 'Route R608_803'),
      selectedTrainId: '',
      trains: [withdrawalTrain],
    }

    for (let stepIndex = 0; stepIndex <= allowed.lastStepIndex; stepIndex += 1) {
      state = applyManualTrainRouteStepState(state, '312', allowed.authority, stepIndex)
      assert.equal(findTrain(state, '312').isMoving, stepIndex < allowed.lastStepIndex)
    }

    const depot = findTrain(state, '312')
    assert.equal(depot.occupancySegmentId, 'rail-652', 'the train ends in the RT2 depot')
    assert.equal(depot.direction, 'left')
    assert.deepEqual(getSignalRouteSetLabels('S1104', state.lineMap), [], 'R1104_704 normalised')
    assert.deepEqual(getSignalRouteSetLabels('S608', state.lineMap), [], 'R608_803 normalised')
  }
}

// 2. Withdrawal start: the chosen train is at PGC NB with its doors open and
// its ends changed; Mainline Off Service closes the doors after a short delay.
{
  let session = load('TRAIN_WITHDRAWAL', 'Train withdrawal')

  session = apply(session, trainee, { patch: { trains: [{ id: '312', lineMapVisible: true, timetablePlayback: true }] }, type: 'SIM_UPDATE' })
  session = apply(session, trainee, { trainId: '312', type: 'SELECT_TRAIN', view: 'timetable' })

  const atPlatform = findTrain(session, '312')
  assert.equal(session.activeScenario.targetTrainId, '312')
  assert.equal(atPlatform.occupancySegmentId, 'rail-1109', 'step 1: at the PGC NB platform')
  assert.equal(atPlatform.x, atPgcNb.point.x)
  assert.equal(atPlatform.y, atPgcNb.point.y)
  assert.equal(atPlatform.isMoving, false)
  assert.equal(atPlatform.timetablePlayback, false)
  assert.equal(atPlatform.direction, 'left', 'auto change-of-end: the train faces south')
  assert.equal(atPlatform.service, 'SB')
  assert.equal(atPlatform.readinessMode, 'MAINLINE_SERVICE')
  assert.equal(areScenarioTrainSaloonDoorsOpen(atPlatform, Date.now()), true, 'step 1: doors NOT CLOSED/LOCKED')

  // Selecting it again keeps it where it is.
  session = apply(session, trainee, { page: 'information', trainId: '312', type: 'SELECT_TRAIN', view: 'inspector' })
  assert.equal(areScenarioTrainSaloonDoorsOpen(findTrain(session, '312'), Date.now()), true)

  const before = Date.now()
  session = apply(session, trainee, { command: 'MAINLINE OFF SERVICE', trainId: '312', type: 'TRAIN_READINESS' })
  const offService = findTrain(session, '312')
  const closeAt = offService.saloonDoorsCloseAt!

  assert.equal(offService.readinessMode, 'MAINLINE_OFF_SERVICE')
  assert.ok(closeAt >= before + SCENARIO_SALOON_DOORS_CLOSE_DELAY_MS && closeAt <= Date.now() + SCENARIO_SALOON_DOORS_CLOSE_DELAY_MS)
  assert.equal(areScenarioTrainSaloonDoorsOpen(offService, closeAt - 1), true, 'the doors take a moment to close')
  assert.equal(areScenarioTrainSaloonDoorsOpen(offService, closeAt), false, 'step 3: doors CLOSED/LOCKED')

  // Requesting it again does not restart the delay.
  const again = apply(session, trainee, { command: 'MAINLINE OFF SERVICE', trainId: '312', type: 'TRAIN_READINESS' })
  assert.equal(findTrain(again, '312').saloonDoorsCloseAt, closeAt)

  // Once the train leaves the platform its doors are closed.
  const departed = apply(session, trainee, {
    patch: { trains: [{ id: '312', isMoving: true, occupancySegmentId: 'rail-P1103' }] },
    type: 'SIM_UPDATE',
  })
  assert.equal(areScenarioTrainSaloonDoorsOpen(findTrain(departed, '312'), closeAt - 1), false)
}

// Other trains: Off Service never opens or closes doors, and no other train
// is placed at PGC NB.
{
  const session = load('TRAIN_WITHDRAWAL', 'Train withdrawal')
  const offService = apply(session, trainee, { command: 'MAINLINE OFF SERVICE', trainId: '317', type: 'TRAIN_READINESS' })

  assert.equal(findTrain(offService, '317').saloonDoorsOpenAt, undefined)
  assert.equal(findTrain(offService, '317').saloonDoorsCloseAt, undefined)
}

// 3. Launch end: stopped at SKG NB with doors open, R655_617 normalised.
{
  let session = load('TRAIN_LAUNCH', 'Train launch')

  session = apply(session, trainer, { trainId: '306', type: 'ASSIGN_LAUNCH_TRAIN' })
  assert.equal(areScenarioTrainSaloonDoorsOpen(findTrain(session, '306'), Date.now()), false, 'step 3: doors CLOSED/LOCKED at RT1')

  session = apply(session, trainee, { command: 'MAINLINE SERVICE', trainId: '306', type: 'TRAIN_READINESS' })
  session = apply(session, trainee, { routeLabel: 'Route R655_617', set: true, signalLabel: 'S655', type: 'SIGNAL_ROUTE' })
  assert.deepEqual(getSignalRouteSetLabels('S655', session.lineMap), ['Route R655_617'])
  session = apply(session, trainee, { direction: 'right', platformSiding: 'SKGN', station: 'SKG', trainId: '306', type: 'ARRIVAL_DESTINATION' })
  session = apply(session, trainee, { routeLabel: 'Manual RT1 launch to SKG northbound', trainId: '306', type: 'TRAIN_DEPARTURE' })

  const plan = createManualTrainRoutePlan({
    arrivalDestinations: { '306': arrival('SKG', 'SKGN') },
    lineMap: session.lineMap,
    routeControlModes: manualRouteModes,
    trainId: '306',
    trains: session.trains,
  })

  assert.equal(plan.allowed, true)

  if (plan.allowed) {
    for (let stepIndex = plan.currentStepIndex; stepIndex <= plan.lastStepIndex; stepIndex += 1) {
      session = applyManualTrainRouteStepState(session, '306', plan.authority, stepIndex)
    }
  }

  const skgNb = RT1_S655_TO_SKG_LAUNCH_ROUTE_STEPS.at(-1)!
  assert.equal(findTrain(session, '306').occupancySegmentId, skgNb.segmentId)
  assert.equal(findTrain(session, '306').isMoving, false)
  assert.deepEqual(getSignalRouteSetLabels('S655', session.lineMap), [], 'step 13: R655_617 normalised')

  session = apply(session, trainee, {
    depotLeg: false,
    launchHandoff: true,
    routeLabel: 'Manual RT1 launch to SKG northbound',
    trainId: '306',
    type: 'MANUAL_ROUTE_COMPLETED',
  })

  const stopped = findTrain(session, '306')
  assert.equal(stopped.saloonDoorsOpenAt, 'rail-617')
  assert.equal(areScenarioTrainSaloonDoorsOpen(stopped, Date.now()), true, 'step 13: doors NOT CLOSED/LOCKED at SKG NB')

  // When the timetable moves it on, the doors are closed again.
  const movedOn = apply(session, trainee, {
    patch: { trains: [{ id: '306', isMoving: true, occupancySegmentId: 'rail-619' }] },
    type: 'SIM_UPDATE',
  })
  assert.equal(areScenarioTrainSaloonDoorsOpen(findTrain(movedOn, '306'), Date.now()), false)
}

// A route the trainee left Fleet stays set when a train arrives.
{
  const atS655 = RT1_S655_TO_SKG_LAUNCH_ROUTE_STEPS[1]
  const lineMap = routesSet('', 'Route R655_617')
  const plan = createManualTrainRoutePlan({
    arrivalDestinations: { '301': arrival('SKG', 'SKGN') },
    lineMap,
    routeControlModes: manualRouteModes,
    trainId: '301',
    trains: [train('301', { direction: 'right', service: 'NB', x: atS655.point.x, y: atS655.point.y })],
  })

  assert.equal(plan.allowed, true)

  if (plan.allowed) {
    const base = { lineMap, selectedTrainId: '', trains: [train('301')] }
    const normalised = applyManualTrainRouteStepState(base, '301', plan.authority, plan.lastStepIndex)
    const fleeted = applyManualTrainRouteStepState(
      { ...base, routeFleetStatuses: { 'Route R655_617': 'Fleet' as const } },
      '301',
      plan.authority,
      plan.lastStepIndex,
    )

    assert.deepEqual(getSignalRouteSetLabels('S655', normalised.lineMap), [], 'a route set for no train is normalised too')
    assert.deepEqual(getSignalRouteSetLabels('S655', fleeted.lineMap), ['Route R655_617'])
  }
}

// Launch step 13 as the Line Map shows it: Define Route → Set also writes the
// map's own route overrides, under the session's state (App.tsx). Once the
// train stops at SKG NB both are normalised, so R655_617 reads Not Set and the
// S655 lamp is no longer WHITE. A fleeted route stays set.
{
  const s655 = [...upperSignals, ...lowerSignals].find((signal) => signal.label === 'S655') as LineMapSignalData
  const atS655 = RT1_S655_TO_SKG_LAUNCH_ROUTE_STEPS[1]
  const owner = { id: '306' }
  const setOverrides = createSignalRouteSetOverrideSegments({}, s655, 'Route R655_617', owner)
  const lineMap = routesSet('306', 'Route R655_617')
  const rendered = (overrides: LineMapRuntimeState['routeSegments'], session: LineMapRuntimeState): LineMapRuntimeState => ({
    ...session,
    routeSegments: { ...overrides, ...session.routeSegments },
  })
  const plan = createManualTrainRoutePlan({
    arrivalDestinations: { '306': arrival('SKG', 'SKGN') },
    lineMap: rendered(setOverrides, lineMap),
    routeControlModes: manualRouteModes,
    trainId: '306',
    trains: [train('306', { direction: 'right', service: 'NB', x: atS655.point.x, y: atS655.point.y })],
  })

  assert.equal(plan.allowed, true)
  assert.deepEqual(getSignalRouteSetLabels('S655', rendered(setOverrides, lineMap)), ['Route R655_617'])
  assert.equal(getSignalRouteLampTone(s655, rendered(setOverrides, lineMap)), 'white')

  if (plan.allowed) {
    const base = { lineMap, selectedTrainId: '', trains: [train('306')] }
    // As at departure (App.tsx): the overrides of the rails the train runs on are cleared.
    const departureOverrides = clearManualTrainRouteSegmentOverrides(setOverrides, plan.authority)
    const arrived = applyManualTrainRouteStepState(base, '306', plan.authority, plan.lastStepIndex)

    // The session alone is not enough: the map's override shows through.
    assert.deepEqual(getSignalRouteSetLabels('S655', rendered(departureOverrides, arrived.lineMap)), ['Route R655_617'], 'the leftover override')

    const arrivedOverrides = clearNormalisedManualTrainRouteStates(departureOverrides, plan.authority, undefined)
    const shown = rendered(arrivedOverrides, arrived.lineMap)

    assert.deepEqual(getSignalRouteSetLabels('S655', shown), [], 'step 13: R655_617 reads Not Set')
    assert.equal(getSignalRouteLampTone(s655, shown), 'red', 'step 13: the S655 lamp is no longer WHITE')

    const fleet = { 'Route R655_617': 'Fleet' as const }
    const fleeted = applyManualTrainRouteStepState({ ...base, routeFleetStatuses: fleet }, '306', plan.authority, plan.lastStepIndex)
    const fleetedShown = rendered(clearNormalisedManualTrainRouteStates(departureOverrides, plan.authority, fleet), fleeted.lineMap)

    assert.deepEqual(getSignalRouteSetLabels('S655', fleetedShown), ['Route R655_617'], 'a fleeted route stays set')
    assert.equal(getSignalRouteLampTone(s655, fleetedShown), 'white')
  }
}

// 4. Speed of the train (Kph): 0 when stopped, up to 65 when moving.
{
  assert.equal(getTrainDisplaySpeedKph(false, 0), 0)
  assert.equal(getTrainDisplaySpeedKph(undefined, 20_000), 0)
  assert.equal(getTrainDisplaySpeedKph(true, 0), 5, 'the train starts moving slowly')
  assert.equal(getTrainDisplaySpeedKph(true, 5_000), 35)
  assert.equal(getTrainDisplaySpeedKph(true, 10_000), TRAIN_RUNNING_SPEED_KPH)
  assert.equal(getTrainDisplaySpeedKph(true, 120_000), 65, 'running speed is 65 km/h')

  for (let movingForMs = 0; movingForMs <= 20_000; movingForMs += 250) {
    const speed = getTrainDisplaySpeedKph(true, movingForMs)

    assert.ok(speed > 0 && speed <= 65)
    assert.ok(speed >= getTrainDisplaySpeedKph(true, movingForMs - 250), 'the speed only builds up while moving')
  }
}
