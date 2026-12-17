import assert from 'node:assert/strict'
import { setLessonStartTrafficForTests } from '../../src/session-commands/trainerCommands'

// Server-only lesson runs: no Line Map moves timetable traffic, so lessons load onto an empty line.
setLessonStartTrafficForTests(false)
import { setFleetRoute } from '../../src/training-scenarios/fleetRoutes'
import { normalizeLineMapRuntimeState } from '../../src/screens/line-map/lineMapRuntimeState'
import { getDefinedSignalRouteByLabel } from '../../src/screens/line-map/routeDefinitions'
import { getSignalRouteCommandMarkerSegmentIds } from '../../src/screens/line-map/scadaRouteState'
import { getSignalRouteSetLabels } from '../../src/screens/line-map/signalRouteState'
import { getManualTrainMovementAuthorityByPathId } from '../../src/screens/line-map/trainMovementAuthority'
import { PGC_TO_RT2_DEPOT_ROUTE_STEPS } from '../../src/screens/line-map/trainMovementRoutes'
import { completeTrainRoutePlaybackState, updateTrainRouteStepState } from '../../src/screens/line-map/trainRoutePlaybackState'
import { applySessionCommand } from '../../src/session-commands/applySessionCommand'
import { setLineMapLostChecksForTests } from '../../src/session-commands/lineMapLost'
import { applySimPatch, createSimPatch } from '../../src/session-commands/simPatch'
import type { SessionActor, SessionCommand } from '../../src/session-commands/types'
import { createInitialSession } from '../../src/sessionState'
import { getServerControlledTrainIds } from '../../src/training-scenarios/trainMovement'
import { setWrongCommandChecksForTests } from '../../src/training-scenarios/wrongCommand'
import { getPendingTrainingScenarioMessage } from '../../src/trainingScenarios'
import type { OccSessionState, TrainState } from '../../src/types'
import { atLessonTime, hms, startRun, tickTo } from './support/lesson'
import { tickSessionClock } from '../../src/session-commands/applySessionCommand'

// A movement releases only the route authority it used itself (WD, B6, B9).
// SBST 144457 05:26-07:05 and 152808 03:40-03:52: the route behind a train
// goes back block by block as the train leaves each block; nothing else does.
// Found by the 16 Dec replay: 336 waiting at 706 resumed and wiped 338's
// newer R1104_704 grant, so 338's departure was refused and Assessment failed
// a correct trainee. Wrong-command checks stay ON here: a refusal is a Fail.

setWrongCommandChecksForTests(true)
setLineMapLostChecksForTests(false)

const trainer: SessionActor = { name: 'Trainer', role: 'trainer' }
const trainee: SessionActor = { id: 'alex.tan', name: 'Alex Tan', role: 'trainee' }
const R1104_704 = 'Route R1104_704'
const R608_803 = 'Route R608_803'
const BLOCKER = 'X99'

const marker = (routeLabel: string) => getSignalRouteCommandMarkerSegmentIds(getDefinedSignalRouteByLabel(routeLabel)!)[0]
const realRails = (routeLabel: string) => getDefinedSignalRouteByLabel(routeLabel)!.realSegmentIds
const train = (session: OccSessionState, trainId: string) => session.trains.find((item) => item.id === trainId)
const owners = (session: OccSessionState, segmentIds: readonly string[]) => segmentIds.map((segmentId) => {
  const state = session.lineMap.routeSegments[segmentId]

  return state ? `${state.trainId} ${state.status}` : 'none'
})

function load(incident: 'AM peak' | 'PM peak') {
  const session = createInitialSession()
  const result = applySessionCommand(session, {
    duration: '15:00',
    incident,
    kind: 'TRAIN_WITHDRAWAL',
    timetableName: session.timetableName,
    trainingMode: 'ASSESSMENT',
    type: 'LOAD_SCENARIO',
  }, { actor: trainer })

  assert.equal(result.accepted, true, result.reason)
  return startRun(result.session)
}

