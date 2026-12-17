import assert from 'node:assert/strict'
import { setLessonStartTrafficForTests } from '../../src/session-commands/trainerCommands'

// Server-only lesson runs: no Line Map moves timetable traffic, so lessons load onto an empty line.
setLessonStartTrafficForTests(false)
import type { TrainTimeSelection } from '../../src/components/train-control/trainTimeOptions'
import {
  SCENARIO_SALOON_DOORS_CLOSE_DELAY_SECONDS,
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
import {
  PGC_TO_RT2_DEPOT_ROUTE_STEPS,
  RT1_S655_TO_SKG_LAUNCH_ROUTE_STEPS,
} from '../../src/screens/line-map/trainMovementRoutes'
import {
  applyManualTrainRouteStepState,
  createManualTrainRoutePlan,
} from '../../src/screens/line-map/trainMovementState'
import { createInitialSession } from '../../src/sessionState'
import type { TrainingScenarioKind } from '../../src/training-scenarios/types'
import type { LineMapRuntimeState, OccSessionState, TrainState } from '../../src/types'
import { serverNowMs } from '../../src/serverTime'
import { getTimetableClockSeconds } from '../../src/timetableClockState'
import { MOVE_STEP_SECONDS } from '../../src/training-scenarios/trainMovement'
import { atLessonTime, hms, startRun, tickTo } from './support/lesson'
import { setWrongCommandChecksForTests } from '../../src/training-scenarios/wrongCommand'

// This test runs a lesson's commands in any order: the wrong-command rule is off.
setWrongCommandChecksForTests(false)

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

// Load, then the trainer's Start.
function load(kind: TrainingScenarioKind, incident: string) {
  const session = createInitialSession()

  return startRun(apply(session, trainer, {
    duration: '06:00',
    incident,
    kind,
    timetableName: session.timetableName,
    trainingMode: 'PRACTICE',
    type: 'LOAD_SCENARIO',
  }))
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
// Lesson time now (the doors close on lesson time).
const lessonNow = (session: OccSessionState) => getTimetableClockSeconds(session.timetableClock, serverNowMs())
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

// 2. Withdrawal start: the lesson's train arrives at PGC NB at its timetable
// arrival (336 at 09:00:01) with its doors open and its ends changed;
// Mainline Off Service closes the doors after a short delay.
{
  let session = tickTo(load('TRAIN_WITHDRAWAL', 'AM peak'), hms(9, 0, 1))

  const atPlatform = findTrain(session, '336')
  assert.equal(session.activeScenario.targetTrainId, '336')
  assert.equal(atPlatform.occupancySegmentId, 'rail-1109', 'step 1: at the PGC NB platform')
  assert.equal(atPlatform.x, atPgcNb.point.x)
  assert.equal(atPlatform.y, atPgcNb.point.y)
  assert.equal(atPlatform.isMoving, false)
  assert.equal(atPlatform.timetablePlayback, false)
  assert.equal(atPlatform.direction, 'left', 'auto change-of-end: the train faces south')
  assert.equal(atPlatform.service, 'SB')
  assert.equal(atPlatform.readinessMode, 'MAINLINE_SERVICE')
  assert.equal(areScenarioTrainSaloonDoorsOpen(atPlatform, lessonNow(session)), true, 'step 1: doors NOT CLOSED/LOCKED')

  // Selecting it again keeps it where it is.
  session = apply(session, trainee, { page: 'information', trainId: '336', type: 'SELECT_TRAIN', view: 'inspector' })
  assert.equal(areScenarioTrainSaloonDoorsOpen(findTrain(session, '336'), lessonNow(session)), true)

  const before = lessonNow(session)
  session = apply(session, trainee, { command: 'MAINLINE OFF SERVICE', trainId: '336', type: 'TRAIN_READINESS' })
  const offService = findTrain(session, '336')
  const closeAt = offService.saloonDoorsCloseAt!

  assert.equal(offService.readinessMode, 'MAINLINE_OFF_SERVICE')
  assert.ok(
    closeAt >= before + SCENARIO_SALOON_DOORS_CLOSE_DELAY_SECONDS && closeAt <= lessonNow(session) + SCENARIO_SALOON_DOORS_CLOSE_DELAY_SECONDS,
    'the doors close a few lesson seconds later',
  )
  assert.equal(areScenarioTrainSaloonDoorsOpen(offService, closeAt - 1), true, 'the doors take a moment to close')
  assert.equal(areScenarioTrainSaloonDoorsOpen(offService, closeAt), false, 'step 3: doors CLOSED/LOCKED')

  // Requesting it again does not restart the delay.
  const again = apply(session, trainee, { command: 'MAINLINE OFF SERVICE', trainId: '336', type: 'TRAIN_READINESS' })
  assert.equal(findTrain(again, '336').saloonDoorsCloseAt, closeAt)

  // Once the train leaves the platform its doors are closed.
  assert.equal(areScenarioTrainSaloonDoorsOpen({ ...offService, isMoving: true, occupancySegmentId: 'rail-P1103' }, closeAt - 1), false)

  // The withdrawal train is the server's: a Line Map's train-movement message
  // cannot move it.
  const patched = apply(session, trainee, {
    patch: { trains: [{ id: '336', isMoving: true, occupancySegmentId: 'rail-P1103' }] },
    type: 'SIM_UPDATE',
  })
  assert.equal(findTrain(patched, '336').occupancySegmentId, 'rail-1109')
}

// Other trains: Off Service never opens or closes doors, and no other train
// is placed at PGC NB.
{
  const session = tickTo(load('TRAIN_WITHDRAWAL', 'AM peak'), hms(9, 0, 1))
  const offService = apply(session, trainee, { command: 'MAINLINE OFF SERVICE', trainId: '317', type: 'TRAIN_READINESS' })

  assert.equal(findTrain(offService, '317').saloonDoorsOpenAt, undefined)
  assert.equal(findTrain(offService, '317').saloonDoorsCloseAt, undefined)
}

// 3. Launch end: stopped at SKG NB with doors open, R655_617 normalised.
{
  // 313 appears at RT1 at 07:01:00, two minutes before its scheduled 07:03:00.
  let session = tickTo(load('TRAIN_LAUNCH', 'AM peak'), hms(7, 1))

  assert.equal(areScenarioTrainSaloonDoorsOpen(findTrain(session, '313'), hms(7, 1)), false, 'step 3: doors CLOSED/LOCKED at RT1')

  session = apply(session, trainee, { command: 'MAINLINE SERVICE', trainId: '313', type: 'TRAIN_READINESS' })
  session = apply(session, trainee, { mode: 'OCCM', panelCode: 'SKG', type: 'SET_ROUTE_MODE' })
  assert.equal(session.routeControlModes?.SKG, 'OCCM', 'the route mode is kept in the session')
  session = apply(session, trainee, { routeLabel: 'Route R655_617', set: true, signalLabel: 'S655', type: 'SIGNAL_ROUTE' })
  assert.deepEqual(getSignalRouteSetLabels('S655', session.lineMap), ['Route R655_617'])
  session = apply(session, trainee, { direction: 'right', platformSiding: 'SKGN', station: 'SKG', trainId: '313', type: 'ARRIVAL_DESTINATION' })
  assert.equal(findTrain(session, '313').arrivalDestination?.station, 'SKG', 'the destination is kept on the train')

  // The departure: checked and run by the server, one step every 2.5 s of lesson time.
  const departAt = atLessonTime(session, hms(7, 1, 10))
  const departure = applySessionCommand(session, { trainId: '313', type: 'TRAIN_DEPARTURE' }, { actor: trainee, now: departAt })

  assert.equal(departure.accepted, true, departure.reason)
  session = departure.session
  assert.ok(findTrain(session, '313').movement, 'the server has the move')
  assert.equal(
    applySessionCommand(session, { trainId: '313', type: 'TRAIN_DEPARTURE' }, { actor: trainee, now: departAt }).reason,
    'Train 313 is already moving.',
  )

  let seconds = hms(7, 1, 10)

  while (findTrain(session, '313').movement && seconds < hms(7, 3)) {
    seconds += MOVE_STEP_SECONDS
    session = tickTo(session, seconds)
  }

  const skgNb = RT1_S655_TO_SKG_LAUNCH_ROUTE_STEPS.at(-1)!
  const stopped = findTrain(session, '313')
  const s655 = [...upperSignals, ...lowerSignals].find((signal) => signal.label === 'S655') as LineMapSignalData

  assert.equal(stopped.movement, undefined, 'the move is over')
  assert.ok(seconds - hms(7, 1, 10) >= (RT1_S655_TO_SKG_LAUNCH_ROUTE_STEPS.length - 2) * MOVE_STEP_SECONDS, 'it takes the steps it takes')
  assert.equal(stopped.occupancySegmentId, skgNb.segmentId)
  assert.equal(stopped.isMoving, false)
  assert.deepEqual(getSignalRouteSetLabels('S655', session.lineMap), [], 'step 13: R655_617 normalised')
  // Lamp red only while a train is in the section past the signal (Haziq,
  // 17 Dec 2026): 313 is at 617, well past 653, so S655 is white.
  assert.equal(getSignalRouteLampTone(s655, session.lineMap, undefined, new Set([stopped.occupancySegmentId!])), 'white', 'step 13: no train in 653 past S655')
  assert.equal(stopped.saloonDoorsOpenAt, 'rail-617')
  assert.equal(areScenarioTrainSaloonDoorsOpen(stopped, seconds), true, 'step 13: doors NOT CLOSED/LOCKED at SKG NB')

  // When the timetable moves it on, the doors are closed again.
  const movedOn = apply(session, trainee, {
    patch: { trains: [{ id: '313', isMoving: true, occupancySegmentId: 'rail-619' }] },
    type: 'SIM_UPDATE',
  })
  assert.equal(areScenarioTrainSaloonDoorsOpen(findTrain(movedOn, '313'), seconds), false)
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

setWrongCommandChecksForTests(true)

setLessonStartTrafficForTests(true)
