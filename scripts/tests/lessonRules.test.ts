import assert from 'node:assert/strict'
import { setLessonStartTrafficForTests } from '../../src/session-commands/trainerCommands'

// Server-only lesson runs: no Line Map moves timetable traffic, so lessons load onto an empty line.
setLessonStartTrafficForTests(false)
import { getMonitorLockState } from '../../src/monitorLock'
import { getFailReason } from '../../src/scenarioReport'
import { applySessionCommand, tickSessionClock } from '../../src/session-commands/applySessionCommand'
import type { SessionActor, SessionCommand } from '../../src/session-commands/types'
import { createInitialSession } from '../../src/sessionState'
import { getTimetableClockSeconds } from '../../src/timetableClockState'
import { DOOR_FAULT_AWAY_SECONDS, DOOR_FAULT_FAIL_TEXT } from '../../src/training-scenarios/doorFaultLesson'
import { getLaunchLessonTrain } from '../../src/training-scenarios/launchLesson'
import { formatLessonTime } from '../../src/training-scenarios/launchLessonTrains'
import { recordLessonStop } from '../../src/training-scenarios/lessonScoring'
import { getLiveTrainerPopups, TRAINER_POPUP_SECONDS } from '../../src/training-scenarios/trainerPopups'
import {
  applyTrainingScenarioRuntimeEvent,
  createTrainingScenarioStartSession,
  scoreTrainingScenario,
} from '../../src/trainingScenarios'
import { setWrongCommandChecksForTests } from '../../src/training-scenarios/wrongCommand'
import type { OccSessionState } from '../../src/types'
import { atLessonTime, depart, finish, hms, runMove, skgHandoverPatch, startRun, tickTo } from './support/lesson'

// The lesson rules (client, 15 Dec): the launch Fail line, the give-back to Auto
// after each launch train, the trainer's notices, the lesson ending by itself
// on a Pass, and the Train Door Fault's two minutes. Pass or Fail only.

const trainer: SessionActor = { name: 'Trainer', role: 'trainer' }
const trainee: SessionActor = { id: 'alex.tan@trainee.local', name: 'Alex Tan', role: 'trainee' }

function apply(session: OccSessionState, actor: SessionActor, command: SessionCommand) {
  const result = applySessionCommand(session, command, { actor })

  assert.equal(result.accepted, true, `${command.type}: ${result.reason}`)
  return result.session
}

const done = (session: OccSessionState) => scoreTrainingScenario(session).taskResults.filter((task) => task.complete).map((task) => task.id)
const isDone = (session: OccSessionState, taskId: string) => done(session).includes(taskId)
const stopSeconds = (session: OccSessionState, trainId: string) => session.runLedger.lessonStops?.[trainId]

function loadLesson(kind: 'TRAIN_LAUNCH' | 'TRAIN_WITHDRAWAL') {
  const loaded = apply(createInitialSession(), trainer, {
    duration: '06:00',
    incident: 'AM peak',
    kind,
    timetableName: createInitialSession().timetableName,
    trainingMode: 'PRACTICE',
    type: 'LOAD_SCENARIO',
  })

  return startRun(loaded)
}

// Steps 1-9 of a launch train (the commands the trainee gives before the departure).
function prepareLaunchTrain(session: OccSessionState, trainId: string) {
  const scheduleNumber = getLaunchLessonTrain(session, trainId)!.scheduleNumber
  const commands: SessionCommand[] = [
    { trainId, type: 'SELECT_TRAIN', view: 'timetable' },
    { page: 'information', trainId, type: 'SELECT_TRAIN', view: 'inspector' },
    { command: 'MAINLINE SERVICE', trainId, type: 'TRAIN_READINESS' },
    { scheduleNumber, trainId, trainNumber: trainId, type: 'PTI_INITIALISATION' },
    { mode: 'OCCM', panelCode: 'SKG', type: 'SET_ROUTE_MODE' },
    { fleet: false, routeLabel: 'Route R613_617', signalLabel: 'S613', type: 'SIGNAL_ROUTE_FLEET' },
    { routeLabel: 'Route R613_617', set: false, signalLabel: 'S613', type: 'SIGNAL_ROUTE' },
    { routeLabel: 'Route R655_617', set: true, signalLabel: 'S655', type: 'SIGNAL_ROUTE' },
    { direction: 'right', platformSiding: 'SKGN', station: 'SKG', trainId, type: 'ARRIVAL_DESTINATION' },
  ]

  return commands.reduce((current, command) => apply(current, trainee, command), session)
}

