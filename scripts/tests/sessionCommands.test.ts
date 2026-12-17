import assert from 'node:assert/strict'
import { setLessonStartTrafficForTests } from '../../src/session-commands/trainerCommands'

// Server-only lesson runs: no Line Map moves timetable traffic, so lessons load onto an empty line.
setLessonStartTrafficForTests(false)
import { getOccSecondsOfDay, serverNowMs } from '../../src/serverTime'
import { getTimetableClockSeconds } from '../../src/timetableClockState'
import { applySessionCommand } from '../../src/session-commands/applySessionCommand'
import { applySessionDelta, createSessionDelta } from '../../src/session-commands/sessionDelta'
import { applySimPatch, createSimPatch } from '../../src/session-commands/simPatch'
import { getAlarmRowKey } from '../../src/session-commands/types'
import type { SessionActor, SessionCommand } from '../../src/session-commands/types'
import type { TimetablePlaybackPlan } from '../../src/screens/line-map/timetablePlayback'
import { createManualTrainRoutePlan } from '../../src/screens/line-map/trainMovementState'
import { createInitialSession } from '../../src/sessionState'
import { getStepHint } from '../../src/training-scenarios/hints'
import { hms, startRun, tickTo } from './support/lesson'
import { findTrainingScenarioDefinition, getTrainingScenarioDefinition, scoreTrainingScenario } from '../../src/trainingScenarios'
import type { OccSessionState } from '../../src/types'
import { setWrongCommandChecksForTests } from '../../src/training-scenarios/wrongCommand'

// This test runs a lesson's commands in any order: the wrong-command rule is off.
setWrongCommandChecksForTests(false)

const trainer: SessionActor = { name: 'Trainer', role: 'trainer' }
const trainee: SessionActor = { id: 'alex.tan@trainee.local', name: 'Alex Tan', role: 'trainee' }
const location = { station: 'SER', track: 'SB' as const, trainId: '345' }

function run(session: OccSessionState, actor: SessionActor, command: SessionCommand) {
  return applySessionCommand(session, command, { actor })
}

function apply(session: OccSessionState, actor: SessionActor, command: SessionCommand) {
  const result = run(session, actor, command)

  assert.equal(result.accepted, true, `${command.type}: ${result.reason}`)
  return result.session
}

// Only a trainer loads, completes or resets an exercise.
{
  const session = createInitialSession()
  const load: SessionCommand = {
    duration: '06:00',
    faultLocation: location,
    incident: 'PSD obstructed',
    kind: 'PSD_FAULT',
    timetableName: session.timetableName,
    trainingMode: 'ASSESSMENT',
    type: 'LOAD_SCENARIO',
  }
  const refused = run(session, trainee, load)

  assert.equal(refused.accepted, false)
  assert.equal(refused.session, session, 'a refused command changes nothing')
  assert.equal(run(session, trainee, { type: 'RESET_SCENARIO' }).accepted, false)
  assert.equal(run(session, trainee, { state: 'COMPLETE', type: 'SET_SCENARIO_STATE' }).accepted, false)

  // Malformed requests and unknown trains are refused before anything runs.
  assert.equal(run(session, trainee, { type: 'NOT_A_COMMAND' } as unknown as SessionCommand).accepted, false)
  assert.equal(run(session, trainee, { detail: 'x', trainId: '999', type: 'TRAIN_HOLD' }).reason, 'Unknown train 999.')
  assert.equal(run(session, trainer, { ...load, duration: '6 min' }).accepted, false)
}

