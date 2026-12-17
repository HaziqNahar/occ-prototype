import assert from 'node:assert/strict'
import { setLessonStartTrafficForTests } from '../../src/session-commands/trainerCommands'

// Server-only lesson runs: no Line Map moves timetable traffic, so lessons load onto an empty line.
setLessonStartTrafficForTests(false)
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { OccDatabase } from '../../server/database'
import { SessionStore } from '../../server/sessionStore'
import { areScenarioTrainSaloonDoorsOpen } from '../../src/components/train-control/scenarioTrainDisplay'
import { getSignalRouteSetLabels } from '../../src/screens/line-map/signalRouteState'
import { applySessionCommand, tickSessionClock } from '../../src/session-commands/applySessionCommand'
import { holdSessionAfterServerStop } from '../../src/session-commands/serverRestart'
import type { SessionActor, SessionCommand } from '../../src/session-commands/types'
import { serverNowMs } from '../../src/serverTime'
import { createInitialSession } from '../../src/sessionState'
import { getTimetableClockSeconds } from '../../src/timetableClockState'
import { getCoachDeadline, getCoachState } from '../../src/training-scenarios/hints'
import { formatLessonTime, LESSON_TIMETABLE } from '../../src/training-scenarios/launchLessonTrains'
import { getCurrentLessonTrainId } from '../../src/training-scenarios/lessons'
import { formatLessonDeadline, getLessonStatus, isTimedLesson } from '../../src/training-scenarios/timedLesson'
import { getServerControlledTrainIds } from '../../src/training-scenarios/trainMovement'
import { getPgcArrivals, getWithdrawalLesson } from '../../src/training-scenarios/withdrawalLessonTrains'
import { getPendingTrainingScenarioMessage, getTrainingScenarioDefinition, scoreTrainingScenario } from '../../src/trainingScenarios'
import type { OccSessionState } from '../../src/types'
import { startBackend, stopBackend, testTrainer } from './support/backend'
import { atLessonTime, depart, hms, runMove, startRun, tickTo } from './support/lesson'
import { setLineMapLostChecksForTests } from '../../src/session-commands/lineMapLost'
import { setWrongCommandChecksForTests } from '../../src/training-scenarios/wrongCommand'

// This test runs a lesson's commands in any order: the wrong-command rule is off.
setWrongCommandChecksForTests(false)
setLineMapLostChecksForTests(false)

// The timed withdrawal lessons (training-scenarios/withdrawalLesson.ts): the
// trains, their deadlines, Load → Start, a train at PGC NB at its timetable
// arrival, one train at the platform at a time, Fail on a missed deadline,
// early withdrawal, the once-only steps, Pause and a server restart.

const trainer: SessionActor = { name: 'Trainer', role: 'trainer' }
const trainee: SessionActor = { id: 'alex.tan', name: 'Alex Tan', role: 'trainee' }
const PGC_NB = 'rail-1109'
// Done once, for the first train (Haziq, 11 Dec).
const once = ['withdrawal-routing-pgc', 'withdrawal-routing-skg', 'withdrawal-unfleet-r608', 'withdrawal-unset-r608']

function apply(session: OccSessionState, actor: SessionActor, command: SessionCommand) {
  const result = applySessionCommand(session, command, { actor })

  assert.equal(result.accepted, true, `${command.type}: ${result.reason}`)
  return result.session
}

function loadLesson(incident: 'AM peak' | 'PM peak', trainingMode: 'ASSESSMENT' | 'PRACTICE' = 'PRACTICE') {
  const session = createInitialSession()

  return apply(session, trainer, {
    duration: '15:00',
    incident,
    kind: 'TRAIN_WITHDRAWAL',
    timetableName: session.timetableName,
    trainingMode,
    type: 'LOAD_SCENARIO',
  })
}

const train = (session: OccSessionState, trainId: string) => session.trains.find((item) => item.id === trainId)
const isDone = (session: OccSessionState, taskId: string) => (
  scoreTrainingScenario(session).taskResults.find((task) => task.id === taskId)?.complete === true
)
const timingRow = (session: OccSessionState) => session.evidenceLog.find((item) => item.source === 'Lesson timing')