function command(session: OccSessionState, seconds: number, next: SessionCommand) {
  const result = applySessionCommand(session, next, { actor: trainee, now: atLessonTime(session, seconds) })

  assert.equal(result.accepted, true, `${next.type} at ${seconds}: ${result.reason}`)
  assert.equal(result.session.scenarioMode, 'RUNNING', `${next.type}: the run goes on`)
  return result.session
}

// Withdrawal steps 2-12 and the destination, one second apart from `seconds`.
// Returns the session and the lesson time of the last step.
function prepare(session: OccSessionState, trainId: string, seconds: number, first: boolean) {
  let at = seconds
  const step = (next: SessionCommand) => {
    session = command(session, at, next)
    at += 1
  }

  step({ command: 'MAINLINE OFF SERVICE', trainId, type: 'TRAIN_READINESS' })
  step({ step: 'not-authorised-preparation', trainId, type: 'ITAMA_CONFIRM' })
  step({ step: 'not-authorised', trainId, type: 'ITAMA_CONFIRM' })
  step({ messageId: getPendingTrainingScenarioMessage(session)!.id, type: 'SCENARIO_MESSAGE_ACK' })

  if (first) {
    step({ mode: 'OCCM', panelCode: 'PGC', type: 'SET_ROUTE_MODE' })
  }

  step({ routeLabel: R1104_704, set: true, signalLabel: 'S1104', type: 'SIGNAL_ROUTE' })

  if (first) {
    step({ mode: 'OCCM', panelCode: 'SKG', type: 'SET_ROUTE_MODE' })
    step({ fleet: false, routeLabel: 'Route R608_600', signalLabel: 'S608', type: 'SIGNAL_ROUTE_FLEET' })
    step({ routeLabel: 'Route R608_600', set: false, signalLabel: 'S608', type: 'SIGNAL_ROUTE' })
  }

  step({ routeLabel: R608_803, set: true, signalLabel: 'S608', type: 'SIGNAL_ROUTE' })
  step({ step: 'authorised-preparation', trainId, type: 'ITAMA_CONFIRM' })
  step({ step: 'authorised', trainId, type: 'ITAMA_CONFIRM' })
  step({ direction: 'left', platformSiding: 'RT2D', station: 'NED', trainId, type: 'ARRIVAL_DESTINATION' })
  return { at, session }
}

// The server's ticks every quarter second from lesson time `from` to `to`.
function run(session: OccSessionState, from: number, to: number) {
  let current = session

  for (let seconds = from; seconds <= to && current.scenarioMode === 'RUNNING'; seconds += 0.25) {
    current = tickSessionClock(current, atLessonTime(current, seconds))
  }

  return current
}

// A train standing on a point: what a timetable train ahead looks like to the
// server's one-train-per-block check.
function placeBlocker(session: OccSessionState, point: { x: number; y: number }): OccSessionState {
  const blocker: TrainState = { direction: 'left', id: BLOCKER, lineMapVisible: true, service: 'SB', status: 'WAIT', x: point.x, y: point.y }

  return { ...session, trains: [...session.trains.filter((item) => item.id !== BLOCKER), blocker] }
}

const removeBlocker = (session: OccSessionState): OccSessionState => ({ ...session, trains: session.trains.filter((item) => item.id !== BLOCKER) })

