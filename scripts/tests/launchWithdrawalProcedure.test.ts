import assert from 'node:assert/strict'
import { buildScenarioReport } from '../../src/scenarioReport'
import { updateAssessmentMetrics } from '../../src/session-commands/assessment'
import { applySessionCommand } from '../../src/session-commands/applySessionCommand'
import { applySessionDelta, createSessionDelta } from '../../src/session-commands/sessionDelta'
import type { SessionActor, SessionCommand } from '../../src/session-commands/types'
import { getSignalRouteLampTone, getSignalRouteSetLabels } from '../../src/screens/line-map/signalRouteState'
import { upperSignals } from '../../src/screens/line-map/model'
import { createInitialSession, getRunElapsedSeconds, restoreSession } from '../../src/sessionState'
import { isTrainActionNeeded } from '../../src/training-scenarios/actionNeeded'
import { getLaunchLessonTrain } from '../../src/training-scenarios/launchLesson'
import type { TrainingScenarioKind } from '../../src/training-scenarios/types'
import type { OccSessionState } from '../../src/types'
import { hms, startRun, tickTo } from './support/lesson'
import { setWrongCommandChecksForTests } from '../../src/training-scenarios/wrongCommand'

// This test runs a lesson's commands in any order: the wrong-command rule is off.
setWrongCommandChecksForTests(false)

// Train Launch and Train Withdrawal, as in the client's procedure document:
// fleeted start routes, the launch train's start state and PTI, Action Needed,
// and a pause that stops the run clock.

const trainer: SessionActor = { name: 'Trainer', role: 'trainer' }
const trainee: SessionActor = { id: 'alex.tan@trainee.local', name: 'Alex Tan', role: 'trainee' }

function run(session: OccSessionState, actor: SessionActor, command: SessionCommand) {
  return applySessionCommand(session, command, { actor })
}

function apply(session: OccSessionState, actor: SessionActor, command: SessionCommand) {
  const result = run(session, actor, command)

  assert.equal(result.accepted, true, `${command.type}: ${result.reason}`)
  return result.session
}

// Load, then the trainer's Start.
function load(session: OccSessionState, kind: TrainingScenarioKind, incident: string) {
  return startRun(apply(session, trainer, {
    duration: '06:00',
    faultLocation: { station: 'SER', track: 'SB', trainId: '345' },
    incident,
    kind,
    timetableName: session.timetableName,
    trainingMode: 'PRACTICE',
    type: 'LOAD_SCENARIO',
  }))
}

const train =(session: OccSessionState, trainId: string) => session.trains.find((item) => item.id === trainId)!
const actionNeeded = (session: OccSessionState, trainId: string) => isTrainActionNeeded(train(session, trainId), false)
const setLabels = (session: OccSessionState, signalLabel: string) => getSignalRouteSetLabels(signalLabel, session.lineMap)

// 1. Launch starts with R613_617 Set + Fleet; Unfleet then Unset work.
{
  let session = load(createInitialSession(), 'TRAIN_LAUNCH', 'Train launch')
  const s613 = upperSignals.find((signal) => signal.label === 'S613')!

  assert.deepEqual(session.routeFleetStatuses, { 'Route R613_617': 'Fleet' }, 'only R613_617 is fleeted')
  assert.deepEqual(setLabels(session, 'S613'), ['Route R613_617'])
  assert.equal(getSignalRouteLampTone(s613, session.lineMap), 'white')
  assert.deepEqual(setLabels(session, 'S608'), [], 'Withdrawal route is not set for a launch')

  // Every monitor gets the same fleet state.
  const delta = createSessionDelta(createInitialSession(), session)
  assert.deepEqual(applySessionDelta(createInitialSession(), delta!).routeFleetStatuses, session.routeFleetStatuses)

  // A restarted server keeps a fleeted route set.
  assert.deepEqual(getSignalRouteSetLabels('S613', restoreSession(JSON.parse(JSON.stringify(session))).lineMap), ['Route R613_617'])

  session = apply(session, trainee, { fleet: false, routeLabel: 'Route R613_617', signalLabel: 'S613', type: 'SIGNAL_ROUTE_FLEET' })
  assert.equal(session.routeFleetStatuses?.['Route R613_617'], 'Not Fleet')
  assert.deepEqual(setLabels(session, 'S613'), ['Route R613_617'], 'Unfleet leaves the route set')

  session = apply(session, trainee, { routeLabel: 'Route R613_617', set: false, signalLabel: 'S613', type: 'SIGNAL_ROUTE' })
  assert.deepEqual(setLabels(session, 'S613'), [])
  assert.equal(getSignalRouteLampTone(s613, session.lineMap), 'white', 'no route and no train past S613: white')

  // A route whose fleet control is disabled cannot be fleeted.
  assert.equal(run(session, trainee, { fleet: true, routeLabel: 'Route R608_803', signalLabel: 'S608', type: 'SIGNAL_ROUTE_FLEET' }).accepted, false)
  assert.equal(run(session, trainee, { fleet: true, routeLabel: 'Route R613_617', signalLabel: 'S608', type: 'SIGNAL_ROUTE_FLEET' }).accepted, false)
}

