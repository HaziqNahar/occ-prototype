import type { OccSessionState } from '../types'
import { getLaunchLesson } from './launchLessonTrains'
import type { TimedLessonTrain } from './launchLessonTrains'
import { isRunLedgerStepDone } from './runLedger'
import { getWithdrawalLesson } from './withdrawalLessonTrains'

// Every timed lesson, whatever its kind (Launch, Withdrawal): its trains and
// the step that stops each train's deadline. The kinds' own rules (where a
// train appears, how it is staged) are in launchLesson.ts and
// withdrawalLesson.ts; the clock and the Fail in timedLesson.ts.

type LessonSession = Pick<OccSessionState, 'activeScenario'>

export type LessonKind = 'LAUNCH' | 'WITHDRAWAL'

// The step that stops a launch train's deadline: it departed RT1.
export const LAUNCH_DEADLINE_STEP_ID = 'launch-departs-rt1'
// The step that stops a withdrawal train's deadline: it departed PGC NB for
// the depot (Haziq, 11 Dec).
export const WITHDRAWAL_DEADLINE_STEP_ID = 'withdrawal-departs-depot'

export type LessonPlan = {
  deadlineStepId: string
  id: string
  kind: LessonKind
  startSeconds: number
  trains: readonly TimedLessonTrain[]
}

export function getLessonPlan(scenarioId: string): LessonPlan | undefined {
  const launch = getLaunchLesson(scenarioId)

  if (launch) {
    return { deadlineStepId: LAUNCH_DEADLINE_STEP_ID, id: launch.id, kind: 'LAUNCH', startSeconds: launch.startSeconds, trains: launch.trains }
  }

  const withdrawal = getWithdrawalLesson(scenarioId)

  return withdrawal
    ? { deadlineStepId: WITHDRAWAL_DEADLINE_STEP_ID, id: withdrawal.id, kind: 'WITHDRAWAL', startSeconds: withdrawal.startSeconds, trains: withdrawal.trains }
    : undefined
}

export function isLessonScenario(session: LessonSession) {
  return Boolean(getLessonPlan(session.activeScenario.id))
}

export function getLessonTrains(session: LessonSession): readonly TimedLessonTrain[] {
  return getLessonPlan(session.activeScenario.id)?.trains ?? []
}

// Done in time: the train's deadline step (departed RT1 / departed PGC NB) is done.
export function hasLessonTrainMetDeadline(session: OccSessionState, trainId: string) {
  const plan = getLessonPlan(session.activeScenario.id)

  return Boolean(plan && isRunLedgerStepDone(session, `${plan.deadlineStepId}-${trainId}`))
}

// The train the trainee is on: the first whose deadline step is open (the
// last once all are done).
export function getCurrentLessonTrainId(session: OccSessionState) {
  const trains = getLessonTrains(session)

  return (trains.find((train) => !hasLessonTrainMetDeadline(session, train.trainId)) ?? trains.at(-1))?.trainId
}