// The forced wait: the first train departs, is stopped at 706 by a train
// ahead, the second train's R1104_704 and R608_803 are granted while it waits,
// then the first train resumes. The second train's grant must survive the
// resume, the first train's arrival in the depot (route normalised by label,
// R608_803 granted again for the second train: a reused label) and its
// departure must be accepted with no Fail.
function forcedWaitAndResume(incident: 'AM peak' | 'PM peak', firstId: string, secondId: string) {
  const startSeconds = incident === 'AM peak' ? hms(9, 0, 1) : hms(21, 0, 0)
  let session = tickTo(load(incident), startSeconds)

  assert.equal(train(session, firstId)?.lineMapVisible, true, `${firstId} at PGC NB`)

  const first = prepare(session, firstId, startSeconds + 1, true)
  const departure = applySessionCommand(first.session, { trainId: firstId, type: 'TRAIN_DEPARTURE' }, { actor: trainee, now: atLessonTime(first.session, first.at) })

  assert.equal(departure.accepted, true, departure.reason)
  session = departure.session

  const authority = getManualTrainMovementAuthorityByPathId(train(session, firstId)!.movement!.pathId)!
  const at706 = authority.movementRouteSteps.findIndex((step) => step.segmentId === 'rail-706')

  assert.ok(at706 > 0, 'the depot path runs over 706')
  session = placeBlocker(session, authority.movementRouteSteps[at706 + 1].point)

  // Run until the first train waits at 706 for the block ahead.
  let seconds = first.at

  while (train(session, firstId)?.movement?.state !== 'WAITING_FOR_TRACK' || train(session, firstId)?.occupancySegmentId !== 'rail-706') {
    seconds += 0.25
    assert.ok(seconds < first.at + 120, `${firstId} reaches 706 and waits`)
    session = tickSessionClock(session, atLessonTime(session, seconds))
  }

  // The second train arrives at PGC NB at its timetable time.
  const second = incident === 'AM peak' ? hms(9, 4, 1) : hms(21, 3, 25)

  session = run(session, seconds, second)
  assert.equal(train(session, secondId)?.lineMapVisible, true, `${secondId} at PGC NB`)
  assert.equal(train(session, firstId)?.movement?.state, 'WAITING_FOR_TRACK', `${firstId} still waits at 706`)

  const ready = prepare(session, secondId, second + 1, false)

  session = ready.session
  assert.equal(session.lineMap.routeSegments[marker(R1104_704)]?.trainId, secondId, `R1104_704 granted to ${secondId}`)
  assert.deepEqual(owners(session, realRails(R1104_704)), realRails(R1104_704).map(() => `${secondId} SET`))

  // The train ahead clears; the first train resumes from 706.
  session = removeBlocker(session)
  session = run(session, ready.at, ready.at + 3)
  assert.equal(train(session, firstId)?.movement?.state, 'MOVING', `${firstId} resumed`)
  assert.equal(session.lineMap.routeSegments[marker(R1104_704)]?.trainId, secondId, 'the newer grant survives the resume')
  assert.equal(session.lineMap.routeSegments[marker(R1104_704)]?.status, 'SET')
  assert.deepEqual(owners(session, realRails(R1104_704)), realRails(R1104_704).map(() => `${secondId} SET`), 'its rails stay set for the second train')
  assert.deepEqual(getSignalRouteSetLabels('S1104', session.lineMap), [R1104_704])

  // The first train runs on into the depot: its arrival normalises the
  // routes it used, not the second train's grants.
  let end = ready.at + 3

  while (train(session, firstId)?.movement) {
    end += 0.25
    assert.ok(end < ready.at + 180, `${firstId} reaches the depot`)
    session = tickSessionClock(session, atLessonTime(session, end))
  }

  assert.equal(session.lineMap.routeSegments[marker(R1104_704)]?.trainId, secondId, 'R1104_704 survives the arrival cleanup')
  assert.equal(session.lineMap.routeSegments[marker(R608_803)]?.trainId, secondId, 'R608_803, granted again for the second train, survives too')
  assert.deepEqual(getSignalRouteSetLabels('S608', session.lineMap), [R608_803])

  // A delayed window update made before the grant cannot take it away.
  const stale = { ...session, lineMap: { ...session.lineMap, routeSegments: { ...session.lineMap.routeSegments } } }

  delete stale.lineMap.routeSegments[marker(R1104_704)]
  const patch = createSimPatch(session, stale)!
  const patched = applySimPatch(session, patch, getServerControlledTrainIds(session))

  assert.equal(patched.lineMap.routeSegments[marker(R1104_704)]?.trainId, secondId, 'a window patch cannot remove a route grant')

  const go = applySessionCommand(session, { trainId: secondId, type: 'TRAIN_DEPARTURE' }, { actor: trainee, now: atLessonTime(session, end + 1) })

  assert.equal(go.accepted, true, `${secondId}'s departure: ${go.reason}`)
  assert.equal(go.session.scenarioMode, 'RUNNING', 'no Fail')
  assert.equal(go.session.runLedger.outcome, undefined)
  return go.session
}

