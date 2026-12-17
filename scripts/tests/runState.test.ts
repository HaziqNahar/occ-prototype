import assert from 'node:assert/strict'
import { applySessionCommand, tickSessionClock } from '../../src/session-commands/applySessionCommand'
import {
  NOT_STARTED_TRAINEE_REASON,
  PAUSED_TRAINEE_REASON,
  RUN_ENDED_REASON,
} from '../../src/session-commands/runGuards'
import { canTransitionRun, getRunPhaseFields } from '../../src/session-commands/runState'
import type { SessionActor, SessionCommand } from '../../src/session-commands/types'
import { createInitialSession } from '../../src/sessionState'
import { getTimetableClockSeconds } from '../../src/timetableClockState'
import type { OccSessionState, ScenarioMode } from '../../src/types'
import { completeRun, hms, startRun, tickTo } from './support/lesson'

// The run's phase (design B.1): one writer, transitionRun; every other
// command leaves phase, timings, clock and result alone.

const trainer: SessionActor = { name: 'Trainer', role: 'trainer' }
const trainee: SessionActor = { name: 'Alex Tan', role: 'trainee' }
const now = Date.UTC(2030, 0, 1, 2, 0, 0)

// The transition table.
{
  const table: Record<ScenarioMode, Record<'START' | 'PAUSE' | 'RESUME' | 'END' | 'LOAD' | 'STOP', boolean>> = {
    COMPLETE: { END: false, LOAD: true, PAUSE: false, RESUME: false, START: false, STOP: true },
    IDLE: { END: false, LOAD: true, PAUSE: false, RESUME: false, START: false, STOP: true },
    PAUSED: { END: true, LOAD: true, PAUSE: false, RESUME: true, START: false, STOP: true },
    READY: { END: false, LOAD: true, PAUSE: false, RESUME: false, START: true, STOP: true },
    RUNNING: { END: true, LOAD: true, PAUSE: true, RESUME: false, START: false, STOP: true },
  }

  for (const [phase, row] of Object.entries(table)) {
    for (const [type, allowed] of Object.entries(row)) {
      assert.equal(canTransitionRun({ scenarioMode: phase as ScenarioMode }, type as keyof typeof row), allowed, `${type} from ${phase}`)
    }
  }
}

const doorFault = () => applySessionCommand(createInitialSession(), {
  duration: '15:00',
  incident: 'Door fault',
  kind: 'DOOR_FAULT',
  timetableName: 'NEL_OTES_Weekday_03',
  trainingMode: 'PRACTICE',
  type: 'LOAD_SCENARIO',
}, { actor: trainer, now }).session
const pause = (session: OccSessionState, at = now) => applySessionCommand(session, { state: 'PAUSE', type: 'SET_SCENARIO_STATE' }, { actor: trainer, now: at }).session
const lesson = () => applySessionCommand(createInitialSession(), {
  duration: '15:00',
  incident: 'AM peak',
  kind: 'TRAIN_LAUNCH',
  timetableName: 'NEL_OTES_Weekday_03',
  trainingMode: 'PRACTICE',
  type: 'LOAD_SCENARIO',
}, { actor: trainer }).session

// Every command that is not a run control, by trainer and trainee, in every
// phase: phase, timings, clock and result stay as they were.
{
  const ready = doorFault()
  const running = applySessionCommand(ready, { type: 'START_SCENARIO' }, { actor: trainer, now }).session
  const paused = pause(running, now + 5000)
  const failed = tickTo(startRun(lesson()), hms(7, 7))
  const completed = completeRun(startRun(lesson()))
  const trainId = running.activeScenario.targetTrainId ?? '317'
  const commands: SessionCommand[] = [
    { page: 'information', trainId, type: 'SELECT_TRAIN', view: 'inspector' },
    { trainId, type: 'OPEN_TRAIN_VIEW', view: 'itama' as never },
    { trainId, type: 'ITAMA_ACK' },
    { command: 'Mainline Service', trainId, type: 'TRAIN_READINESS' },
    { command: 'CLOSE' as never, trainId, type: 'TRAIN_DOOR_COMMAND' },
    { detail: 'Hold', trainId, type: 'TRAIN_HOLD' },
    { routeLabel: 'R655_617', set: true, signalLabel: 'S655', type: 'SIGNAL_ROUTE' },
    { mode: 'OCCM', panelCode: 'SKG', type: 'SET_ROUTE_MODE' },
    { trainId, type: 'TRAIN_DEPARTURE' },
    { text: 'Hello', tone: 'info', type: 'SHOW_NOTICE' },
    { direction: 'NB', station: 'SKG', type: 'SET_TIMETABLE_VIEW' },
    { aid: 'LOCATE', type: 'USE_TRAINING_AID' },
    { rowKeys: [], type: 'ACK_ALARMS' },
    { enabled: false, type: 'SET_TRAINING_AIDS' },
    { patch: { trains: [{ id: trainId, x: 10 }] }, type: 'SIM_UPDATE' },
  ]

  for (const [name, session] of Object.entries({ completed, failed, paused, ready, running })) {
    for (const command of commands) {
      for (const actor of [trainer, trainee]) {
        const after = applySessionCommand(session, command, { actor, now: now + 60_000 }).session

        assert.deepEqual(getRunPhaseFields(after), getRunPhaseFields(session), `${command.type} by the ${actor.role} in ${name}`)
      }
    }
  }
}