// The departure at lesson time `seconds` and the server's move to SKG NB
// (12.5 s later): the session once the train has stopped and SKG is back in Auto.
function launchTrain(session: OccSessionState, trainId: string, seconds: number) {
  const prepared = prepareLaunchTrain(session, trainId)
  const now = atLessonTime(prepared, seconds)
  const departure = depart(prepared, trainee, trainId, now)

  assert.equal(departure.accepted, true, departure.accepted ? '' : departure.reason)
  assert.equal(isDone(departure.session, `launch-issue-times-${trainId}`), true)

  const stopped = runMove(departure.session, trainId, now).session

  // The last train in ends the lesson. Otherwise it is handed over: the Line
  // Map's timetable traffic moves it on, which frees SKG NB for the next train.
  if (stopped.scenarioMode !== 'RUNNING') {
    return stopped
  }

  return apply(stopped, trainee, { patch: skgHandoverPatch(stopped, trainId), type: 'SIM_UPDATE' })
}

// Every train in time: the lesson passes by itself. 313's line is 07:03:25.
{
  let session = tickTo(loadLesson('TRAIN_LAUNCH'), hms(7, 1))

  session = launchTrain(session, '313', hms(7, 3, 0))
  assert.equal(formatLessonTime(stopSeconds(session, '313')!), '07:03:12')
  assert.equal(session.scenarioMode, 'RUNNING', 'not over until the last train')
  session = tickTo(session, hms(7, 4, 46))
  session = launchTrain(session, '316', hms(7, 6, 50))
  session = tickTo(session, hms(7, 8, 32))
  session = launchTrain(session, '319', hms(7, 10, 30))

  assert.equal(session.scenarioMode, 'COMPLETE', 'ended by itself once 319 stopped at SKG NB')
  assert.equal(session.runLedger.outcome?.result, 'PASS')
  assert.equal(session.runLedger.outcome?.reason, 'COMPLETED')
  assert.equal(session.scenarioNotice.text, 'Lesson ended: Pass.')
  assert.equal(getFailReason(session, 'PASS'), undefined)
  assert.equal(scoreTrainingScenario(session).result, 'PASS')
  assert.equal('score' in scoreTrainingScenario(session), false, 'no score')
  assert.deepEqual(getMonitorLockState(session, false), { kind: 'ENDED', result: 'PASS', text: 'Lesson ended: Pass.' })
}

// The Fail line, one second before, at and after 07:03:25 (313 not at SKG NB):
// exactly at the line is on time.
{
  const session = tickTo(loadLesson('TRAIN_LAUNCH'), hms(7, 1))
  const failed = tickTo(session, hms(7, 3, 26))

  assert.equal(tickTo(session, hms(7, 3, 24)).scenarioMode, 'RUNNING', 'one second before')
  assert.equal(tickTo(session, hms(7, 3, 25)).scenarioMode, 'RUNNING', 'at the line: on time')
  assert.equal(failed.scenarioMode, 'COMPLETE', 'one second after')
  assert.equal(failed.runLedger.outcome?.result, 'FAIL')
  assert.equal(failed.runLedger.outcome?.reason, 'DEADLINE_MISSED')
  assert.equal(failed.runLedger.outcome?.text, '313 late: 314 held')
  assert.equal(formatLessonTime(getTimetableClockSeconds(failed.timetableClock, 0)), '07:03:25', 'the clock holds at the line')
  assert.equal(failed.scenarioNotice.text, 'Lesson ended: Fail. 313 late: 314 held.')
  assert.deepEqual(getMonitorLockState(failed, false), { kind: 'ENDED', result: 'FAIL', text: 'Lesson ended: Fail. 313 late: 314 held.' })
}

// A train that stops at SKG NB exactly on the line is on time; one second
// later it has failed the lesson.
{
  const started = tickTo(loadLesson('TRAIN_LAUNCH'), hms(7, 1))
  const onTime = tickTo(recordLessonStop(started, '313', hms(7, 3, 25)), hms(7, 3, 26))
  const late = tickTo(recordLessonStop(started, '313', hms(7, 3, 26)), hms(7, 3, 27))

  assert.equal(onTime.scenarioMode, 'RUNNING', 'stopped on the line')
  assert.equal(late.scenarioMode, 'COMPLETE', 'stopped a second after the line')
  assert.equal(late.runLedger.outcome?.text, '313 late: 314 held')
}