// One train's Withdrawal steps 1-15 (steps 6, 8, 9, 10 only for the first
// train), the departure at lesson time `seconds`. Returns the session once the
// train has departed PGC NB (its deadline step), and the instant reached.
function withdrawTrain(session: OccSessionState, trainId: string, seconds: number, { first = false } = {}) {
  assert.equal(isDone(session, `withdrawal-arrived-pgc-${trainId}`), true, `${trainId}: step 1, at PGC NB`)
  session = apply(session, trainee, { command: 'MAINLINE OFF SERVICE', trainId, type: 'TRAIN_READINESS' }) // 2
  assert.equal(isDone(session, `withdrawal-doors-closed-${trainId}`), true, 'step 3 by itself')
  session = apply(session, trainee, { step: 'not-authorised-preparation', trainId, type: 'ITAMA_CONFIRM' })
  session = apply(session, trainee, { step: 'not-authorised', trainId, type: 'ITAMA_CONFIRM' }) // 4

  const message = getPendingTrainingScenarioMessage(session)

  assert.equal(message?.id, `withdrawal-cso-train-clear-${trainId}`)
  assert.equal(message?.trainId, trainId)
  session = apply(session, trainee, { messageId: message!.id, type: 'SCENARIO_MESSAGE_ACK' }) // 5

  if (first) {
    session = apply(session, trainee, { mode: 'OCCM', panelCode: 'PGC', type: 'SET_ROUTE_MODE' }) // 6
  }

  session = apply(session, trainee, { routeLabel: 'Route R1104_704', set: true, signalLabel: 'S1104', type: 'SIGNAL_ROUTE' }) // 7

  if (first) {
    session = apply(session, trainee, { mode: 'OCCM', panelCode: 'SKG', type: 'SET_ROUTE_MODE' }) // 8
    session = apply(session, trainee, { fleet: false, routeLabel: 'Route R608_600', signalLabel: 'S608', type: 'SIGNAL_ROUTE_FLEET' }) // 9
    session = apply(session, trainee, { routeLabel: 'Route R608_600', set: false, signalLabel: 'S608', type: 'SIGNAL_ROUTE' }) // 10
  }

  session = apply(session, trainee, { routeLabel: 'Route R608_803', set: true, signalLabel: 'S608', type: 'SIGNAL_ROUTE' }) // 11
  session = apply(session, trainee, { step: 'authorised-preparation', trainId, type: 'ITAMA_CONFIRM' })
  session = apply(session, trainee, { step: 'authorised', trainId, type: 'ITAMA_CONFIRM' }) // 12
  session = apply(session, trainee, { direction: 'left', platformSiding: 'RT2D', station: 'NED', trainId, type: 'ARRIVAL_DESTINATION' })

  const now = atLessonTime(session, seconds)
  const departure = depart(session, trainee, trainId, now) // 13

  assert.equal(departure.accepted, true, departure.reason)
  assert.equal(isDone(departure.session, `withdrawal-issue-times-${trainId}`), true)
  assert.equal(isDone(departure.session, `withdrawal-action-needed-no-${trainId}`), true, 'step 14 by itself')

  return runMove(departure.session, trainId, now, (current) => isDone(current, `withdrawal-departs-depot-${trainId}`)) // 15
}

// The same, and the train run on into the depot (the server's ticks).
function withdrawToDepot(session: OccSessionState, trainId: string, seconds: number, options: { first?: boolean } = {}) {
  const move = withdrawTrain(session, trainId, seconds, options)

  return runMove(move.session, trainId, move.now).session
}

// The timetable keeps running through the Manual (OCCM) steps in the timed
// lessons, launch and withdrawal (App.tsx's isTimedLesson), not in the others.
{
  const idle = createInitialSession()

  assert.equal(isTimedLesson(loadLesson('AM peak')), true, 'AM withdrawal')
  assert.equal(isTimedLesson(loadLesson('PM peak')), true, 'PM withdrawal')
  assert.equal(isTimedLesson({ activeScenario: { ...idle.activeScenario, id: 'unscheduled-withdrawal' } }), false)
  assert.equal(isTimedLesson(idle), false)
}