// A full PSD SOP run, every step a command: scored on the definition, timed,
// and each evidence row records who did it.
{
  const definition = findTrainingScenarioDefinition('PSD_FAULT', 'PSD obstructed')
  let session = apply(createInitialSession(), trainer, {
    duration: '06:00',
    faultLocation: location,
    incident: definition.incident,
    kind: 'PSD_FAULT',
    timetableName: createInitialSession().timetableName,
    trainingMode: 'ASSESSMENT',
    type: 'LOAD_SCENARIO',
  })

  // Loaded, not started: the run and its clock wait for the trainer's Start.
  assert.equal(session.scenarioMode, 'READY')
  assert.equal(session.sessionMeta.startedAt, undefined)
  assert.equal(run(session, trainer, { state: 'PAUSE', type: 'SET_SCENARIO_STATE' }).reason, 'Press Start first.')
  assert.equal(run(session, trainer, { state: 'COMPLETE', type: 'SET_SCENARIO_STATE' }).accepted, false)
  assert.equal(run(session, trainee, { type: 'START_SCENARIO' }).accepted, false, 'only a trainer starts')
  session = apply(session, trainer, { type: 'START_SCENARIO' })
  assert.equal(session.scenarioMode, 'RUNNING')
  assert.ok(session.sessionMeta.startedAt)
  // A fault scenario runs on the timetable from the time of day it started,
  // at real speed, on a clock the run owns (so Pause holds it).
  assert.equal(session.timetableClock.mode, 'PLAYBACK')
  assert.equal(session.timetableClock.playbackSpeed, 1)
  assert.ok(Math.abs(getTimetableClockSeconds(session.timetableClock, serverNowMs()) - getOccSecondsOfDay(serverNowMs())) < 2, 'from the time of day')
  assert.equal(run(session, trainer, { type: 'START_SCENARIO' }).accepted, false, 'started once')

  assert.equal(session.activeScenario.id, 'psd-fault-obstructed')
  assert.equal(session.activeScenario.targetTrainId, '345')
  assert.equal(session.activeScenario.duration, '06:00')

  // Trainees join as their signed-in account; trainers cannot join as trainees.
  session = apply(session, trainee, { code: session.sessionMeta.code.toLowerCase(), type: 'TRAINEE_JOIN' })
  assert.deepEqual(session.trainees.map((item) => [item.email, item.name]), [['alex.tan@trainee.local', 'Alex Tan']])
  assert.equal(run(session, trainee, { code: 'ZZZZ', type: 'TRAINEE_JOIN' }).accepted, false, 'wrong code')
  assert.equal(run(session, trainer, { code: session.sessionMeta.code, type: 'TRAINEE_JOIN' }).accepted, false)

  // A trainee can leave only themselves.
  const other: SessionActor = { id: 'sam', name: 'Sam', role: 'trainee' }

  assert.equal(run(session, other, { traineeId: 'alex.tan@trainee.local', type: 'TRAINEE_LEAVE' }).accepted, false)

  const incidentAlarm = session.alarmSummaryRows.find((row) => row.scenarioAlarm)
  const otherAlarm = session.alarmSummaryRows.find((row) => !row.scenarioAlarm)

  assert.ok(incidentAlarm && otherAlarm)

  // Acknowledging another alarm is allowed but earns nothing.
  session = apply(session, trainee, { rowKeys: [getAlarmRowKey(otherAlarm)], type: 'ACK_ALARMS' })
  assert.equal(session.scenarioTasks.ackAlarm, false)

  session = apply(session, trainee, { trainId: '345', type: 'SELECT_TRAIN', view: 'menu' })
  session = apply(session, trainee, { rowKeys: [getAlarmRowKey(incidentAlarm)], type: 'ACK_ALARMS' })
  assert.equal(session.scenarioTasks.ackAlarm, true)
  assert.equal(session.assessmentMetrics.tasks.ackAlarm.status, 'ON_TIME', 'acknowledged within its time threshold')

  session = apply(session, trainee, { detail: 'Platform hold applied', trainId: '345', type: 'TRAIN_HOLD' })
  definition.tasks.flatMap((task) => task.commsMessageIds ?? []).forEach((messageId) => {
    session = apply(session, trainee, { request: { messageId, station: location.station, trainId: '345' }, type: 'LOG_CALL' })
  })
  session = apply(session, trainee, { command: 'DISPATCH', trainId: '345', type: 'SCADA_TRAIN_COMMAND' })

  assert.equal(scoreTrainingScenario(session).result, 'IN PROGRESS')
  assert.equal(session.assessmentMetrics.result, 'INCOMPLETE')

  session = apply(session, trainer, { state: 'COMPLETE', type: 'SET_SCENARIO_STATE' })

  const score = scoreTrainingScenario(session)

  assert.equal(score.result, 'PASS')
  assert.equal(session.assessmentMetrics.result, 'PASS')
  assert.ok(session.assessmentMetrics.completedAt)

  const holdEvidence = session.evidenceLog.find((evidence) => evidence.action === 'Train Hold')

  assert.equal(holdEvidence?.actor, 'Alex Tan')
  assert.ok(session.evidenceLog.filter((evidence) => evidence.source === 'IOS Scenario Runtime').every((evidence) => evidence.actor === 'Trainer'))
}

