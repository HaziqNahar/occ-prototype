import assert from 'node:assert/strict'
import { OccDatabase } from '../../server/database'
import { SessionStore } from '../../server/sessionStore'
import { createManualLaunchTimetableHandoffPlan, shouldResumeTimetableAfterManualLaunch } from '../../src/screens/line-map/timetableLaunchHandoff'
import {
  applyTimetablePlaybackRunStart,
  createAutomaticTimetableMovementAuthorities,
  filterTimetableRowsForAutomaticMovement,
} from '../../src/screens/line-map/timetablePlaybackController'
import { RT1_S655_TO_SKG_LAUNCH_ROUTE_STEPS, SKG_TIMETABLE_LAUNCH_PLATFORM_STEP_INDEX } from '../../src/screens/line-map/trainMovementRoutes'
import { serverNowMs } from '../../src/serverTime'
import { applySessionCommand, tickSessionClock } from '../../src/session-commands/applySessionCommand'
import { checkRunGuard, NOT_STARTED_TRAINEE_REASON } from '../../src/session-commands/runGuards'
import type { SessionActor, SessionCommand } from '../../src/session-commands/types'
import { createInitialSession } from '../../src/sessionState'
import { getTimetableClockNow, getTimetableClockSeconds } from '../../src/timetableClockState'
import { getCoachState } from '../../src/training-scenarios/hints'
import {
  getCurrentLaunchLessonTrainId,
  getLaunchLessonTimetableBlockedTrainIds,
} from '../../src/training-scenarios/launchLesson'
import {
  formatLessonTime,
  getLaunchLesson,
  getLaunchTrainAppearSeconds,
  getTimedLessonTrains,
  LESSON_TIMETABLE,
} from '../../src/training-scenarios/launchLessonTrains'
import { recordLessonStop } from '../../src/training-scenarios/lessonScoring'
import { markRunLedgerStep } from '../../src/training-scenarios/runLedger'
import { formatLessonDeadline, getLessonStatus } from '../../src/training-scenarios/timedLesson'
import { scoreTrainingScenario } from '../../src/trainingScenarios'
import type { OccSessionState } from '../../src/types'
import { atLessonTime, hms, startRun, tickTo } from './support/lesson'
import { setLineMapLostChecksForTests } from '../../src/session-commands/lineMapLost'
import { setWrongCommandChecksForTests } from '../../src/training-scenarios/wrongCommand'

// This test runs a lesson's commands in any order: the wrong-command rule is off.
setWrongCommandChecksForTests(false)
setLineMapLostChecksForTests(false)

// The timed launch lessons (training-scenarios/launchLesson.ts): the trains,
// their deadlines, Load → Start, the lesson clock, Fail on a missed deadline,
// and the timetable around the lesson trains.

const trainer: SessionActor = { name: 'Trainer', role: 'trainer' }
const trainee: SessionActor = { id: 'alex.tan', name: 'Alex Tan', role: 'trainee' }

function loadLesson(incident: 'AM peak' | 'PM peak', session = createInitialSession()) {
  const result = applySessionCommand(session, {
    duration: '15:00',
    incident,
    kind: 'TRAIN_LAUNCH',
    timetableName: session.timetableName,
    trainingMode: 'PRACTICE',
    type: 'LOAD_SCENARIO',
  }, { actor: trainer })

  assert.equal(result.accepted, true, `LOAD_SCENARIO: ${result.reason}`)
  return result.session
}

const train = (session: OccSessionState, trainId: string) => session.trains.find((item) => item.id === trainId)
const taskDone = (session: OccSessionState, taskId: string) => (
  scoreTrainingScenario(session).taskResults.find((task) => task.id === taskId)?.complete
)
const rt1Exit = RT1_S655_TO_SKG_LAUNCH_ROUTE_STEPS.at(-1)!
// The train's stop at SKG NB at lesson time `seconds`, as the server's move records it.
const stoppedAt = (session: OccSessionState, trainId: string, seconds: number) => recordLessonStop(session, trainId, seconds)
// The train's "departs RT1" step done, as the server's move records it. With
// `leaveRt1` (the default) the train has also moved off RT1 to SKG NB.
const departed = (session: OccSessionState, trainId: string, leaveRt1 = true): OccSessionState => {
  const marked = markRunLedgerStep(session, `launch-departs-rt1-${trainId}`)

  return leaveRt1
    ? {
        ...marked,
        trains: marked.trains.map((item) => (
          item.id === trainId ? { ...item, occupancySegmentId: rt1Exit.segmentId, x: rt1Exit.point.x, y: rt1Exit.point.y } : item
        )),
      }
    : marked
}

