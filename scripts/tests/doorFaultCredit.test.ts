import assert from 'node:assert/strict'
import { applySessionCommand, tickSessionClock } from '../../src/session-commands/applySessionCommand'
import { getAlarmRowKey } from '../../src/session-commands/types'
import type { SessionActor, SessionCommand } from '../../src/session-commands/types'
import { createInitialSession } from '../../src/sessionState'
import type { OccSessionState } from '../../src/types'

// OCC-01: the Train Door Fault result comes only from the release of this
// run's faulted train. Monitor 03 trip actions on any train, a release of
// another train, or the Launch / Withdrawal flags never earn it. Away in 120
// seconds of run time (pauses excluded): Pass; later: Fail.

const trainer: SessionActor = { name: 'Trainer', role: 'trainer' }
const trainee: SessionActor = { id: 'alex.tan@trainee.local', name: 'Alex Tan', role: 'trainee' }

function send(session: OccSessionState, actor: SessionActor, command: SessionCommand, now: number) {
  return applySessionCommand(session, command, { actor, now })
}

function ok(session: OccSessionState, actor: SessionActor, command: SessionCommand, now: number) {
  const result = send(session, actor, command, now)

  assert.equal(result.accepted, true, `${command.type}: ${result.reason}`)
  return result.session
}

// Door Fault in Assessment with `faultTrainId` held at PGL NB, started at `t0`.
function startDoorFault(faultTrainId: string, t0: number) {
  const base = createInitialSession()
  const loaded = ok(base, trainer, {
    duration: '05:00',
    faultLocation: { station: 'PGL', track: 'NB', trainId: faultTrainId },
    incident: 'Door fault',
    kind: 'DOOR_FAULT',
    timetableName: base.timetableName,
    trainingMode: 'ASSESSMENT',
    type: 'LOAD_SCENARIO',
  }, t0)

  return ok(loaded, trainer, { type: 'START_SCENARIO' }, t0)
}

// The trainee finds the faulted train and acknowledges its alarm.
function selectAndAcknowledge(session: OccSessionState, faultTrainId: string, now: number) {
  const selected = ok(session, trainee, { page: 'information', trainId: faultTrainId, type: 'SELECT_TRAIN', view: 'inspector' }, now)
  const alarm = selected.alarmSummaryRows.find((row) => row.scenarioAlarm)

  assert.ok(alarm, 'the door fault alarm is on the Alarms monitor')
  return ok(selected, trainee, { rowKeys: [getAlarmRowKey(alarm!)], type: 'ACK_ALARMS' }, now)
}

const trainStatus = (session: OccSessionState, trainId: string) => session.trains.find((train) => train.id === trainId)?.status

for (const faultTrainId of ['304', '359']) {
  const t0 = Date.UTC(2026, 11, 17, 1, 0, 0)
  const at = (seconds: number) => t0 + seconds * 1000
  const acknowledged = selectAndAcknowledge(startDoorFault(faultTrainId, t0), faultTrainId, at(2))

  assert.equal(acknowledged.scenarioMode, 'RUNNING')
  assert.equal(acknowledged.trainingMode, 'ASSESSMENT')
  assert.equal(trainStatus(acknowledged, faultTrainId), 'HOLD', `${faultTrainId} is held by its fault`)

  // The captured case: Monitor 03 on train 301, schedule 1000.
  const row = acknowledged.timetableRows.find((item) => item.train === '301') ?? acknowledged.timetableRows[0]
  let current = acknowledged

  for (const action of ['Creation of additional trips', 'Service restoration'] as const) {
    const result = send(current, trainee, { action, sched: row.sched, trainId: row.train, type: 'TIMETABLE_TRIP_ACTION' }, at(4))

    // Not simulated: said plainly, and not the trainee's wrong command.
    assert.equal(result.accepted, false)
    assert.equal(result.reason, `${action} is not available in this simulator.`)
    assert.equal(result.session.scenarioMode, 'RUNNING', 'an unavailable function does not fail the Assessment')
    current = result.session
  }

  // The train and schedule are checked.
  const unknown = send(current, trainee, { action: 'Shift trips', sched: '9999', trainId: row.train, type: 'TIMETABLE_TRIP_ACTION' }, at(4))

  assert.equal(unknown.reason, `Train ${row.train} schedule 9999 is not in the timetable.`)

  // ... and on the faulted train itself: a timetable action is not a release.
  const faultRow = current.timetableRows.find((item) => item.train === faultTrainId)

  if (faultRow) {
    current = send(current, trainee, { action: 'Service restoration', sched: faultRow.sched, trainId: faultTrainId, type: 'TIMETABLE_TRIP_ACTION' }, at(4)).session
  }

  current = tickSessionClock(current, at(5))

  assert.equal(current.scenarioMode, 'RUNNING', `${faultTrainId}: no result from Monitor 03 actions`)
  assert.equal(current.runLedger.outcome, undefined, `${faultTrainId}: no Pass from Monitor 03 actions`)
  assert.equal(current.runLedger.doorFaultDepartedAt, undefined, `${faultTrainId}: not counted as away`)
  assert.equal(current.scenarioTasks.dispatchTrain, false, `${faultTrainId}: no dispatch credit`)
  assert.equal(current.scenarioTasks.setRoute, false, `${faultTrainId}: no route credit`)
  assert.equal(trainStatus(current, faultTrainId), 'HOLD', `${faultTrainId} still held`)

  // A release of another train (DISPATCH on the SCADA dialog) earns nothing.
  const other = send(current, trainee, { command: 'DISPATCH', trainId: '301', type: 'SCADA_TRAIN_COMMAND' }, at(6)).session
  const afterOther = tickSessionClock(other, at(7))

  assert.equal(afterOther.scenarioMode, 'RUNNING', `${faultTrainId}: releasing 301 is not releasing the faulted train`)
  assert.equal(afterOther.runLedger.doorFaultDepartedAt, undefined)

  // Still held at 2:01 of run time: Fail.
  const failed = tickSessionClock(afterOther, at(121))

  assert.equal(failed.runLedger.outcome?.result, 'FAIL', `${faultTrainId}: held past 2 minutes fails`)

  // The genuine release of the faulted train (route, then DISPATCH on it) passes.
  const routed = ok(afterOther, trainee, { command: 'ROUTE', trainId: faultTrainId, type: 'SCADA_TRAIN_COMMAND' }, at(29))

  assert.equal(routed.runLedger.doorFaultReleasedTrainId, undefined, 'a route is not a release')

  const released = ok(routed, trainee, { command: 'DISPATCH', trainId: faultTrainId, type: 'SCADA_TRAIN_COMMAND' }, at(30))

  assert.equal(released.runLedger.doorFaultDepartedAt, at(30))
  assert.equal(released.runLedger.doorFaultReleasedTrainId, faultTrainId)
  assert.equal(tickSessionClock(released, at(31)).runLedger.outcome?.result, 'PASS', `${faultTrainId}: released in time`)
}