// Withdrawal starts with R608_600 Set + Fleet; other scenarios and a reset have none.
{
  const launch = load(createInitialSession(), 'TRAIN_LAUNCH', 'Train launch')
  const withdrawal = load(launch, 'TRAIN_WITHDRAWAL', 'AM peak')

  assert.deepEqual(withdrawal.routeFleetStatuses, { 'Route R608_600': 'Fleet' })
  assert.deepEqual(setLabels(withdrawal, 'S608'), ['Route R608_600'])
  assert.deepEqual(setLabels(withdrawal, 'S613'), [], 'the launch run\'s fleeted route is cleared')

  const unfleeted = apply(withdrawal, trainee, { fleet: false, routeLabel: 'Route R608_600', signalLabel: 'S608', type: 'SIGNAL_ROUTE_FLEET' })
  const unset = apply(unfleeted, trainee, { routeLabel: 'Route R608_600', set: false, signalLabel: 'S608', type: 'SIGNAL_ROUTE' })
  assert.deepEqual(setLabels(unset, 'S608'), [])

  const doorFault = load(withdrawal, 'DOOR_FAULT', 'Door fault')
  assert.deepEqual(doorFault.routeFleetStatuses, {})
  assert.deepEqual(setLabels(doorFault, 'S608'), [])
  assert.deepEqual(setLabels(doorFault, 'S613'), [])

  const reset = apply(withdrawal, trainer, { type: 'RESET_SCENARIO' })
  assert.deepEqual(reset.routeFleetStatuses, {})
  assert.deepEqual(setLabels(reset, 'S608'), [])
}

// The AM lesson's first train, 313, at RT1 (it appears at 07:01:00).
const launchAtRt1 = () => tickTo(load(createInitialSession(), 'TRAIN_LAUNCH', 'AM peak'), hms(7, 1))

// 2. The launch train starts at RT1 in Depot Movement with train and schedule number 0.
{
  const loaded = load(createInitialSession(), 'TRAIN_LAUNCH', 'AM peak')
  const baseline = train(loaded, '313')
  let session = launchAtRt1()

  assert.equal(train(session, '313').lineMapVisible, true)
  assert.equal(train(session, '313').readinessMode, 'DEPOT_MOVEMENT')
  assert.equal(train(session, '313').trainNumber, '0')
  assert.equal(train(session, '313').scheduleNumber, '0')
  assert.equal(train(session, '313').itamaStatus, 'GRANTED')
  assert.equal(train(session, '316').lineMapVisible, false, 'the next lesson train is not there yet')

  // Opening the inspector again keeps the start state.
  session = apply(session, trainee, { page: 'information', trainId: '313', type: 'SELECT_TRAIN', view: 'inspector' })
  assert.equal(train(session, '313').readinessMode, 'DEPOT_MOVEMENT')

  // Step 4: readiness to Mainline service, kept when the train is selected or the route set.
  session = apply(session, trainee, { command: 'MAINLINE SERVICE', trainId: '313', type: 'TRAIN_READINESS' })
  session = apply(session, trainee, { page: 'control', trainId: '313', type: 'SELECT_TRAIN', view: 'inspector' })
  assert.equal(train(session, '313').readinessMode, 'MAINLINE_SERVICE')

  // Step 5: PTI saves the train and schedule numbers (from the timetable) on the launch train.
  const schedule = getLaunchLessonTrain(session, '313')!.scheduleNumber
  assert.equal(schedule, '1033')
  session = apply(session, trainee, { scheduleNumber: schedule, trainId: '313', trainNumber: '313', type: 'PTI_INITIALISATION' })
  assert.equal(train(session, '313').trainNumber, '313')
  assert.equal(train(session, '313').scheduleNumber, schedule)

  // Other trains keep their numbers; malformed numbers are refused.
  const other = apply(session, trainee, { scheduleNumber: '0001', trainId: '317', trainNumber: '001', type: 'PTI_INITIALISATION' })
  assert.equal(train(other, '317').trainNumber, train(session, '317').trainNumber)
  assert.equal(run(session, trainee, { scheduleNumber: '12345', trainId: '313', trainNumber: '313', type: 'PTI_INITIALISATION' }).accepted, false)

  // Stopping the run gives the train its roster numbers back.
  const reset = apply(session, trainer, { type: 'RESET_SCENARIO' })
  assert.equal(train(reset, '313').trainNumber, baseline.trainNumber)
  assert.equal(train(reset, '313').scheduleNumber, baseline.scheduleNumber)
  assert.equal(train(reset, '313').readinessMode, 'MAINLINE_SERVICE')
  assert.equal(train(reset, '313').recoveryPending, undefined)
}