// The trains: the first three RT1 insertions from the start time, each with
// the Fail line set by the next northbound through train at SKG NB: its
// Buangkok departure (its SKG arrival minus the 1:28 run).
{
  const am = getLaunchLesson('train-launch')!
  const pm = getLaunchLesson('train-launch-pm')!

  assert.equal(am.title, 'Manual train launch – AM peak')
  assert.equal(formatLessonTime(am.startSeconds), '07:00:00')
  assert.deepEqual(am.trains.map((item) => [item.trainId, formatLessonTime(item.seconds), item.deadlineTrainId, formatLessonTime(item.deadlineSeconds)]), [
    ['313', '07:03:00', '314', '07:03:25'],
    ['316', '07:06:46', '317', '07:07:11'],
    ['319', '07:10:32', '320', '07:10:57'],
  ])
  assert.equal(am.trains[0].scheduleNumber, '1033')
  assert.equal(formatLessonTime(getLaunchTrainAppearSeconds(am.trains[0])), '07:01:00', 'at RT1 two minutes early')

  assert.equal(pm.title, 'Manual train launch – PM peak')
  assert.deepEqual(pm.trains.map((item) => [item.trainId, formatLessonTime(item.seconds), item.deadlineTrainId, formatLessonTime(item.deadlineSeconds)]), [
    ['353', '17:02:13', '355', '17:03:15'],
    ['356', '17:06:53', '358', '17:07:35'],
    ['360', '17:11:13', '301', '17:11:55'],
  ])

  // The same rule for any count (a four-train lesson, say).
  const services = [100, 200, 300, 400, 500, 600].map((seconds, index) => ({ scheduleNumber: String(index), seconds, trainId: `T${index}` }))

  assert.deepEqual(getTimedLessonTrains(services, 150, 4).map((item) => [item.trainId, item.deadlineTrainId]), [
    ['T1', 'T2'], ['T2', 'T3'], ['T3', 'T4'], ['T4', 'T5'],
  ])
  assert.deepEqual(getTimedLessonTrains(services, 700, 3), [])
}

// Load: ready, not started. The timetable stops where it is.
{
  const loaded = loadLesson('AM peak')
  const now = serverNowMs()
  const later = now + 60_000

  assert.equal(loaded.timetableName, LESSON_TIMETABLE)
  assert.equal(loaded.scenarioMode, 'READY')
  assert.equal(loaded.timetableClock.mode, 'HELD')
  assert.equal(getTimetableClockSeconds(loaded.timetableClock, later), getTimetableClockSeconds(loaded.timetableClock, now))
  assert.equal(loaded.activeScenario.targetTrainId, '313')
  assert.equal(getCoachState(loaded).kind, 'waiting')
  assert.equal(tickSessionClock(loaded, later), loaded, 'nothing happens before Start')
  assert.equal(checkRunGuard(loaded, { trainId: '313', type: 'SELECT_TRAIN', view: 'menu' }, trainee), NOT_STARTED_TRAINEE_REASON)
  assert.equal(applySessionCommand(loaded, { state: 'PAUSE', type: 'SET_SCENARIO_STATE' }, { actor: trainer }).accepted, false)
  assert.equal(applySessionCommand(loaded, { type: 'START_SCENARIO' }, { actor: trainee }).accepted, false, 'only the trainer starts')
  assert.equal(getLessonStatus(loaded, later)?.next, undefined, 'no deadline before Start')
}