// The trains: the first four withdrawals from PGC NB from the start time; each
// arrives at PGC NB at its timetable arrival there and must leave before the
// next train, of any service, arrives (the Fail line).
{
  const am = getWithdrawalLesson('train-withdrawal')!
  const pm = getWithdrawalLesson('train-withdrawal-pm')!

  assert.deepEqual(getPgcArrivals().filter((arrival) => arrival.seconds >= hms(9, 0)).slice(0, 3).map((arrival) => [formatLessonTime(arrival.seconds), arrival.trainId]), [
    ['09:00:01', '336'], ['09:04:01', '338'], ['09:07:47', '341'],
  ])
  const table = (trains: typeof am.trains) => trains.map((item) => [
    item.trainId,
    formatLessonTime(item.arrivalSeconds),
    formatLessonTime(item.seconds),
    item.deadlineTrainId,
    formatLessonTime(item.deadlineSeconds),
  ])

  assert.equal(am.title, 'Train withdrawal – AM peak')
  assert.equal(formatLessonTime(am.startSeconds), '09:00:00')
  assert.deepEqual(table(am.trains), [
    ['336', '09:00:01', '09:02:14', '338', '09:04:01'],
    ['338', '09:04:01', '09:06:07', '341', '09:07:47'],
    ['341', '09:07:47', '09:09:53', '343', '09:11:33'],
    ['343', '09:11:33', '09:13:38', '346', '09:15:17'],
  ])
  assert.deepEqual(am.trains.map((item) => [item.scheduleNumber, item.arrivalScheduleNumber]), [
    ['2090', '1089'], ['2092', '1091'], ['2094', '1093'], ['2096', '1095'],
  ])

  assert.equal(pm.title, 'Train withdrawal – PM peak')
  assert.equal(formatLessonTime(pm.startSeconds), '21:00:00')
  assert.deepEqual(table(pm.trains), [
    ['350', '20:59:05', '21:01:12', '352', '21:03:25'],
    ['352', '21:03:25', '21:05:32', '355', '21:07:45'],
    ['355', '21:07:45', '21:09:52', '358', '21:12:05'],
    ['358', '21:12:05', '21:14:07', '301', '21:16:15'],
  ])
}

// The steps: SBST's 15 Withdrawal steps for each train, labelled with the
// train; routing at PGC and SKG, UNFLEET and UNSET R608_600 only for the first
// train; no step to choose a train; the trainer's review last.
{
  const { armNotice, tasks, title } = getTrainingScenarioDefinition('train-withdrawal')
  const forTrain = (trainId: string) => tasks.filter((task) => task.trainId === trainId)

  assert.equal(title, 'Train withdrawal – AM peak')
  assert.equal(getTrainingScenarioDefinition('train-withdrawal-pm').title, 'Train withdrawal – PM peak')
  assert.equal(armNotice, 'AM peak from 09:00:00. Withdraw 336, 338, 341, 343 from PGC NB manually to the depot, in timetable order, each before the next train arrives at PGC NB.')
  assert.equal(forTrain('336').length, 15)
  assert.deepEqual(['338', '341', '343'].map((trainId) => forTrain(trainId).length), [11, 11, 11])
  assert.equal(tasks.length, 15 + 11 * 3 + 1)
  once.forEach((stepId) => {
    assert.deepEqual(tasks.filter((task) => task.id.startsWith(stepId)).map((task) => task.id), [`${stepId}-336`], stepId)
  })
  assert.equal(tasks.some((task) => task.id.startsWith('assign-')), false, 'no step to choose the train')
  assert.ok(forTrain('341').every((task) => task.label.startsWith('341 – ')))
  assert.equal(forTrain('338').find((task) => task.id === 'withdrawal-readiness-off-service-338')?.procedure?.after, 'withdrawal-departs-depot-336', 'in timetable order')
  // 32 action steps of 3, and the review's 4.
  assert.equal(tasks.filter((task) => task.weight === 3).length, 32)
  assert.equal(tasks.at(-1)!.id, 'review-withdrawal-outcome')
  assert.equal(tasks.at(-1)!.weight, 4)
  assert.equal(tasks.reduce((total, task) => total + task.weight, 0), 100)
}