// The give-back: after each launch train stops at SKG NB the system sets and
// fleets R613_617 and puts SKG back to Auto; the next train's SKG steps wait for it.
{
  const prepared = prepareLaunchTrain(tickTo(loadLesson('TRAIN_LAUNCH'), hms(7, 1)), '313')

  assert.equal(prepared.routeControlModes?.SKG, 'OCCM')
  assert.equal(prepared.routeFleetStatuses?.['Route R613_617'], 'Not Fleet')

  const now = atLessonTime(prepared, hms(7, 2))
  const departure = depart(prepared, trainee, '313', now)

  assert.equal(departure.accepted, true)

  // 313 has left RT1 but is still on its way: 316's SKG steps do not complete
  // yet. (This block is about the give-back, not the SOP order.)
  setWrongCommandChecksForTests(false)
  let session = apply(departure.session, trainee, { mode: 'OCCM', panelCode: 'SKG', type: 'SET_ROUTE_MODE' })

  assert.equal(isDone(session, 'launch-routing-skg-316'), false, 'waits for the give-back')

  // 313 stops: SKG in Auto again, R613_617 set and fleeted, one notice for the trainer.
  session = runMove(session, '313', now).session
  assert.equal(session.routeControlModes?.SKG, 'OCCA')
  assert.equal(session.routeFleetStatuses?.['Route R613_617'], 'Fleet')
  assert.equal(session.trainerPopups?.at(-1)?.text, 'SKG back in Auto, S613–S617 set. (In real operation the controller does this.)')
  assert.equal(session.trainerPopups?.filter((popup) => popup.text.startsWith('SKG back in Auto')).length, 1)
  assert.equal(isDone(session, 'launch-route-normalised-313'), true)
  assert.equal(isDone(session, 'launch-routing-skg-316'), false)

  // After the give-back 316's SKG Manual, UNFLEET and UNSET count.
  session = apply(session, trainee, { mode: 'OCCM', panelCode: 'SKG', type: 'SET_ROUTE_MODE' })
  session = apply(session, trainee, { fleet: false, routeLabel: 'Route R613_617', signalLabel: 'S613', type: 'SIGNAL_ROUTE_FLEET' })
  session = apply(session, trainee, { routeLabel: 'Route R613_617', set: false, signalLabel: 'S613', type: 'SIGNAL_ROUTE' })
  assert.deepEqual(
    ['launch-routing-skg-316', 'launch-unfleet-r613-316', 'launch-unset-r613-316'].map((id) => isDone(session, id)),
    [true, true, true],
  )
  setWrongCommandChecksForTests(true)
}

// The trainer's notices: stamped by the server, live for 10 seconds. Only the
// trainer's console renders them (TrainerPopups.tsx).
{
  setWrongCommandChecksForTests(false)

  const started = tickTo(loadLesson('TRAIN_LAUNCH'), hms(7, 1))
  const withMode = apply(started, trainee, { mode: 'OCCM', panelCode: 'SKG', type: 'SET_ROUTE_MODE' })
  const popup = withMode.trainerPopups!.at(-1)!

  assert.equal(popup.text, 'SKG in Manual (OCCM). Trains still run through.')
  assert.equal(typeof popup.at, 'number', 'stamped')
  assert.deepEqual(getLiveTrainerPopups(withMode, popup.at! + 1000).map((item) => item.text), [popup.text])
  assert.equal(getLiveTrainerPopups(withMode, popup.at! + TRAINER_POPUP_SECONDS * 1000 - 1).length, 1)
  assert.equal(getLiveTrainerPopups(withMode, popup.at! + TRAINER_POPUP_SECONDS * 1000).length, 0, 'gone after 10 seconds')
  assert.equal(getLiveTrainerPopups({ trainerPopups: [{ id: 'x', text: 'not stamped' }] }, 0).length, 0)
  assert.equal(TRAINER_POPUP_SECONDS, 10)

  // Auto again is no notice; a door fault is not a timed lesson.
  assert.equal(apply(withMode, trainee, { mode: 'OCCA', panelCode: 'SKG', type: 'SET_ROUTE_MODE' }).trainerPopups?.length, 1)
  assert.equal(
    apply(createTrainingScenarioStartSession(createInitialSession(), 'DOOR_FAULT'), trainee, { mode: 'OCCM', panelCode: 'SKG', type: 'SET_ROUTE_MODE' }).trainerPopups,
    undefined,
  )

  // A withdrawal lesson's PGC says the same of PGC.
  assert.equal(
    apply(tickTo(loadLesson('TRAIN_WITHDRAWAL'), hms(9, 0, 1)), trainee, { mode: 'OCCM', panelCode: 'PGC', type: 'SET_ROUTE_MODE' }).trainerPopups?.at(-1)?.text,
    'PGC in Manual (OCCM). Trains still run through.',
  )
  setWrongCommandChecksForTests(true)
}