// 119, 120 and 121 seconds of run time, with a 60-second pause before the
// release: paused time does not count.
for (const [activeSeconds, expected] of [[119, 'PASS'], [120, 'PASS'], [121, 'FAIL']] as const) {
  const t0 = Date.UTC(2026, 11, 17, 2, 0, 0)
  const at = (seconds: number) => t0 + seconds * 1000
  const acknowledged = ok(selectAndAcknowledge(startDoorFault('304', t0), '304', at(2)), trainee, { command: 'ROUTE', trainId: '304', type: 'SCADA_TRAIN_COMMAND' }, at(3))
  const paused = ok(acknowledged, trainer, { state: 'PAUSE', type: 'SET_SCENARIO_STATE' }, at(50))

  // A release while paused is refused.
  assert.equal(send(paused, trainee, { command: 'DISPATCH', trainId: '304', type: 'SCADA_TRAIN_COMMAND' }, at(60)).accepted, false, 'no release while paused')

  const resumed = ok(paused, trainer, { state: 'RESUME', type: 'SET_SCENARIO_STATE' }, at(110))
  // 50 s before the pause + (activeSeconds - 50) after it.
  const releaseAt = at(110 + (activeSeconds - 50))
  const ticked = tickSessionClock(resumed, releaseAt - 500)

  // Past 120 s of run time the lesson has already ended as Fail by then.
  assert.equal(ticked.scenarioMode, activeSeconds <= 120 ? 'RUNNING' : 'COMPLETE', `${activeSeconds}: just before the release`)

  const released = send(ticked, trainee, { command: 'DISPATCH', trainId: '304', type: 'SCADA_TRAIN_COMMAND' }, releaseAt).session
  const result = tickSessionClock(released, releaseAt + 2000).runLedger.outcome?.result

  assert.equal(result, expected, `released at ${activeSeconds} s of run time`)
}

// Launch and Withdrawal: Monitor 03 trip actions earn no lesson credit there either.
for (const kind of ['TRAIN_LAUNCH', 'TRAIN_WITHDRAWAL'] as const) {
  const t0 = Date.UTC(2026, 11, 17, 3, 0, 0)
  const base = createInitialSession()
  const loaded = ok(base, trainer, {
    duration: '06:00',
    incident: 'AM peak',
    kind,
    timetableName: base.timetableName,
    trainingMode: 'ASSESSMENT',
    type: 'LOAD_SCENARIO',
  }, t0)
  const started = ok(loaded, trainer, { type: 'START_SCENARIO' }, t0)
  const row = started.timetableRows[0]
  let current = started

  for (const action of ['Creation of additional trips', 'Service restoration', 'Trip modification'] as const) {
    current = send(current, trainee, { action, sched: row.sched, trainId: row.train, type: 'TIMETABLE_TRIP_ACTION' }, t0 + 2000).session
  }

  assert.deepEqual(current.scenarioTasks, started.scenarioTasks, `${kind}: no flags from Monitor 03`)
  assert.deepEqual(current.runLedger.steps, started.runLedger.steps, `${kind}: no steps from Monitor 03`)
}

console.log('doorFaultCredit tests passed')
