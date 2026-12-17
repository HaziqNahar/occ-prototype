import { getRunElapsedSeconds } from '../sessionState'
import type { OccSessionState } from '../types'
import { failLesson, passLesson } from './lessonEnd'

// Train Door Fault lesson (client rule, pending the client's review): two minutes run from the moment the
// "Train Door Failure in Open/Close" alarm appears (at Start, the same instant:
// armTrainingScenario). The train has departed when the trainee releases it
// (DISPATCH on the station panel, a departure time, or Authorize movement) on
// the faulted train itself: markDoorFaultRelease. Away in 120 seconds or less: the lesson passes by itself. Not away
// after 120 seconds: Fail at that moment. Pauses do not count.

export const DOOR_FAULT_LESSON_ID = 'door-fault'
export const DOOR_FAULT_AWAY_SECONDS = 2 * 60
export const DOOR_FAULT_FAIL_TEXT = 'Train not away within 2 minutes'

export function isDoorFaultLesson(session: Pick<OccSessionState, 'activeScenario'>) {
  return session.activeScenario.id === DOOR_FAULT_LESSON_ID
}

// The run's faulted train, fixed at Load (its fault location).
function getDoorFaultTrainId(session: Pick<OccSessionState, 'activeScenario'>) {
  return session.activeScenario.targetTrainId
}

// An accepted release of a train during the run (trainingScenarios.ts, after
// the release event is accepted). Only the run's faulted train counts; the
// shared route / dispatch flags never do (OCC-01: a Monitor 03 trip action on
// another train passed the lesson).
export function markDoorFaultRelease(session: OccSessionState, trainId: string): OccSessionState {
  if (
    !isDoorFaultLesson(session)
    || session.scenarioMode !== 'RUNNING'
    || !trainId
    || trainId !== getDoorFaultTrainId(session)
    || session.runLedger.doorFaultReleasedTrainId !== undefined
  ) {
    return session
  }

  return { ...session, runLedger: { ...session.runLedger, doorFaultReleasedTrainId: trainId } }
}

// The server instant the train was released, written as the change is
// finished (stamps.ts) so a release a moment before the line counts in time.
export function recordDoorFaultDeparture(session: OccSessionState, now: number): OccSessionState {
  if (
    !isDoorFaultLesson(session)
    || session.scenarioMode !== 'RUNNING'
    || session.runLedger.doorFaultReleasedTrainId === undefined
    || session.runLedger.doorFaultReleasedTrainId !== getDoorFaultTrainId(session)
    || session.runLedger.doorFaultDepartedAt !== undefined
  ) {
    return session
  }

  return { ...session, runLedger: { ...session.runLedger, doorFaultDepartedAt: now } }
}

// The lesson at the server instant `now`. Unchanged while the train is away in
// time or the two minutes have not run out.
export function advanceDoorFaultLesson(session: OccSessionState, now: number): OccSessionState {
  if (!isDoorFaultLesson(session) || session.scenarioMode !== 'RUNNING') {
    return session
  }

  const departedAt = session.runLedger.doorFaultDepartedAt

  if (departedAt !== undefined) {
    return getRunElapsedSeconds(session.sessionMeta, departedAt) <= DOOR_FAULT_AWAY_SECONDS
      ? passLesson(session, now)
      : failLesson(session, now, { text: DOOR_FAULT_FAIL_TEXT })
  }

  return getRunElapsedSeconds(session.sessionMeta, now) > DOOR_FAULT_AWAY_SECONDS
    ? failLesson(session, now, { text: DOOR_FAULT_FAIL_TEXT })
    : session
}