// The train simulation can move trains, routes and timetable states, never
// door faults, ITAMA, tasks or evidence.
{
  const session = createInitialSession()
  const moved: OccSessionState = {
    ...session,
    evidenceLog: [],
    lineMap: {
      ...session.lineMap,
      platformDoorStates: { 'SKG-NB': { platformCode: 'SKG', status: 'CYCLING', track: 'NB', trainId: '306', updatedAt: 1 } },
      routeSegments: { 'rail-617': { segmentId: 'rail-617', status: 'DISPATCHED', trainId: '306', updatedAt: 1 } },
    },
    scenarioTasks: { ...session.scenarioTasks, ackAlarm: true },
    timetableRows: session.timetableRows.map((row, index) => (index === 3 ? { ...row, state: 'H>' } : row)),
    trains: session.trains.map((train) => (
      train.id === '306' ? { ...train, doorFailureState: 'FAULT_ALARM', isMoving: true, itamaGranted: false, x: 1234, y: 56 } : train
    )),
  }
  const patch = createSimPatch(session, moved)

  assert.ok(patch)
  assert.deepEqual(patch.trains, [{ id: '306', isMoving: true, x: 1234, y: 56 }])
  assert.deepEqual(patch.timetableRows, [{ index: 3, state: 'H>', train: session.timetableRows[3].train }])

  // Even a hand-made patch cannot carry scored fields.
  const forged = { ...patch, trains: [{ doorFailureState: 'DOOR_ISOLATED', id: '306', itamaGranted: false, x: 99 }] } as unknown as typeof patch
  const result = apply(session, trainee, { patch: forged, type: 'SIM_UPDATE' })
  const train = result.trains.find((item) => item.id === '306')

  assert.equal(train?.x, 99)
  assert.equal(train?.doorFailureState, undefined)
  assert.equal(train?.itamaGranted, true)
  assert.equal(result.scenarioTasks.ackAlarm, false)
  assert.equal(result.evidenceLog.length, session.evidenceLog.length)
  assert.equal(result.lineMap.platformDoorStates['SKG-NB']?.status, 'CYCLING')
  assert.equal(result.lineMap.routeSegments['rail-617']?.status, 'DISPATCHED')

  // A cleared occupancy travels as a removal.
  const cleared = applySimPatch(
    { ...session, trains: session.trains.map((item) => (item.id === '306' ? { ...item, occupancySegmentId: 'rail-617' } : item)) },
    createSimPatch(
      { ...session, trains: session.trains.map((item) => (item.id === '306' ? { ...item, occupancySegmentId: 'rail-617' } : item)) },
      session,
    ) ?? {},
  )

  assert.equal(cleared.trains.find((item) => item.id === '306')?.occupancySegmentId, undefined)
}

// A launch lesson train is launched by hand: the timetable running it (after
// it is handed over at SKG NB) scores nothing.
{
  let session = apply(createInitialSession(), trainer, {
    duration: '08:00',
    incident: 'AM peak',
    kind: 'TRAIN_LAUNCH',
    timetableName: createInitialSession().timetableName,
    trainingMode: 'PRACTICE',
    type: 'LOAD_SCENARIO',
  })

  session = tickTo(startRun(session), hms(7, 1))

  const plan = {
    routeLabel: 'Route R655_617',
    stationRouteId: 'timetable-skg-to-pgl-upper-mainline',
    steps: [{ point: { x: 1, y: 1 }, segmentId: 'rail-999' }, { point: { x: 2, y: 1 }, segmentId: 'rail-998' }],
    trainId: '313',
    to: 'PGL',
  } as unknown as TimetablePlaybackPlan
  const event = { plan, stepIndex: 0, type: 'TIMETABLE_STEP' as const }
  const onStep = apply(session, trainee, {
    events: [event],
    patch: { trains: [{ id: '313', occupancySegmentId: 'rail-999', x: 1, y: 1 }] },
    type: 'SIM_UPDATE',
  })

  assert.equal(onStep.scenarioTasks.setRoute, false)
  assert.equal(onStep.scenarioTasks.dispatchTrain, false)
}

