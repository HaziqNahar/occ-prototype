import { appendScenarioEvidence, createScenarioEvidence } from '../scenario'
import { appendRunControlEvidence, transitionRun } from '../session-commands/runState'
import { applyTrainingScenarioRuntimeEvent } from '../trainingScenarios'
import type { OccSessionState, RunOutcome } from '../types'
import { getTrainingScenarioCompletionBlockers } from './assessment'
import { LESSON_TIMING_SOURCE } from './launchLessonTrains'
import { getNotFinishedLine } from './notFinished'

// How a lesson ends by itself (client rule, 15 Dec): a Fail the moment a line
// is missed or, in Assessment, a wrong command is made; a Pass the moment the
// last train is done (launch: stopped at SKG NB; withdrawal: departed PGC NB;
// Train Door Fault: the train departed in time). Both end the run at once with
// the result in the ledger; the trainee's monitors lock with "Lesson ended: ..."
// (monitorLock.ts) and the trainer's console shows the same (ExercisePanel.tsx).

type FailLine = Pick<RunOutcome, 'deadlineSeconds' | 'deadlineTrainId' | 'trainId'>

// The run ends with Fail. `seconds` holds the lesson clock at the line.
export function failLesson(
  session: OccSessionState,
  now: number,
  { line = {}, reason = 'DEADLINE_MISSED', seconds, text }: { line?: FailLine; reason?: 'DEADLINE_MISSED' | 'WRONG_COMMAND'; seconds?: number; text: string },
): OccSessionState {
  const recorded: OccSessionState = {
    ...session,
    evidenceLog: appendScenarioEvidence(session.evidenceLog, createScenarioEvidence(LESSON_TIMING_SOURCE, text, 'info', 'Result: Fail.')),
    scenarioNotice: { text: `Lesson ended: Fail. ${text}.`, tone: 'warning' },
  }

  return transitionRun(recorded, {
    outcome: { ...line, openStepIds: getTrainingScenarioCompletionBlockers(session).map((task) => task.id), reason, result: 'FAIL', text },
    ...(seconds === undefined ? {} : { seconds }),
    type: 'END',
  }, { now })
}

// The run ends with Pass: the lesson's last train is done. Steps the trainee
// did not do stay in the record as Not done, for the discussion.
export function passLesson(
  session: OccSessionState,
  now: number,
  { seconds }: { seconds?: number } = {},
): OccSessionState {
  const openSteps = getTrainingScenarioCompletionBlockers(session)
  // The trainer's review step counts only where the scenario allows it now.
  const review = applyTrainingScenarioRuntimeEvent(session, { source: 'IOS Scenario Runtime', type: 'SCENARIO_REVIEWED' })
  const reviewed = review.allowed ? review.next : session
  const detail = openSteps.length > 0
    ? `Lesson ended by itself. ${getNotFinishedLine(session)}`
    : 'Lesson ended by itself. Every step done.'
  const ended = transitionRun(appendRunControlEvidence(reviewed, 'Run completed', detail), {
    outcome: { openStepIds: openSteps.map((task) => task.id), reason: 'COMPLETED', result: 'PASS' },
    ...(seconds === undefined ? {} : { seconds }),
    type: 'END',
  }, { now })

  return { ...ended, scenarioNotice: { text: 'Lesson ended: Pass.', tone: 'info' } }
}
