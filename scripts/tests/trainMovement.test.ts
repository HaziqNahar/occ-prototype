import assert from 'node:assert/strict'
import { setLessonStartTrafficForTests } from '../../src/session-commands/trainerCommands'

// Server-only lesson runs: no Line Map moves timetable traffic, so lessons load onto an empty line.
setLessonStartTrafficForTests(false)
import { applySessionCommand, tickSessionClock } from '../../src/session-commands/applySessionCommand'
import type { SessionActor, SessionCommand } from '../../src/session-commands/types'
import { RT1_S655_TO_SKG_LAUNCH_ROUTE_STEPS } from '../../src/screens/line-map/trainMovementRoutes'
import { createInitialSession } from '../../src/sessionState'
import { getLaunchLessonTrain } from '../../src/training-scenarios/launchLesson'
import { getServerControlledTrainIds, isTrainMovingNow, MOVE_STEP_SECONDS } from '../../src/training-scenarios/trainMovement'
import type { OccSessionState } from '../../src/types'
import { atLessonTime, depart, hms, runMove, startRun, tickTo } from './support/lesson'
import { setWrongCommandChecksForTests } from '../../src/training-scenarios/wrongCommand'

// This test runs a lesson's commands in any order: the wrong-command rule is off.
setWrongCommandChecksForTests(false)

// The server runs every commanded move (design D.1, Haziq's D1): a step every
// 2.5 s of lesson time, held with the clock, waiting for an occupied rail.

const trainer: SessionActor = { name: 'Trainer', role: 'trainer' }
const trainee: SessionActor = { name: 'Alex Tan', role: 'trainee' }
const apply = (session: OccSessionState, actor: SessionActor, command: SessionCommand, now?: number) => {
  const result = applySessionCommand(session, command, { actor, ...(now === undefined ? {} : { now }) })

  assert.equal(result.accepted, true, `${command.type}: ${result.reason}`)
  return result.session
}
const train = (session: OccSessionState, trainId = '313') => session.trains.find((item) => item.id === trainId)!

// 313 ready to leave RT1 at 07:01:30 (the trainee's launch steps).
function readyToLeave() {
  let session = startRun(applySessionCommand(createInitialSession(), {
    duration: '15:00',
    incident: 'AM peak',
    kind: 'TRAIN_LAUNCH',
    timetableName: 'NEL_OTES_Weekday_03',
    trainingMode: 'PRACTICE',
    type: 'LOAD_SCENARIO',
  }, { actor: trainer }).session)

  session = tickTo(session, hms(7, 1))
  session = apply(session, trainee, { page: 'information', trainId: '313', type: 'SELECT_TRAIN', view: 'inspector' })
  session = apply(session, trainee, { command: 'MAINLINE SERVICE', trainId: '313', type: 'TRAIN_READINESS' })
  session = apply(session, trainee, { scheduleNumber: getLaunchLessonTrain(session, '313')!.scheduleNumber, trainId: '313', trainNumber: '313', type: 'PTI_INITIALISATION' })
  session = apply(session, trainee, { mode: 'OCCM', panelCode: 'SKG', type: 'SET_ROUTE_MODE' })
  session = apply(session, trainee, { fleet: false, routeLabel: 'Route R613_617', signalLabel: 'S613', type: 'SIGNAL_ROUTE_FLEET' })
  session = apply(session, trainee, { routeLabel: 'Route R613_617', set: false, signalLabel: 'S613', type: 'SIGNAL_ROUTE' })
  session = apply(session, trainee, { routeLabel: 'Route R655_617', set: true, signalLabel: 'S655', type: 'SIGNAL_ROUTE' })
  session = apply(session, trainee, { direction: 'right', platformSiding: 'SKGN', station: 'SKG', trainId: '313', type: 'ARRIVAL_DESTINATION' })

  return session
}

// Refusals keep their texts; a second departure of a moving train is refused.
{
  const session = readyToLeave()
  const early = applySessionCommand(session, { trainId: '316', type: 'TRAIN_DEPARTURE' }, { actor: trainee })

  assert.equal(early.accepted, false)
  assert.match(early.reason ?? '', /^Train 316 departure rejected\./)

  const now = atLessonTime(session, hms(7, 1, 30))
  const moving = depart(session, trainee, '313', now).session
  const again = applySessionCommand(moving, { trainId: '313', type: 'TRAIN_DEPARTURE' }, { actor: trainee, now })

  assert.equal(again.accepted, false)
  assert.equal(again.reason, 'Train 313 is already moving.')
}