// Load: ready, not started. The timetable stops where it is.
{
  const loaded = loadLesson('AM peak')
  const now = serverNowMs()

  assert.equal(loaded.timetableName, LESSON_TIMETABLE)
  assert.equal(loaded.scenarioMode, 'READY')
  assert.equal(loaded.timetableClock.mode, 'HELD')
  assert.equal(loaded.activeScenario.targetTrainId, '336')
  assert.equal(getCoachState(loaded).kind, 'waiting')
  assert.equal(tickSessionClock(loaded, now + 60_000), loaded, 'nothing happens before Start')
  assert.equal(getLessonStatus(loaded, now)?.next, undefined, 'no deadline before Start')
  assert.deepEqual(loaded.routeFleetStatuses, { 'Route R608_600': 'Fleet' }, 'R608_600 set and fleeted for steps 9 and 10')
}

// Start: the timetable jumps to 09:00:00; the lesson trains are the server's
// and wait off the map until their arrival at PGC NB.
{
  const started = startRun(loadLesson('AM peak'))

  assert.equal(started.scenarioMode, 'RUNNING')
  assert.equal(formatLessonTime(getTimetableClockSeconds(started.timetableClock, atLessonTime(started, hms(9, 0)))), '09:00:00')
  assert.deepEqual(['336', '338', '341', '343'].map((trainId) => train(started, trainId)?.lineMapVisible), [false, false, false, false])
  assert.ok(['336', '338', '341', '343'].every((trainId) => getServerControlledTrainIds(started).has(trainId)), 'the timetable leaves them alone')
  assert.equal(formatLessonDeadline(getLessonStatus(started, atLessonTime(started, hms(9, 0, 30)))!.next!), '336 by 09:04:01')
  assert.equal(train(tickTo(started, hms(9, 0)), '336')?.lineMapVisible, false)

  const at0900 = tickTo(started, hms(9, 0, 1))
  const t336 = train(at0900, '336')!

  assert.equal(t336.lineMapVisible, true)
  assert.equal(t336.occupancySegmentId, PGC_NB, 'at PGC NB')
  assert.equal(t336.direction, 'left', 'ends changed: it faces the depot')
  assert.equal(t336.trainNumber, '336')
  assert.equal(t336.scheduleNumber, '1089', 'the trip that brought it in')
  assert.equal(t336.readinessMode, 'MAINLINE_SERVICE')
  assert.equal(areScenarioTrainSaloonDoorsOpen(t336, hms(9, 0, 1)), true, 'doors open')
  assert.equal(isDone(at0900, 'withdrawal-arrived-pgc-336'), true)
  assert.equal(getCurrentLessonTrainId(at0900), '336')

  // The coach's deadline line: Practice with Tips on only.
  assert.equal(getCoachDeadline(at0900, atLessonTime(at0900, hms(9, 1))), '336 by 09:04:01')
  assert.equal(getCoachDeadline({ ...at0900, trainingMode: 'ASSESSMENT' }, atLessonTime(at0900, hms(9, 1))), undefined)

  // PGC NB holds one train: 338's arrival time comes while 336 is still there.
  assert.equal(train(tickTo(at0900, hms(9, 5)), '338')?.lineMapVisible, false, 'not while 336 is at PGC NB')
}