// A Train Launch run as the SOP has it: select the train, readiness to
// Mainline service (step 4), PTI (step 5), set R655_617 from S655 (step 9),
// Arrival and Departure Time (step 10), then the trainer completes.
{
  let session = apply(createInitialSession(), trainer, {
    duration: '06:00',
    incident: 'AM peak',
    kind: 'TRAIN_LAUNCH',
    timetableName: createInitialSession().timetableName,
    trainingMode: 'PRACTICE',
    type: 'LOAD_SCENARIO',
  })

  session = tickTo(startRun(session), hms(7, 1))
  const trainId = '313'
  const departurePlan = () => createManualTrainRoutePlan({
    arrivalDestinations: { [trainId]: { command: 'SKGN - 0:0:0 - 1 - 0', kind: 'arrival', platformSiding: 'SKGN', station: 'SKG' } },
    lineMap: session.lineMap,
    routeControlModes: {},
    trainId,
    trains: session.trains,
  })

  session = apply(session, trainee, { trainId, type: 'SELECT_TRAIN', view: 'timetable' })
  assert.equal(session.activeScenario.targetTrainId, trainId)

  // The launch train starts in Depot Movement: no manual movement yet.
  const depotMovement = departurePlan()

  assert.equal(!depotMovement.allowed && depotMovement.reason, `Train ${trainId} departure rejected. Train must be Mainline Service or Mainline Off Service before manual movement.`)

  session = apply(session, trainee, { command: 'MAINLINE SERVICE', trainId, type: 'TRAIN_READINESS' })
  session = apply(session, trainee, { scheduleNumber: '1033', trainId, trainNumber: trainId, type: 'PTI_INITIALISATION' })

  // Departure Time is then refused until the route from S655 is set.
  const early = departurePlan()

  assert.equal(!early.allowed && early.reason, `Train ${trainId} departure rejected. Set the route from S655 first.`)

  session = apply(session, trainee, { routeLabel: 'Route R655_617', set: true, signalLabel: 'S655', type: 'SIGNAL_ROUTE' })

  // The times hint points at the train inspector, not a station panel.
  const timesTask = getTrainingScenarioDefinition('train-launch').tasks.find((task) => task.id === 'launch-issue-times-313')!

  assert.deepEqual(getStepHint(session, timesTask).how, [
    `Right-click Train ${trainId} → Open inspector... → Control page → Arrival Time (SKG / SKGN) → Apply → Confirm`,
    'then Departure Time → Apply → Confirm',
  ])

  session = apply(session, trainee, { direction: 'right', platformSiding: 'SKGN', station: 'SKG', trainId, type: 'ARRIVAL_DESTINATION' })

  const plan = departurePlan()

  assert.equal(plan.allowed, true)
  session = apply(session, trainee, { trainId, type: 'TRAIN_DEPARTURE' })
  assert.ok(session.trains.find((train) => train.id === trainId)?.movement, 'the server runs the move')
  assert.equal(scoreTrainingScenario(session).taskResults.find((task) => task.id === 'launch-issue-times-313')?.complete, true)
  assert.equal(session.scenarioTasks.dispatchTrain, true, 'the launch train is released to the line map')

  // Complete with steps left open (inspector, routing mode, unfleet, unset...)
  // ends the run: those steps are Not done and the result is Stopped.
  // The full run is in launchWithdrawalSteps.test.ts.
  const completeEarly = run(session, trainer, { state: 'COMPLETE', type: 'SET_SCENARIO_STATE' })
  const openSteps = completeEarly.session.runLedger.outcome?.openStepIds ?? []

  assert.equal(completeEarly.accepted, true)
  assert.ok(openSteps.includes('launch-open-inspector-313'), 'the inspector step is Not done')
  assert.equal(completeEarly.session.runLedger.outcome?.result, 'STOPPED')
  assert.match(completeEarly.session.evidenceLog[0].detail, /^Ended by the trainer\. Not finished: \d+ steps open\. Next: 316 – Refer to the Train Service/)
  assert.equal((completeEarly.session.evidenceLog[0].detail.match(/Not finished/g) ?? []).length, 1, 'one line, not the list')
  assert.equal(completeEarly.session.scenarioNotice.text, 'Lesson ended: Stopped.')
  assert.equal(completeEarly.session.trains.find((train) => train.id === trainId)?.movement, undefined, 'trains stop')
}

// Deltas rebuild exactly the server's session in every window.
{
  const before = createInitialSession()
  const after = apply(before, trainee, { command: 'HOLD', trainId: '317', type: 'SCADA_TRAIN_COMMAND' })
  const delta = createSessionDelta(before, after)

  assert.ok(delta)
  assert.equal(delta.timetableRows?.mode, 'rows', 'only the changed timetable row is sent')
  assert.deepEqual(applySessionDelta(before, delta), after)
  assert.equal(createSessionDelta(after, after), undefined)
}

setWrongCommandChecksForTests(true)

setLessonStartTrafficForTests(true)