forcedWaitAndResume('AM peak', '336', '338')
forcedWaitAndResume('PM peak', '350', '352')

// A fleeted route belongs to no train. A train running over its rails does
// not unset it: it stays Set, so Unfleet and Unset stay available.
{
  const fleeted = setFleetRoute(normalizeLineMapRuntimeState(undefined), R608_803)
  const steps = PGC_TO_RT2_DEPOT_ROUTE_STEPS
  const startIndex = steps.findIndex((step) => realRails(R608_803).includes(step.segmentId))

  assert.ok(startIndex > 0)
  assert.deepEqual(getSignalRouteSetLabels('S608', fleeted), [R608_803])

  let lineMap = fleeted

  for (let index = 0; index < steps.length; index += 1) {
    lineMap = updateTrainRouteStepState(lineMap, '777', steps, index)
  }

  lineMap = completeTrainRoutePlaybackState(lineMap, '777', steps)
  assert.equal(lineMap.routeSegments[marker(R608_803)]?.trainId, '', 'the Fleet marker survives the passing train')
  assert.deepEqual(getSignalRouteSetLabels('S608', lineMap), [R608_803], 'still Set')
}

// Another train's grant ahead of or behind a moving train is never released
// by it, even when the moving train's path covers the same rails.
{
  const granted = normalizeLineMapRuntimeState(undefined)
  const routeSegments = { ...granted.routeSegments }

  realRails(R1104_704).forEach((segmentId) => {
    routeSegments[segmentId] = { segmentId, status: 'SET', trainId: '338', updatedAt: 5 }
  })
  routeSegments[marker(R1104_704)] = { segmentId: marker(R1104_704), status: 'SET', trainId: '338', updatedAt: 5 }

  const steps = PGC_TO_RT2_DEPOT_ROUTE_STEPS
  let lineMap = { ...granted, routeSegments }

  for (let index = 0; index < steps.length; index += 1) {
    lineMap = updateTrainRouteStepState(lineMap, '336', steps, index)
  }

  lineMap = completeTrainRoutePlaybackState(lineMap, '336', steps)
  assert.equal(lineMap.routeSegments[marker(R1104_704)]?.trainId, '338', 'the grant marker stays')
  assert.deepEqual(
    realRails(R1104_704).map((segmentId) => `${lineMap.routeSegments[segmentId]?.trainId} ${lineMap.routeSegments[segmentId]?.status}`),
    realRails(R1104_704).map(() => '338 SET'),
    'each rail goes back to the grant once the moving train has left it',
  )
}

// Explicit Unset still releases a granted route (no lesson running). The
// lesson's Unfleet + Unset of R608_600 (Withdrawal steps 9 and 10) run in
// prepare() above with wrong-command checks on.
{
  const set = applySessionCommand(createInitialSession(), { routeLabel: R608_803, set: true, signalLabel: 'S608', type: 'SIGNAL_ROUTE' }, { actor: trainer })

  assert.equal(set.accepted, true, set.reason)
  assert.ok(getSignalRouteSetLabels('S608', set.session.lineMap).includes(R608_803))

  const unset = applySessionCommand(set.session, { routeLabel: R608_803, set: false, signalLabel: 'S608', type: 'SIGNAL_ROUTE' }, { actor: trainer })

  assert.equal(unset.accepted, true, unset.reason)
  assert.equal(getSignalRouteSetLabels('S608', unset.session.lineMap).includes(R608_803), false, 'Unset clears the grant')
}

setWrongCommandChecksForTests(true)
setLineMapLostChecksForTests(true)

setLessonStartTrafficForTests(true)