// AM peak, every train withdrawn in time: a PASS. Early withdrawal is allowed
// (336 leaves before its own 09:02:14), the next train appears at its own
// arrival time, and the once-only steps are credited once.
{
  let session = tickTo(startRun(loadLesson('AM peak')), hms(9, 0, 1))
  let move = withdrawTrain(session, '336', hms(9, 1), { first: true })

  session = move.session
  assert.equal(getCurrentLessonTrainId(session), '338')
  assert.equal(session.activeScenario.targetTrainId, '338', 'the coach and console move on to 338')
  assert.equal(train(tickTo(session, hms(9, 4)), '338')?.lineMapVisible, false, 'not before its arrival at 09:04:01')

  // 336 runs on to the depot and leaves the map there.
  session = runMove(session, '336', move.now).session
  assert.equal(train(session, '336')?.lineMapVisible, false, 'in the depot, off the map')
  assert.equal(isDone(session, 'withdrawal-departs-depot-336'), true)
  assert.deepEqual(getSignalRouteSetLabels('S1104', session.lineMap), [], 'R1104_704 normalised for the next train')
  assert.deepEqual(getSignalRouteSetLabels('S608', session.lineMap), [], 'R608_803 normalised for the next train')

  session = tickTo(session, hms(9, 4, 1))
  assert.equal(train(session, '338')?.occupancySegmentId, PGC_NB)

  // The once-only steps again on a later train earn nothing more.
  const doneBefore = scoreTrainingScenario(session).completedTasks

  session = apply(session, trainee, { mode: 'OCCM', panelCode: 'PGC', type: 'SET_ROUTE_MODE' })
  assert.equal(scoreTrainingScenario(session).completedTasks, doneBefore)

  move = withdrawTrain(session, '338', hms(9, 5))
  session = runMove(move.session, '338', move.now).session
  session = tickTo(session, hms(9, 7, 47))
  move = withdrawTrain(session, '341', hms(9, 8, 30))
  session = runMove(move.session, '341', move.now).session
  session = tickTo(session, hms(9, 11, 33))
  assert.equal(session.scenarioMode, 'RUNNING', 'not ended while a train is still to go')
  move = withdrawTrain(session, '343', hms(9, 12))
  session = tickTo(move.session, hms(9, 12, 1))
  // The last train has departed PGC NB (step 15): the lesson passed by itself,
  // no Complete needed, and nothing is given back.
  assert.equal(session.scenarioMode, 'COMPLETE')
  assert.equal(session.runLedger.outcome?.result, 'PASS')
  assert.equal(session.runLedger.outcome?.reason, 'COMPLETED')
  assert.equal(session.routeControlModes?.PGC, 'OCCM', 'PGC stays as the trainee left it')
  assert.deepEqual(
    session.trainerPopups?.map((popup) => popup.text),
    ['PGC in Manual (OCCM). Trains still run through.', 'SKG in Manual (OCCM). Trains still run through.', 'PGC in Manual (OCCM). Trains still run through.'],
    'a notice for each Manual, none for a give-back (the lesson ends at the last departure)',
  )
  assert.equal(session.routeControlModes?.SKG, 'OCCM', 'SKG stays as the trainee left it')
  assert.equal(getLessonStatus(session, serverNowMs())?.next, undefined, 'no deadline left')

  const score = scoreTrainingScenario(session)

  assert.equal(score.completedTasks, 49)
  assert.equal(score.result, 'PASS')
  once.forEach((stepId) => assert.equal(isDone(session, `${stepId}-336`), true))
}

// A missed deadline: the run ends at once with Fail, the same line pattern as
// launch; the clock holds at the deadline and nothing more happens.
{
  const at0900 = tickTo(startRun(loadLesson('AM peak')), hms(9, 0, 1))

  assert.equal(tickTo(at0900, hms(9, 4, 0)).scenarioMode, 'RUNNING')

  const failedAt = atLessonTime(at0900, hms(9, 4, 1))
  const failed = tickSessionClock(at0900, failedAt)

  assert.equal(failed.scenarioMode, 'COMPLETE')
  assert.equal(timingRow(failed)?.action, '336 late: 338 held at PGC NB')
  assert.equal(failed.scenarioNotice.text, 'Lesson ended: Fail. 336 late: 338 held at PGC NB.')
  assert.equal(failed.runLedger.outcome?.text, '336 late: 338 held at PGC NB')
  assert.equal(failed.runLedger.outcome?.result, 'FAIL')
  assert.equal(scoreTrainingScenario(failed).result, 'FAIL')
  assert.equal(formatLessonTime(getTimetableClockSeconds(failed.timetableClock, failedAt + 60_000)), '09:04:01', 'held at the line')
  assert.equal(tickSessionClock(failed, failedAt + 120_000), failed, 'nothing more happens')
  assert.equal(applySessionCommand(failed, { command: 'MAINLINE OFF SERVICE', trainId: '336', type: 'TRAIN_READINESS' }, { actor: trainee }).accepted, false, 'late actions refused')

  // Departed PGC NB in time but the next one missed: 338 before 341 arrives.
  const after336 = withdrawToDepot(at0900, '336', hms(9, 2), { first: true })

  assert.equal(timingRow(tickTo(after336, hms(9, 7, 47)))?.action, '338 late: 341 held at PGC NB')

  // The last train's line is the next arrival at PGC NB, of any service: 346's.
  let session = after336

  session = tickTo(session, hms(9, 4, 1))
  session = withdrawToDepot(session, '338', hms(9, 5))
  session = tickTo(session, hms(9, 7, 47))
  session = withdrawToDepot(session, '341', hms(9, 8, 30))
  session = tickTo(session, hms(9, 11, 33))
  assert.equal(timingRow(tickTo(session, hms(9, 15, 17)))?.action, '343 late: 346 held at PGC NB')
}