// A step every 2.5 s of lesson time; a held clock means no step; Resume
// carries on from the same rail.
{
  const session = readyToLeave()
  const now = atLessonTime(session, hms(7, 1, 30))
  let moving = depart(session, trainee, '313', now).session
  const startStep = train(moving).movement!.stepIndex
  const startRail = train(moving).occupancySegmentId

  assert.ok(isTrainMovingNow(moving, train(moving)))
  moving = tickSessionClock(moving, now + MOVE_STEP_SECONDS * 1000 - 100)
  assert.equal(train(moving).movement!.stepIndex, startStep, 'not before 2.5 s')
  moving = tickSessionClock(moving, now + MOVE_STEP_SECONDS * 1000)
  assert.equal(train(moving).movement!.stepIndex, startStep + 1, 'one step at 2.5 s')
  assert.notEqual(train(moving).occupancySegmentId, startRail)

  const pausedAt = now + MOVE_STEP_SECONDS * 1000 + 500
  const paused = applySessionCommand(moving, { state: 'PAUSE', type: 'SET_SCENARIO_STATE' }, { actor: trainer, now: pausedAt }).session
  const heldRail = train(paused).occupancySegmentId
  const heldStep = train(paused).movement!.stepIndex

  assert.equal(isTrainMovingNow(paused, train(paused)), false, 'shown standing while paused')

  let held = paused

  for (let at = pausedAt; at <= pausedAt + 60_000; at += 500) {
    held = tickSessionClock(held, at)
  }

  assert.equal(train(held).occupancySegmentId, heldRail, 'no step while held')
  assert.equal(train(held).movement!.stepIndex, heldStep)

  const resumedAt = pausedAt + 60_000
  const resumed = applySessionCommand(held, { state: 'RESUME', type: 'SET_SCENARIO_STATE' }, { actor: trainer, now: resumedAt }).session

  assert.equal(train(resumed).occupancySegmentId, heldRail)
  // The step that was 2 s away when paused comes 2 s after Resume.
  assert.equal(train(tickSessionClock(resumed, resumedAt + 1900)).movement!.stepIndex, heldStep)
  assert.equal(train(tickSessionClock(resumed, resumedAt + 2000)).movement!.stepIndex, heldStep + 1)

  // The move ends at SKG NB.
  const arrived = runMove(resumed, '313', resumedAt).session

  assert.equal(train(arrived).occupancySegmentId, RT1_S655_TO_SKG_LAUNCH_ROUTE_STEPS.at(-1)!.segmentId)
  assert.equal(train(arrived).movement, undefined)
}

// A browser's train-movement message cannot move a server-controlled train.
{
  const session = readyToLeave()
  const now = atLessonTime(session, hms(7, 1, 30))
  const moving = depart(session, trainee, '313', now).session
  const before = train(moving)

  assert.ok(getServerControlledTrainIds(moving).has('313'))

  const patched = applySessionCommand(moving, { patch: { trains: [{ id: '313', occupancySegmentId: 'rail-619', x: before.x + 900 }] }, type: 'SIM_UPDATE' }, { actor: trainee, now }).session

  assert.equal(train(patched).x, before.x)
  assert.equal(train(patched).occupancySegmentId, before.occupancySegmentId)
}

// An occupied rail ahead: the train waits at its signal, then goes when it clears.
{
  const session = readyToLeave()
  const now = atLessonTime(session, hms(7, 1, 30))
  const firstRail = train(depart(session, trainee, '313', now).session).occupancySegmentId
  const lastStep = RT1_S655_TO_SKG_LAUNCH_ROUTE_STEPS.at(-1)!
  const ahead = lastStep.segmentId
  const blocker = session.trains.find((item) => item.id !== '313' && !getServerControlledTrainIds(session).has(item.id))!
  // A train standing at SKG NB (one train per block: trainOccupancy.ts).
  const blocked: OccSessionState = {
    ...session,
    trains: session.trains.map((item) => (item.id === blocker.id ? { ...item, lineMapVisible: true, occupancySegmentId: ahead, x: lastStep.point.x, y: lastStep.point.y } : item)),
  }
  let waiting = depart(blocked, trainee, '313', now).session

  waiting = runMove(waiting, '313', now, (current) => train(current).movement?.state === 'WAITING_FOR_TRACK' || !train(current).movement).session
  assert.equal(train(waiting).movement?.state, 'WAITING_FOR_TRACK', 'waits behind the occupied rail')

  const waitingRail = train(waiting).occupancySegmentId
  let later = waiting

  for (let at = now; at <= now + 60_000; at += 500) {
    later = tickSessionClock(later, at)
  }

  assert.equal(train(later).occupancySegmentId, waitingRail, 'still waiting')
  assert.notEqual(waitingRail, ahead)
  assert.ok(firstRail)

  const cleared: OccSessionState = {
    ...later,
    trains: later.trains.map((item) => (item.id === blocker.id ? { ...item, occupancySegmentId: 'rail-619', x: lastStep.point.x + 400 } : item)),
  }
  const arrived = runMove(cleared, '313', now + 60_000).session

  assert.equal(train(arrived).occupancySegmentId, ahead, 'goes once it clears')
}

setWrongCommandChecksForTests(true)

setLessonStartTrafficForTests(true)