// Start: the timetable jumps to 07:00:00 and runs at real speed; the lesson
// trains wait off the map until two minutes before their SKG time.
{
  const started = startRun(loadLesson('AM peak'))
  const clock = started.timetableClock

  assert.equal(started.scenarioMode, 'RUNNING')
  assert.equal(clock.mode, 'PLAYBACK')
  assert.equal(clock.playbackSpeed, 1)
  assert.equal(formatLessonTime(getTimetableClockSeconds(clock, atLessonTime(started, hms(7, 0)))), '07:00:00')
  assert.equal(formatLessonTime(getTimetableClockSeconds(clock, clock.playbackStartEpochMs + 90_000)), '07:01:30', '1×')
  assert.deepEqual(['313', '316', '319'].map((trainId) => train(started, trainId)?.lineMapVisible), [false, false, false])
  assert.deepEqual([...getLaunchLessonTimetableBlockedTrainIds(started)], ['313', '316', '319'])
  assert.equal(applySessionCommand(started, { type: 'START_SCENARIO' }, { actor: trainer }).accepted, false, 'once')

  // The run card's lesson time and next deadline, from the same clock.
  const status = getLessonStatus(started, atLessonTime(started, hms(7, 0, 30)))!

  assert.equal(formatLessonTime(status.lessonSeconds), '07:00:30')
  assert.equal(formatLessonDeadline(status.next!), '313 by 07:03:25')
  assert.equal(status.next?.secondsLeft, hms(7, 3, 25) - hms(7, 0, 30))

  assert.equal(train(tickTo(started, hms(7, 0, 59)), '313')?.lineMapVisible, false)

  const at0701 = tickTo(started, hms(7, 1))
  const t313 = train(at0701, '313')

  assert.equal(t313?.lineMapVisible, true)
  assert.equal(t313?.trainNumber, '0', 'shown as 000 until PTI')
  assert.equal(t313?.scheduleNumber, '0')
  assert.equal(t313?.readinessMode, 'DEPOT_MOVEMENT')
  assert.equal(taskDone(at0701, 'launch-arrived-rt1-313'), true)
  assert.equal(train(at0701, '316')?.lineMapVisible, false)
  assert.equal(tickTo(at0701, hms(7, 1, 30)), at0701, 'nothing new due')

  // (313 is taken as stopped in time, so the Fail line does not end these.)
  const in313 = (session: OccSessionState) => stoppedAt(session, '313', hms(7, 3, 20))

  // RT1 holds one train at a time (Haziq, 11 Dec): 316's time comes, but 313
  // has not departed, so 316 does not appear.
  assert.equal(train(tickTo(in313(at0701), hms(7, 4, 46)), '316')?.lineMapVisible, false, 'not while 313 is at RT1')
  // Departed, but still on RT1: still not.
  assert.equal(train(tickTo(in313(departed(at0701, '313', false)), hms(7, 4, 46)), '316')?.lineMapVisible, false, 'not until RT1 is clear')
  // Leaving over the points P609, P611 (drawn within a train's width of S655): still not.
  RT1_S655_TO_SKG_LAUNCH_ROUTE_STEPS.slice(2, 4).forEach((points) => {
    const onPoints = departed(at0701, '313')
    const leaving = {
      ...onPoints,
      trains: onPoints.trains.map((item) => (
        item.id === '313' ? { ...item, occupancySegmentId: points.segmentId, x: points.point.x, y: points.point.y } : item
      )),
    }

    assert.equal(train(tickTo(in313(leaving), hms(7, 4, 46)), '316')?.lineMapVisible, false, `not while 313 is on ${points.segmentId}`)
  })
  // Departed and off RT1: 316 appears at once.
  assert.equal(train(tickTo(in313(departed(at0701, '313')), hms(7, 4, 46)), '316')?.lineMapVisible, true, 'once RT1 is clear')
  // ...or, if 313 leaves after 316's time, as soon as it has.
  assert.equal(train(tickTo(in313(departed(tickTo(in313(at0701), hms(7, 5)), '313')), hms(7, 5, 1)), '316')?.lineMapVisible, true)

  // The coach and the current train move on to 316 once 313 has left RT1.
  const after313 = departed(at0701, '313')
  const coach = getCoachState(after313)

  assert.equal(getCurrentLaunchLessonTrainId(at0701), '313')
  assert.equal(getCurrentLaunchLessonTrainId(after313), '316')
  assert.equal(coach.kind === 'step' && coach.hint.taskId, 'launch-refer-timetable-316')
  // The line stays 313's until 313 has stopped at SKG NB.
  assert.equal(formatLessonDeadline(getLessonStatus(after313, atLessonTime(after313, hms(7, 2)))!.next!), '313 by 07:03:25')
  assert.equal(
    formatLessonDeadline(getLessonStatus(stoppedAt(after313, '313', hms(7, 3, 20)), atLessonTime(after313, hms(7, 3, 22)))!.next!),
    '316 by 07:07:11',
  )
}

