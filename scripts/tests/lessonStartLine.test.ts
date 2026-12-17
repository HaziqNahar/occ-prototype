import assert from 'node:assert/strict'
import { getPgcTurnbackStandingTrains } from '../../src/screens/line-map/pgcTurnback'
import { getDefinedSignalRouteByLabel } from '../../src/screens/line-map/routeDefinitions'
import { getSignalRouteSetLabels } from '../../src/screens/line-map/signalRouteState'
import { createTimetablePlaybackPlans } from '../../src/screens/line-map/timetablePlayback'
import { createTimetablePlaybackSchedule } from '../../src/screens/line-map/timetablePlaybackScheduler'
import { applySessionCommand } from '../../src/session-commands/applySessionCommand'
import type { SessionActor } from '../../src/session-commands/types'
import { createInitialSession } from '../../src/sessionState'
import { getTimetableClockNow } from '../../src/timetableClockState'
import { getTimedLesson } from '../../src/training-scenarios/timedLesson'
import type { OccSessionState } from '../../src/types'

// S1 (Haziq, 16 Dec 2026): a loaded lesson shows the line as the running
// simulation has it at the lesson's start time, from the same engine steps.
const trainer: SessionActor = { name: 'Trainer', role: 'trainer' }
const cases = [
  ['TRAIN_LAUNCH', 'AM peak', 'Route R613_617'],
  ['TRAIN_LAUNCH', 'PM peak', 'Route R613_617'],
  ['TRAIN_WITHDRAWAL', 'AM peak', 'Route R608_600'],
  ['TRAIN_WITHDRAWAL', 'PM peak', 'Route R608_600'],
] as const

for (const [kind, incident, fleetRoute] of cases) {
  const base = createInitialSession()
  const loaded = applySessionCommand(base, {
    duration: '15:00', incident, kind, timetableName: base.timetableName, trainingMode: 'ASSESSMENT', type: 'LOAD_SCENARIO',
  }, { actor: trainer })

  assert.equal(loaded.accepted, true, loaded.reason)
  const session: OccSessionState = loaded.session
  const lesson = getTimedLesson(session.activeScenario.id)!
  const label = `${kind} ${incident}`

  // Held at the lesson's start time.
  assert.equal(session.timetableClock.mode, 'HELD', label)
  assert.equal(session.timetableClock.playbackStartSeconds, lesson.startSeconds, `${label}: held at the start time`)

  const now = getTimetableClockNow(session.timetableClock, Date.now())
  const lessonTrainIds = new Set(lesson.trains.map((train) => train.trainId))
  const rows = session.timetableRows.filter((row) => !lessonTrainIds.has(row.train))
  const plans = createTimetablePlaybackPlans(rows, now)
  const visible = session.trains.filter((train) => train.lineMapVisible)

  // Lesson trains wait off the map, as at Start.
  lesson.trains.forEach((train) => {
    assert.notEqual(session.trains.find((item) => item.id === train.trainId)?.lineMapVisible, true, `${label}: ${train.trainId} off the map`)
  })

  // Each trip under way stands on the step its timetable has reached, and a
  // plan made five minutes earlier reaches the same step by then.
  const earlier = createTimetablePlaybackPlans(rows, new Date(now.getTime() - 300_000))
  let matchedForward = 0

  plans.forEach((plan) => {
    const train = visible.find((item) => item.id === plan.trainId)
    const step = plan.steps[plan.firstStepIndex]

    assert.ok(train, `${label}: ${plan.trainId} on the map`)
    assert.equal(train.occupancySegmentId, step.segmentId, `${label}: ${plan.trainId} on its timetable step`)
    assert.equal(session.lineMap.routeSegments[step.segmentId]?.status, 'DISPATCHED', `${label}: ${plan.trainId} occupies its block`)

    const before = earlier.find((item) => item.trainId === plan.trainId && item.scheduleNumber === plan.scheduleNumber)

    if (!before) {
      return
    }

    const reached = createTimetablePlaybackSchedule([before])
      .filter((entry) => !entry.platformDoorPhase && !entry.completeRoute && entry.delayMs <= 300_000)
      .reduce((index, entry) => Math.max(index, entry.stepIndex), before.firstStepIndex)

    assert.equal(before.steps[reached].segmentId, step.segmentId, `${label}: ${plan.trainId} run forward five minutes reaches the same block`)
    matchedForward += 1
  })

  // Trains turning back at PGC stand on their platform.
  const standing = getPgcTurnbackStandingTrains(rows, lesson.startSeconds).filter(({ trainId }) => !plans.some((plan) => plan.trainId === trainId))

  standing.forEach(({ segmentId, trainId }) => {
    assert.equal(visible.find((item) => item.id === trainId)?.occupancySegmentId, segmentId, `${label}: ${trainId} stands at its PGC platform`)
  })

  // Nothing else is on the map.
  assert.equal(visible.length, plans.length + standing.length, `${label}: only the timetable's trains`)

  // SOP precondition: the route the trainee unfleets and unsets is Set + Fleet.
  const signalLabel = getDefinedSignalRouteByLabel(fleetRoute)!.signalLabel

  assert.ok(getSignalRouteSetLabels(signalLabel, session.lineMap).includes(fleetRoute), `${label}: ${fleetRoute} set`)
  assert.equal(session.routeFleetStatuses?.[fleetRoute], 'Fleet', `${label}: ${fleetRoute} Fleet`)

  const occupiedFleetRails = getDefinedSignalRouteByLabel(fleetRoute)!.realSegmentIds
    .filter((segmentId) => session.lineMap.routeSegments[segmentId]?.status === 'DISPATCHED')

  console.log(`lessonStartLine ${label}: ${plans.length} trips under way (${matchedForward} checked five minutes forward), ${standing.length} standing at PGC; ${fleetRoute} rails occupied at start: ${occupiedFleetRails.join(' ') || 'none'}`)
}