// Door Fault at READY: no alarm, the train not faulted. Start raises it.
{
  const ready = doorFault()
  const before = createInitialSession()
  const trainId = ready.activeScenario.targetTrainId

  assert.equal(ready.alarmSummaryRows.length, before.alarmSummaryRows.length, 'no alarm at Load')
  assert.equal(ready.trains.find((train) => train.id === trainId)?.doorFailureState ?? undefined, before.trains.find((train) => train.id === trainId)?.doorFailureState ?? undefined)
  assert.equal(applySessionCommand(ready, { page: 'information', trainId: trainId ?? '317', type: 'SELECT_TRAIN', view: 'inspector' }, { actor: trainee }).reason, NOT_STARTED_TRAINEE_REASON)

  const running = applySessionCommand(ready, { type: 'START_SCENARIO' }, { actor: trainer, now }).session

  assert.ok(running.alarmSummaryRows.length > ready.alarmSummaryRows.length, 'Start raises the alarm')
}

// Paused: a trainee's command is refused with the reason, the run stays
// paused, the clock held, and it is not a wrong action.
{
  const running = applySessionCommand(doorFault(), { type: 'START_SCENARIO' }, { actor: trainer, now }).session
  const paused = pause(running, now + 10_000)
  const trainId = running.activeScenario.targetTrainId ?? '317'
  const refused = applySessionCommand(paused, { page: 'information', trainId, type: 'SELECT_TRAIN', view: 'inspector' }, { actor: trainee, now: now + 20_000 })

  assert.equal(refused.accepted, false)
  assert.equal(refused.reason, PAUSED_TRAINEE_REASON)
  assert.equal(refused.session, paused, 'nothing changes')
  assert.equal(paused.scenarioMode, 'PAUSED')
  assert.equal(paused.timetableClock.mode, 'HELD')
  assert.equal(paused.runLedger.refusals.length, 0)

  // Held: the clock reads the same however long the pause, and a tick changes nothing.
  const reading = getTimetableClockSeconds(paused.timetableClock, now + 10_000)

  assert.equal(getTimetableClockSeconds(paused.timetableClock, now + 600_000), reading)
  assert.equal(getTimetableClockSeconds(tickSessionClock(paused, now + 600_000).timetableClock, now + 600_000), reading)
  assert.equal(reading, 10 * 3600 + 10)

  // The console's Pause: one Live-feed row, no alarm row.
  const liveRows = paused.evidenceLog.filter((row) => !running.evidenceLog.includes(row))

  assert.equal(liveRows.length, 1)
  assert.equal(liveRows[0].kind, 'run-control')
  assert.equal(paused.alarmSummaryRows.length, running.alarmSummaryRows.length)
  assert.equal(paused.eventRows.length, running.eventRows.length)

  // Resume runs on from the held reading.
  const resumed = applySessionCommand(paused, { state: 'RESUME', type: 'SET_SCENARIO_STATE' }, { actor: trainer, now: now + 600_000 }).session

  assert.equal(resumed.scenarioMode, 'RUNNING')
  assert.equal(getTimetableClockSeconds(resumed.timetableClock, now + 605_000), reading + 5)
  assert.equal(resumed.alarmSummaryRows.length, running.alarmSummaryRows.length)
}

// After a Fail and after Complete: run controls and trainee commands are
// refused, the result stays, and 500 more commands change nothing.
{
  const failed = tickTo(startRun(lesson()), hms(7, 7))
  const completed = completeRun(startRun(lesson()))

  for (const [name, ended] of Object.entries({ completed, failed })) {
    assert.equal(ended.scenarioMode, 'COMPLETE', name)
    assert.equal(ended.sessionMeta.lifecycle, 'COMPLETE', name)

    for (const command of [
      { state: 'PAUSE', type: 'SET_SCENARIO_STATE' },
      { state: 'RESUME', type: 'SET_SCENARIO_STATE' },
      { state: 'COMPLETE', type: 'SET_SCENARIO_STATE' },
      { label: 'Call', taskId: 'launch-open-inspector-313', type: 'CONFIRM_TASK' },
    ] as SessionCommand[]) {
      assert.equal(applySessionCommand(ended, command, { actor: trainer }).accepted, false, `${name}: ${JSON.stringify(command)}`)
    }

    let session = ended

    for (let index = 0; index < 500; index += 1) {
      const result = applySessionCommand(session, { page: 'information', trainId: '313', type: 'SELECT_TRAIN', view: 'inspector' }, { actor: trainee })

      assert.equal(result.reason, RUN_ENDED_REASON)
      session = result.session
    }

    assert.equal(session, ended, `${name}: nothing more is recorded`)
    assert.equal(session.runLedger.outcome?.result, ended.runLedger.outcome?.result)
  }

  assert.equal(failed.runLedger.outcome?.result, 'FAIL')
}