// PM peak: 350 is already at PGC NB at 21:00 (it arrived 20:59:05); Fail at
// 352's arrival 21:03:25; the last train's line is 301's arrival 21:16:15.
{
  const started = startRun(loadLesson('PM peak'))

  assert.equal(train(started, '350')?.occupancySegmentId, PGC_NB, 'at PGC NB from the start')
  assert.equal(train(started, '352')?.lineMapVisible, false)
  assert.equal(timingRow(tickTo(started, hms(21, 3, 25)))?.action, '350 late: 352 held at PGC NB')

  let session = withdrawToDepot(started, '350', hms(21, 0, 30), { first: true })

  session = tickTo(session, hms(21, 3, 25))
  session = withdrawToDepot(session, '352', hms(21, 4, 30))
  session = tickTo(session, hms(21, 7, 45))
  session = withdrawToDepot(session, '355', hms(21, 8, 30))
  session = tickTo(session, hms(21, 12, 5))
  assert.equal(train(session, '358')?.occupancySegmentId, PGC_NB)
  assert.equal(timingRow(tickTo(session, hms(21, 16, 15)))?.action, '358 late: 301 held at PGC NB')
}

// Pause holds the lesson clock, its deadlines and the trains; Resume runs on.
{
  let session = tickTo(startRun(loadLesson('AM peak')), hms(9, 0, 1))
  session = withdrawTrain(session, '336', hms(9, 2), { first: true }).session

  const position = train(session, '336')!.occupancySegmentId
  const pausedAt = atLessonTime(session, hms(9, 2, 10))
  const paused = applySessionCommand(session, { state: 'PAUSE', type: 'SET_SCENARIO_STATE' }, { actor: trainer, now: pausedAt }).session

  assert.equal(paused.scenarioMode, 'PAUSED')
  assert.equal(paused.timetableClock.mode, 'HELD')
  assert.equal(tickSessionClock(paused, pausedAt + 15 * 60_000), paused, 'no Fail, no move while paused')
  assert.equal(train(paused, '336')!.occupancySegmentId, position)

  const resumedAt = pausedAt + 15 * 60_000
  const resumed = applySessionCommand(paused, { state: 'RESUME', type: 'SET_SCENARIO_STATE' }, { actor: trainer, now: resumedAt }).session

  assert.equal(formatLessonTime(getTimetableClockSeconds(resumed.timetableClock, resumedAt)), '09:02:10', 'runs on from where it was held')
  assert.notEqual(train(tickSessionClock(resumed, resumedAt + 5000), '336')!.occupancySegmentId, position, 'the train moves on')
}