// Pause holds the lesson clock and its deadlines; Resume runs on from there.
{
  const started = startRun(loadLesson('AM peak'))
  const pausedAt = atLessonTime(started, hms(7, 2))
  const paused = applySessionCommand(started, { state: 'PAUSE', type: 'SET_SCENARIO_STATE' }, { actor: trainer, now: pausedAt }).session
  const heldSeconds = getTimetableClockSeconds(paused.timetableClock, pausedAt)

  assert.equal(paused.scenarioMode, 'PAUSED')
  assert.equal(paused.timetableClock.mode, 'HELD')
  assert.equal(formatLessonTime(heldSeconds), '07:02:00')
  assert.equal(getTimetableClockSeconds(paused.timetableClock, pausedAt + 10 * 60_000), heldSeconds)
  assert.equal(tickSessionClock(paused, pausedAt + 10 * 60_000), paused, 'no Fail while paused')

  const resumedAt = pausedAt + 10 * 60_000
  const resumed = applySessionCommand(paused, { state: 'RESUME', type: 'SET_SCENARIO_STATE' }, { actor: trainer, now: resumedAt }).session

  assert.equal(resumed.timetableClock.mode, 'PLAYBACK')
  assert.equal(resumed.timetableClock.playbackSpeed, 1)
  assert.equal(formatLessonTime(getTimetableClockSeconds(resumed.timetableClock, resumedAt)), '07:02:00', 'runs on from where it was held')
  assert.equal(formatLessonTime(getTimetableClockSeconds(resumed.timetableClock, resumedAt + 30_000)), '07:02:30')
}

// A missed Fail line: the run ends at once with Fail and a line in the feed;
// the clock holds at the line and nothing more happens.
{
  const at0701 = tickTo(startRun(loadLesson('AM peak')), hms(7, 1))

  // Exactly at the line is on time; a second later is the Fail.
  assert.equal(tickTo(at0701, hms(7, 3, 24)).scenarioMode, 'RUNNING')
  assert.equal(tickTo(at0701, hms(7, 3, 25)).scenarioMode, 'RUNNING', 'exactly at the line is on time')

  const failedAt = atLessonTime(at0701, hms(7, 3, 26))
  const failed = tickSessionClock(at0701, failedAt)
  const row = failed.evidenceLog.find((item) => item.source === 'Lesson timing')

  assert.equal(failed.scenarioMode, 'COMPLETE')
  assert.equal(row?.action, '313 late: 314 held')
  assert.equal(failed.scenarioNotice.text, 'Lesson ended: Fail. 313 late: 314 held.')
  assert.equal(failed.timetableClock.mode, 'HELD')
  assert.equal(formatLessonTime(getTimetableClockSeconds(failed.timetableClock, failedAt + 60_000)), '07:03:25', 'held at the line')
  assert.equal(failed.runLedger.outcome?.result, 'FAIL')
  assert.equal(failed.runLedger.outcome?.reason, 'DEADLINE_MISSED')
  assert.equal(failed.runLedger.outcome?.text, '313 late: 314 held')
  assert.equal(scoreTrainingScenario(failed).result, 'FAIL')
  assert.equal(failed.assessmentMetrics.result, 'FAIL')
  assert.equal(tickSessionClock(failed, failedAt + 120_000), failed, 'nothing more happens')
  assert.equal(applySessionCommand(failed, { trainId: '313', type: 'SELECT_TRAIN', view: 'menu' }, { actor: trainee }).accepted, false, 'nothing more is recorded')

  // 313 stopped at SKG NB at the line, exactly: on time. The next line is
  // 316's, at 07:07:11.
  const in313 = stoppedAt(departed(at0701, '313'), '313', hms(7, 3, 25))

  assert.equal(tickTo(in313, hms(7, 3, 26)).scenarioMode, 'RUNNING', '313 stopped on the line: on time')
  assert.equal(tickTo(in313, hms(7, 7, 11)).scenarioMode, 'RUNNING')

  const late316 = tickTo(in313, hms(7, 7, 12))

  assert.equal(late316.scenarioMode, 'COMPLETE')
  assert.equal(late316.evidenceLog.find((item) => item.source === 'Lesson timing')?.action, '316 late: 317 held')

  // 319's line is 07:10:57.
  const in316 = stoppedAt(departed(in313, '316'), '316', hms(7, 7, 5))
  const late319 = tickTo(in316, hms(7, 10, 58))

  // A train that stops one second after its line fails the lesson at the line.
  const stoppedLate = tickTo(stoppedAt(departed(at0701, '313'), '313', hms(7, 3, 26)), hms(7, 3, 27))

  assert.equal(stoppedLate.scenarioMode, 'COMPLETE')
  assert.equal(stoppedLate.runLedger.outcome?.text, '313 late: 314 held')

  assert.equal(late319.evidenceLog.find((item) => item.source === 'Lesson timing')?.action, '319 late: 320 held')
}