// Train Door Fault: two minutes from the alarm. Away in 120 seconds or less
// passes by itself; not away after 120 seconds fails at that moment. A pause
// stops the two minutes.
{
  const doorFault = createTrainingScenarioStartSession(createInitialSession(), 'DOOR_FAULT')
  const startedAt = Date.parse(doorFault.sessionMeta.startedAt!)
  const at = (seconds: number) => startedAt + seconds * 1000

  assert.equal(DOOR_FAULT_AWAY_SECONDS, 120)
  assert.equal(doorFault.activeScenario.id, 'door-fault')
  assert.ok(doorFault.alarmSummaryRows.some((row) => row.scenarioAlarm), 'the alarm appears at Start')

  // 1:59 and 2:00: still running. 2:01: Fail, with its reason.
  assert.equal(tickSessionClock(doorFault, at(119)).scenarioMode, 'RUNNING')
  assert.equal(tickSessionClock(doorFault, at(120)).scenarioMode, 'RUNNING', 'at 120 seconds')

  const failed = tickSessionClock(doorFault, at(121))

  assert.equal(failed.scenarioMode, 'COMPLETE')
  assert.equal(failed.runLedger.outcome?.result, 'FAIL')
  assert.equal(failed.runLedger.outcome?.text, 'Train not away within 2 minutes')
  assert.equal(DOOR_FAULT_FAIL_TEXT, 'Train not away within 2 minutes')
  assert.equal(scoreTrainingScenario(failed).result, 'FAIL')
  assert.deepEqual(getMonitorLockState(failed, false), { kind: 'ENDED', result: 'FAIL', text: 'Lesson ended: Fail. Train not away within 2 minutes.' })
  assert.ok(failed.evidenceLog.some((row) => row.source === 'Lesson timing' && row.action === 'Train not away within 2 minutes'))

  // The train released (Authorize movement) at lesson second `seconds`.
  const release = (session: OccSessionState, seconds: number) => {
    let current = session

    for (const event of [
      { source: 'Monitor 02 Line Map', trainId: '317', type: 'TRAIN_SELECTED' },
      { source: 'Monitor 01 Alarms', trainId: '317', type: 'ALARM_ACKNOWLEDGED' },
      { commandLabel: 'Confirm Closed/Locked', source: 'Monitor 02 Line Map', summaryStatus: 'CLOSED/LOCKED', trainId: '317', type: 'DOOR_COMMAND_CONFIRMED' },
      { routeLabel: 'Line Map route command', source: 'Monitor 02 Line Map', trainId: '317', type: 'ROUTE_SET' },
    ] as const) {
      current = finish(current, applyTrainingScenarioRuntimeEvent(current, event).next, at(seconds - 5))
    }

    return finish(current, applyTrainingScenarioRuntimeEvent(current, {
      commandLabel: 'Authorize Movement',
      source: 'Monitor 02 Line Map',
      summaryStatus: 'AUTHORIZED',
      trainId: '317',
      type: 'DOOR_COMMAND_CONFIRMED',
    }).next, at(seconds))
  }
  const away = release(doorFault, 90)

  assert.equal(away.runLedger.doorFaultDepartedAt, at(90))
  assert.equal(away.scenarioMode, 'RUNNING')

  const passed = tickSessionClock(away, at(91))

  assert.equal(passed.scenarioMode, 'COMPLETE')
  assert.equal(passed.runLedger.outcome?.result, 'PASS')
  assert.equal(passed.scenarioNotice.text, 'Lesson ended: Pass.')
  assert.deepEqual(getMonitorLockState(passed, false), { kind: 'ENDED', result: 'PASS', text: 'Lesson ended: Pass.' })

  // Released at 119 and at 120 seconds (ticked after): in time. At 121: too late.
  assert.equal(tickSessionClock(release(doorFault, 119), at(125)).runLedger.outcome?.result, 'PASS', '119 s')
  assert.equal(tickSessionClock(release(doorFault, 120), at(125)).runLedger.outcome?.result, 'PASS', '120 s')
  assert.equal(tickSessionClock(release(doorFault, 121), at(125)).runLedger.outcome?.result, 'FAIL', '121 s')

  // A pause stops the two minutes: paused for 60 seconds at second 100, the
  // 120 seconds run out at second 180 of the wall clock, not 120.
  const pausedAt = apply(doorFault, trainer, { state: 'PAUSE', type: 'SET_SCENARIO_STATE' })

  assert.equal(pausedAt.scenarioMode, 'PAUSED')
  assert.equal(tickSessionClock(pausedAt, at(500)), pausedAt, 'nothing happens while paused')

  const pausedLater = applySessionCommand(doorFault, { state: 'PAUSE', type: 'SET_SCENARIO_STATE' }, { actor: trainer, now: at(100) }).session
  const resumed = applySessionCommand(pausedLater, { state: 'RESUME', type: 'SET_SCENARIO_STATE' }, { actor: trainer, now: at(160) }).session

  assert.equal(tickSessionClock(resumed, at(160 + 19)).scenarioMode, 'RUNNING', '119 s of run time')
  assert.equal(tickSessionClock(resumed, at(160 + 20)).scenarioMode, 'RUNNING', '120 s of run time')
  assert.equal(tickSessionClock(resumed, at(160 + 21)).scenarioMode, 'COMPLETE', '121 s of run time')
}

console.log('lessonRules tests passed')

setLessonStartTrafficForTests(true)