// A server restart: the lesson comes back Paused, held where it was, no Fail.
{
  const running = tickTo(startRun(loadLesson('AM peak')), hms(9, 0, 1))
  const lastAlive = atLessonTime(running, hms(9, 3))
  const held = holdSessionAfterServerStop(running, lastAlive)

  assert.equal(held.scenarioMode, 'PAUSED')
  assert.equal(held.runPause?.reason, 'SERVER_RESTART')
  assert.equal(formatLessonTime(getTimetableClockSeconds(held.timetableClock, lastAlive + 3_600_000)), '09:03:00')
  assert.equal(held.runLedger.outcome, undefined, 'no Fail')
  assert.equal(tickSessionClock(held, lastAlive + 3_600_000).runLedger.outcome, undefined)

  // The server's own tick: a gap after 338's deadline holds the run, no Fail.
  const db = new OccDatabase(':memory:')
  const store = new SessionStore(db)

  try {
    const exercise = () => store.exercises()[0]
    const command = (actor: SessionActor, sessionCommand: SessionCommand) => {
      const outcome = store.applyCommand(exercise(), sessionCommand, actor)

      assert.equal(outcome.result.accepted, true, `${sessionCommand.type}: ${outcome.result.reason}`)
    }

    store.addExercise(trainer)
    command(trainee, { code: exercise().session.sessionMeta.code, type: 'TRAINEE_JOIN' })
    command(trainer, { duration: '15:00', incident: 'AM peak', kind: 'TRAIN_WITHDRAWAL', timetableName: LESSON_TIMETABLE, trainingMode: 'ASSESSMENT', type: 'LOAD_SCENARIO' })
    command(trainer, { type: 'START_SCENARIO' })
    store.tickServerClock(atLessonTime(exercise().session, hms(9, 1)))
    assert.equal(train(exercise().session, '336')?.occupancySegmentId, PGC_NB)
    store.tickServerClock(atLessonTime(exercise().session, hms(9, 6, 10)))
    assert.equal(exercise().session.scenarioMode, 'PAUSED')
    assert.equal(exercise().session.runPause?.reason, 'SERVER_RESTART')
    assert.equal(exercise().session.runLedger.outcome, undefined, 'no Fail')

    // Resumed and left to run past 336's deadline: Fail, saved to History.
    command(trainer, { state: 'RESUME', type: 'SET_SCENARIO_STATE' })

    const resumed = exercise().session
    const fromNow = serverNowMs()

    for (let at = fromNow; exercise().session.scenarioMode === 'RUNNING' && at < atLessonTime(resumed, hms(9, 7)); at += 2000) {
      store.tickServerClock(at)
    }

    assert.equal(exercise().session.scenarioMode, 'COMPLETE')
    assert.equal(db.listReports()[0]?.summary.result, 'FAIL')
  } finally {
    store.flush()
    db.close()
  }
}

// The real server, killed mid-lesson and started again on the same data: the
// withdrawal lesson comes back Paused with 336 still at PGC NB.
{
  const dataDir = await mkdtemp(path.join(tmpdir(), 'occ-withdrawal-restart-'))

  try {
    const loaded = applySessionCommand(createInitialSession(), {
      duration: '15:00',
      incident: 'AM peak',
      kind: 'TRAIN_WITHDRAWAL',
      timetableName: LESSON_TIMETABLE,
      trainingMode: 'PRACTICE',
      type: 'LOAD_SCENARIO',
    }, { actor: testTrainer }).session
    const started = applySessionCommand(loaded, { type: 'START_SCENARIO' }, { actor: testTrainer }).session

    await writeFile(path.join(dataDir, 'session.json'), JSON.stringify(started))

    const first = await startBackend(dataDir)

    try {
      assert.equal((await first.command(testTrainer, { state: 'RESUME', type: 'SET_SCENARIO_STATE' })).body.accepted, true)
      await new Promise((resolve) => setTimeout(resolve, 2500))
      assert.equal(((await first.snapshot()).session as OccSessionState).scenarioMode, 'RUNNING')
    } finally {
      await stopBackend(first.backend)
    }

    await new Promise((resolve) => setTimeout(resolve, 3000))

    const second = await startBackend(dataDir)

    try {
      const restored = (await second.snapshot()).session as OccSessionState

      assert.equal(restored.activeScenario.id, 'train-withdrawal')
      assert.equal(restored.scenarioMode, 'PAUSED')
      assert.equal(restored.runPause?.reason, 'SERVER_RESTART')
      assert.equal(restored.runLedger.outcome, undefined, 'nobody fails')
      assert.equal(train(restored, '336')?.occupancySegmentId, PGC_NB)
    } finally {
      await stopBackend(second.backend)
    }
  } finally {
    await rm(dataDir, { force: true, recursive: true })
  }
}

setWrongCommandChecksForTests(true)
setLineMapLostChecksForTests(true)

setLessonStartTrafficForTests(true)