// PM: from 17:00, 353 at RT1 at 17:00:13, Fail line 17:03:15.
{
  const started = startRun(loadLesson('PM peak'))

  assert.equal(formatLessonTime(getTimetableClockSeconds(started.timetableClock, atLessonTime(started, hms(17, 0)))), '17:00:00')
  assert.equal(train(tickTo(started, hms(17, 0, 12)), '353')?.lineMapVisible, false)
  assert.equal(train(tickTo(started, hms(17, 0, 13)), '353')?.lineMapVisible, true)
  assert.equal(tickTo(started, hms(17, 3, 15)).scenarioMode, 'RUNNING')
  assert.equal(
    tickTo(started, hms(17, 3, 16)).evidenceLog.find((item) => item.source === 'Lesson timing')?.action,
    '353 late: 355 held',
  )

  const in353 = stoppedAt(departed(tickTo(started, hms(17, 3)), '353'), '353', hms(17, 3, 10))
  const in356 = stoppedAt(departed(in353, '356'), '356', hms(17, 7, 30))

  assert.equal(tickTo(departed(in353, '356'), hms(17, 7, 36)).evidenceLog.find((item) => item.source === 'Lesson timing')?.action, '356 late: 358 held')
  assert.equal(tickTo(departed(in356, '360'), hms(17, 11, 56)).evidenceLog.find((item) => item.source === 'Lesson timing')?.action, '360 late: 301 held')
}

