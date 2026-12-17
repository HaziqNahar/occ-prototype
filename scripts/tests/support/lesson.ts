import assert from 'node:assert/strict'
import { applySessionCommand, tickSessionClock } from '../../../src/session-commands/applySessionCommand'
import { finishSessionChange } from '../../../src/session-commands/stamps'
import type { SessionActor, SimPatch } from '../../../src/session-commands/types'
import { SKG_TO_PGC_MAINLINE_ROUTE_STEPS } from '../../../src/screens/line-map/trainMovementRoutes'
import { serverNowMs } from '../../../src/serverTime'
import type { OccSessionState } from '../../../src/types'

// Load → Start, and a timed lesson's clock, for the tests.

const trainer: SessionActor = { name: 'Trainer', role: 'trainer' }

// The trainer's Start after Load.
export function startRun(session: OccSessionState): OccSessionState {
  const result = applySessionCommand(session, { type: 'START_SCENARIO' }, { actor: trainer })

  assert.equal(result.accepted, true, `START_SCENARIO: ${result.reason}`)
  return result.session
}

// The server time (ms) at which a running lesson's clock reads `seconds`.
export function atLessonTime(session: OccSessionState, seconds: number) {
  const clock = session.timetableClock

  assert.equal(clock.mode, 'PLAYBACK', 'the lesson clock runs')
  return clock.playbackStartEpochMs + ((seconds - clock.playbackStartSeconds) / clock.playbackSpeed) * 1000
}

// A reducer's change finished as the server finishes it (rows stamped, the
// run's ledger brought up to date), for tests that call a reducer directly.
export function finish(before: OccSessionState, after: OccSessionState, now = serverNowMs()) {
  return finishSessionChange(before, after, { now })
}

// The server's lesson tick at lesson time `seconds`.
export function tickTo(session: OccSessionState, seconds: number) {
  return tickSessionClock(session, atLessonTime(session, seconds))
}

// A departure as the server takes it at the server instant `now`.
export function depart(session: OccSessionState, actor: SessionActor, trainId: string, now: number) {
  return applySessionCommand(session, { trainId, type: 'TRAIN_DEPARTURE' }, { actor, now })
}

// The server's ticks (every half second) from `now` until `trainId`'s move is
// over, or `until` says to stop. Returns the session and the instant reached.
export function runMove(
  session: OccSessionState,
  trainId: string,
  now: number,
  until: (current: OccSessionState) => boolean = (current) => !current.trains.find((train) => train.id === trainId)?.movement,
) {
  let current = session
  let at = now

  while (!until(current) && at - now < 180_000) {
    at += 500
    current = tickSessionClock(current, at)
  }

  assert.ok(until(current), `${trainId}: the move reached its point`)
  return { now: at, session: current }
}

// The trainer's Complete: the run ends and its result is fixed.
export function completeRun(session: OccSessionState): OccSessionState {
  const result = applySessionCommand(session, { state: 'COMPLETE', type: 'SET_SCENARIO_STATE' }, { actor: trainer })

  assert.equal(result.accepted, true, `COMPLETE: ${result.reason}`)
  return result.session
}

export const hms =(hours: number, minutes: number, seconds = 0) => hours * 3600 + minutes * 60 + seconds

// The Line Map's timetable traffic taking a launch train on from SKG NB (onto
// 619), as a window update. A train handed over before moves on a block first
// (onto 621): one train per block.
export function skgHandoverPatch(session: OccSessionState, trainId: string): SimPatch {
  const atSkg = session.trains.find((train) => train.id === trainId)!
  const ahead = session.trains.find((train) => train.id !== trainId && train.lineMapVisible && train.occupancySegmentId === 'rail-619')
  const rail621 = SKG_TO_PGC_MAINLINE_ROUTE_STEPS.find((step) => step.segmentId === 'rail-621')!.point

  return {
    trains: [
      ...(ahead ? [{ id: ahead.id, isMoving: true, occupancySegmentId: 'rail-621', x: rail621.x, y: rail621.y }] : []),
      { id: trainId, isMoving: true, occupancySegmentId: 'rail-619', x: atSkg.x + 400 },
    ],
  }
}