// 3. Launch: Action Needed YES at the start, NO once Arrival and Departure are issued.
{
  let session = launchAtRt1()

  assert.equal(actionNeeded(session, '313'), true)
  assert.equal(train(session, '317').recoveryPending, undefined, 'other trains keep the HOLD / door-fault rule')

  session = apply(session, trainee, { command: 'MAINLINE SERVICE', trainId: '313', type: 'TRAIN_READINESS' })
  session = apply(session, trainee, { routeLabel: 'Route R655_617', set: true, signalLabel: 'S655', type: 'SIGNAL_ROUTE' })
  session = apply(session, trainee, { direction: 'right', platformSiding: 'SKGN', station: 'SKG', trainId: '313', type: 'ARRIVAL_DESTINATION' })
  assert.equal(actionNeeded(session, '313'), true, 'Arrival alone is not enough')

  // A destination carried by the departure is not an Arrival Time.
  const carriedOnly = apply(launchAtRt1(), trainee, { direction: 'right', fromDeparture: true, platformSiding: 'SKGN', station: 'SKG', trainId: '313', type: 'ARRIVAL_DESTINATION' })
  assert.equal(train(carriedOnly, '313').recoveryArrivalIssued, false)

  session = apply(session, trainee, { trainId: '313', type: 'TRAIN_DEPARTURE' })
  assert.equal(actionNeeded(session, '313'), false)

  // Every monitor gets the same answer.
  assert.equal(train(applySessionDelta(createInitialSession(), createSessionDelta(createInitialSession(), session)!), '313').recoveryPending, false)
}

// Withdrawal: YES after ITAMA is removed, still YES after it is granted, NO after
// the first Arrival + Departure pair issued after that grant.
{
  // The AM lesson's first train, 336, at PGC NB (it arrives at 09:00:01).
  let session = tickTo(load(createInitialSession(), 'TRAIN_WITHDRAWAL', 'AM peak'), hms(9, 0, 1))

  assert.equal(session.activeScenario.targetTrainId, '336')
  assert.equal(actionNeeded(session, '336'), false, 'before ITAMA is removed it shows NO, as today')

  session = apply(session, trainee, { step: 'not-authorised-preparation', trainId: '336', type: 'ITAMA_CONFIRM' })
  session = apply(session, trainee, { step: 'not-authorised', trainId: '336', type: 'ITAMA_CONFIRM' })
  assert.equal(actionNeeded(session, '336'), true, 'step 4: ITAMA removed')

  // The withdrawal routes (steps 6-11), so the server can run the departure.
  session = apply(session, trainee, { mode: 'OCCM', panelCode: 'PGC', type: 'SET_ROUTE_MODE' })
  session = apply(session, trainee, { routeLabel: 'Route R1104_704', set: true, signalLabel: 'S1104', type: 'SIGNAL_ROUTE' })
  session = apply(session, trainee, { mode: 'OCCM', panelCode: 'SKG', type: 'SET_ROUTE_MODE' })
  session = apply(session, trainee, { fleet: false, routeLabel: 'Route R608_600', signalLabel: 'S608', type: 'SIGNAL_ROUTE_FLEET' })
  session = apply(session, trainee, { routeLabel: 'Route R608_600', set: false, signalLabel: 'S608', type: 'SIGNAL_ROUTE' })
  session = apply(session, trainee, { routeLabel: 'Route R608_803', set: true, signalLabel: 'S608', type: 'SIGNAL_ROUTE' })

  // Times issued before the grant do not count: the server refuses the departure.
  session = apply(session, trainee, { direction: 'left', platformSiding: 'RT2D', station: 'NED', trainId: '336', type: 'ARRIVAL_DESTINATION' })
  const early = run(session, trainee, { trainId: '336', type: 'TRAIN_DEPARTURE' })

  assert.equal(early.accepted, false)
  session = early.session
  assert.equal(actionNeeded(session, '336'), true)

  session = apply(session, trainee, { step: 'authorised-preparation', trainId: '336', type: 'ITAMA_CONFIRM' })
  session = apply(session, trainee, { step: 'authorised', trainId: '336', type: 'ITAMA_CONFIRM' })
  assert.equal(actionNeeded(session, '336'), true, 'step 12: ITAMA granted, still YES')

  session = apply(session, trainee, { direction: 'left', platformSiding: 'RT2D', station: 'NED', trainId: '336', type: 'ARRIVAL_DESTINATION' })
  assert.equal(actionNeeded(session, '336'), true)
  session = apply(session, trainee, { trainId: '336', type: 'TRAIN_DEPARTURE' })
  assert.equal(actionNeeded(session, '336'), false, 'step 14: NO')

  // A non-scenario train's ITAMA removal does not start it.
  const other = apply(session, trainee, { step: 'not-authorised', trainId: '317', type: 'ITAMA_CONFIRM' })
  assert.equal(train(other, '317').recoveryPending, undefined)
}