// The timetable at the start time: every train where the timetable has it at
// 07:00, mid-trip ones included; the lesson trains are left to the trainee.
{
  const started = startRun(loadLesson('AM peak'))
  const playbackNow = getTimetableClockNow(started.timetableClock, atLessonTime(started, hms(7, 0)))
  // Every timetable train the timetable would move now (allowed or held back).
  const plansAt = (session: OccSessionState, now: Date, blocked = getLaunchLessonTimetableBlockedTrainIds(session)) => (
    createAutomaticTimetableMovementAuthorities(session, {}, now, filterTimetableRowsForAutomaticMovement(session.timetableRows, blocked))
      .map((authority) => authority.plan)
  )
  const plans = createAutomaticTimetableMovementAuthorities(started, {}, playbackNow, filterTimetableRowsForAutomaticMovement(started.timetableRows, getLaunchLessonTimetableBlockedTrainIds(started)))
    .filter((authority) => authority.allowed)
    .map((authority) => authority.plan)
  const midTrip = plans.filter((plan) => plan.startSeconds < hms(7, 0) && hms(7, 0) < plan.endSeconds && plan.firstStepIndex > 0)

  assert.ok(plans.length > 0, 'timetable trains run at 07:00')
  assert.ok(midTrip.length > 0, 'trains between stations at 07:00 start mid-trip')
  midTrip.forEach((plan) => {
    assert.ok(plan.stepSignedOffsetsMs[plan.firstStepIndex] <= 0, `${plan.trainId} starts from where it is due at 07:00`)
    assert.ok(plan.stepSignedOffsetsMs.slice(plan.firstStepIndex + 1).every((offsetMs) => offsetMs > 0), `${plan.trainId} has its later steps ahead`)
  })

  // No second 313: after 313's scheduled time the timetable does not start it.
  const at0704 = tickTo(started, hms(7, 3, 20))
  const later = getTimetableClockNow(at0704.timetableClock, atLessonTime(at0704, hms(7, 4)))

  assert.ok(plansAt(at0704, later, new Set()).some((plan) => plan.trainId === '313'), 'the timetable has a 313 trip now')
  assert.ok(!plansAt(at0704, later).some((plan) => ['313', '316', '319'].includes(plan.trainId)), 'but leaves the lesson trains alone')

  // 313 handed over at SKG NB late: it runs on from SKG NB, as late as it is.
  const plan313 = plansAt(at0704, later, new Set()).find((plan) => plan.trainId === '313')!
  const handoff = createManualLaunchTimetableHandoffPlan(plan313)

  assert.ok(plan313.stepSignedOffsetsMs[SKG_TIMETABLE_LAUNCH_PLATFORM_STEP_INDEX] < 0, '313 is late at SKG')
  assert.equal(handoff.firstStepIndex, SKG_TIMETABLE_LAUNCH_PLATFORM_STEP_INDEX)
  assert.equal(handoff.stepSignedOffsetsMs[SKG_TIMETABLE_LAUNCH_PLATFORM_STEP_INDEX], 0)
  assert.ok(handoff.stepOffsetsMs.slice(SKG_TIMETABLE_LAUNCH_PLATFORM_STEP_INDEX + 1).every((offsetMs) => offsetMs > 0))

  // 313 handed over at SKG NB early (07:02:12, before its trip starts at
  // 07:03): the Line Map's timetable pass keeps it there, and at 07:03 its
  // trip takes it on from SKG NB, on time.
  const handedOver = markRunLedgerStep(departed(tickTo(started, hms(7, 2, 12)), '313'), 'launch-route-normalised-313')
  const early: OccSessionState = {
    ...handedOver,
    activeScenario: { ...handedOver.activeScenario, targetTrainId: getCurrentLaunchLessonTrainId(handedOver) },
    trains: handedOver.trains.map((item) => (item.id === '313' ? { ...item, isMoving: false, lineMapVisible: true, timetablePlayback: true } : item)),
  }
  const pass = (session: OccSessionState, seconds: number) => {
    const blocked = getLaunchLessonTimetableBlockedTrainIds(session)
    const plans = plansAt(session, getTimetableClockNow(session.timetableClock, atLessonTime(session, seconds)), blocked)

    return applyTimetablePlaybackRunStart(session, plans, new Set([...plans.map((plan) => plan.trainId), ...blocked]))
  }
  const waiting = pass(early, hms(7, 2, 13))

  assert.equal(train(waiting, '313')?.lineMapVisible, true, '313 stays at SKG NB')
  assert.equal(train(waiting, '313')?.occupancySegmentId, rt1Exit.segmentId)

  const trip = plansAt(waiting, getTimetableClockNow(waiting.timetableClock, atLessonTime(waiting, hms(7, 3))), new Set()).find((plan) => plan.trainId === '313')!

  assert.equal(shouldResumeTimetableAfterManualLaunch(train(waiting, '313'), trip), true, 'its trip takes it on from SKG NB')
  assert.equal(createManualLaunchTimetableHandoffPlan(trip).firstStepIndex, SKG_TIMETABLE_LAUNCH_PLATFORM_STEP_INDEX)

  // A finished or cleared lesson leaves nothing behind.
  const ended = { ...waiting, scenarioMode: 'IDLE' as const }

  assert.equal(early.activeScenario.targetTrainId, '316')
  assert.equal(train(applyTimetablePlaybackRunStart(ended, [], new Set()), '313')?.lineMapVisible, false)
}