// A train left standing at PGC from an earlier time (here, the 07:00 line)
// is cleared when a lesson loads at another time: only the timetable's
// trains for that time stand there.
{
  const base = createInitialSession()
  const am = applySessionCommand(base, {
    duration: '15:00', incident: 'AM peak', kind: 'TRAIN_LAUNCH', timetableName: base.timetableName, trainingMode: 'ASSESSMENT', type: 'LOAD_SCENARIO',
  }, { actor: trainer }).session
  const amStanding = am.trains.filter((train) => train.lineMapVisible && /rail-110[89]/.test(train.occupancySegmentId ?? ''))

  assert.ok(amStanding.length > 0, 'a train stands at PGC at 07:00')
  const reset = applySessionCommand(am, { type: 'RESET_SCENARIO' }, { actor: trainer }).session
  const pm = applySessionCommand(reset, {
    duration: '15:00', incident: 'PM peak', kind: 'TRAIN_WITHDRAWAL', timetableName: reset.timetableName, trainingMode: 'ASSESSMENT', type: 'LOAD_SCENARIO',
  }, { actor: trainer })

  assert.equal(pm.accepted, true, pm.reason)
  const lesson = getTimedLesson(pm.session.activeScenario.id)!
  const rows = pm.session.timetableRows.filter((row) => !lesson.trains.some((train) => train.trainId === row.train))
  const expected = new Set(getPgcTurnbackStandingTrains(rows, lesson.startSeconds).map(({ trainId }) => trainId))
  const plans = createTimetablePlaybackPlans(rows, getTimetableClockNow(pm.session.timetableClock, Date.now()))

  amStanding.filter((train) => !expected.has(train.id) && !plans.some((plan) => plan.trainId === train.id)).forEach((train) => {
    assert.notEqual(pm.session.trains.find((item) => item.id === train.id)?.lineMapVisible, true, `${train.id} from 07:00 is not left at PGC at 21:00`)
  })
}