// Door Fault keeps today's rule: the held fault train needs action.
{
  const session = load(createInitialSession(), 'DOOR_FAULT', 'Door fault')
  const targetTrainId = session.activeScenario.targetTrainId!

  assert.equal(train(session, targetTrainId).recoveryPending, undefined)
  assert.equal(isTrainActionNeeded(train(session, targetTrainId), true), true)
  assert.equal(actionNeeded(session, targetTrainId), true, 'HOLD')
}

// 4. Paused time is left out of the run clock, the report and step times.
{
  const startedAt = '2026-11-25T08:00:00.000Z'
  const at = (seconds: number) => Date.parse(startedAt) + seconds * 1000

  assert.equal(getRunElapsedSeconds({ startedAt }, at(100)), 100)
  assert.equal(getRunElapsedSeconds({ pausedSeconds: 30, startedAt }, at(100)), 70)
  assert.equal(getRunElapsedSeconds({ pausedAt: new Date(at(60)).toISOString(), pausedSeconds: 30, startedAt }, at(100)), 30)
  assert.equal(
    getRunElapsedSeconds({ pausedAt: new Date(at(60)).toISOString(), pausedSeconds: 30, startedAt }, at(200)),
    30,
    'the clock does not move while paused',
  )
}

{
  let session = load(createInitialSession(), 'TRAIN_LAUNCH', 'Train launch')

  session = apply(session, trainer, { state: 'PAUSE', type: 'SET_SCENARIO_STATE' })
  assert.equal(session.scenarioMode, 'PAUSED')
  assert.ok(session.sessionMeta.pausedAt, 'PAUSE records when the pause began')

  // Pretend the run started 100 s ago and was paused 40 s ago.
  const now = Date.now()
  session = {
    ...session,
    sessionMeta: {
      ...session.sessionMeta,
      pausedAt: new Date(now - 40_000).toISOString(),
      startedAt: new Date(now - 100_000).toISOString(),
    },
  }
  session = apply(session, trainer, { state: 'RESUME', type: 'SET_SCENARIO_STATE' })
  assert.equal(session.sessionMeta.pausedAt, undefined)
  assert.ok(Math.abs((session.sessionMeta.pausedSeconds ?? 0) - 40) < 2, 'RESUME adds the pause to the total')
  assert.ok(Math.abs(getRunElapsedSeconds(session.sessionMeta, Date.now()) - 60) < 2)

  const report = buildScenarioReport({ ...session, updatedAt: Date.now() })
  assert.ok(Math.abs(report.archiveSummary.durationSeconds - 60) < 2, 'report duration leaves the pause out')

  // A step completed now took 60 s, not 100 s.
  const done = { ...session, scenarioTasks: { ...session.scenarioTasks, selectTrain: true } }
  const metrics = updateAssessmentMetrics(session, done, new Date().toISOString())
  assert.ok(Math.abs((metrics.tasks.selectTrain.responseSeconds ?? 0) - 60) < 2)

  // A new run starts with no paused time.
  const next = load(session, 'TRAIN_LAUNCH', 'Train launch')
  assert.equal(next.sessionMeta.pausedSeconds, undefined)
  assert.equal(next.sessionMeta.pausedAt, undefined)
}

setWrongCommandChecksForTests(true)