// The server runs the lesson clock: a missed deadline is saved to History as Fail.
{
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
    command(trainer, {
      duration: '15:00',
      incident: 'AM peak',
      kind: 'TRAIN_LAUNCH',
      timetableName: LESSON_TIMETABLE,
      trainingMode: 'ASSESSMENT',
      type: 'LOAD_SCENARIO',
    })
    command(trainer, { type: 'START_SCENARIO' })
    store.tickScenarioClocks(atLessonTime(exercise().session, hms(7, 1)))
    assert.equal(train(exercise().session, '313')?.lineMapVisible, true)
    assert.equal(db.listReports().length, 0)

    store.tickScenarioClocks(atLessonTime(exercise().session, hms(7, 3, 26)))

    const reports = db.listReports()

    assert.equal(exercise().session.scenarioMode, 'COMPLETE')
    assert.equal(reports.length, 1)
    assert.equal(reports[0].summary.result, 'FAIL')
  } finally {
    store.flush()
    db.close()
  }
}

// The host PC slept (or the server stalled): a gap in the server's ticks holds
// the run as a restart does (Paused, no Fail), on the tick and on a command.
{
  const db = new OccDatabase(':memory:')
  const store = new SessionStore(db)

  try {
    const exercise = () => store.exercises()[0]
    const command = (actor: SessionActor, sessionCommand: SessionCommand) => store.applyCommand(exercise(), sessionCommand, actor)
    const start = () => {
      const loaded = command(trainer, {
        duration: '15:00',
        incident: 'AM peak',
        kind: 'TRAIN_LAUNCH',
        timetableName: LESSON_TIMETABLE,
        trainingMode: 'ASSESSMENT',
        type: 'LOAD_SCENARIO',
      }).result

      assert.equal(loaded.accepted, true, loaded.reason)
      assert.equal(command(trainer, { type: 'START_SCENARIO' }).result.accepted, true)
    }

    store.addExercise(trainer)
    command(trainee, { code: exercise().session.sessionMeta.code, type: 'TRAINEE_JOIN' })

    // On the tick: the clock last ran at 07:01; the next tick comes after 313's Fail line.
    start()
    store.tickServerClock(atLessonTime(exercise().session, hms(7, 1)))
    store.tickServerClock(atLessonTime(exercise().session, hms(7, 6, 50)))

    const held = exercise().session

    assert.equal(held.scenarioMode, 'PAUSED')
    assert.equal(held.runPause?.reason, 'SERVER_RESTART')
    assert.equal(held.timetableClock.mode, 'HELD')
    assert.equal(Math.round(getTimetableClockSeconds(held.timetableClock, serverNowMs())), hms(7, 1))
    assert.equal(held.runLedger.outcome, undefined, 'no Fail')
    assert.equal(db.listReports().length, 0)

    // Ticks 4 s apart go on as normal.
    assert.equal(command(trainer, { state: 'RESUME', type: 'SET_SCENARIO_STATE' }).result.accepted, true)

    const resumedAt = serverNowMs()

    store.tickServerClock(resumedAt - 10_000)
    store.tickServerClock(resumedAt - 6000)
    assert.equal(exercise().session.scenarioMode, 'RUNNING')

    // On a command that comes before the next tick, over 5 s after the last.
    command(trainer, { page: 'information', trainId: '313', type: 'SELECT_TRAIN', view: 'inspector' })
    assert.equal(exercise().session.scenarioMode, 'PAUSED')
    assert.equal(exercise().session.runPause?.reason, 'SERVER_RESTART')
    assert.equal(exercise().session.runLedger.outcome, undefined, 'no Fail')
  } finally {
    store.flush()
    db.close()
  }
}

setWrongCommandChecksForTests(true)
setLineMapLostChecksForTests(true)
