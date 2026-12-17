import { getTrainingScenarioDefinition } from './definitions'
import { getRunLedger, isRunLedgerStepDone } from './runLedger'
import type {
  TrainingScenarioScore,
  TrainingScenarioTaskDefinition,
} from './types'
import type { OccSessionState } from '../types'

// The run's result, Pass or Fail only (client rule, 15 Dec): read from the
// run's ledger (runLedger.ts). The ledger's outcome, written when the run
// ends, decides it: Pass, Fail, or Stopped when the trainer ended the run
// with steps still open. There are no points.
export function scoreTrainingScenario(session: OccSessionState): TrainingScenarioScore {
  const definition = getTrainingScenarioDefinition(session.activeScenario.id)
  const ledger = getRunLedger(session)
  const taskResults = definition.tasks.map((task) => ({
    ...task,
    complete: isTrainingScenarioTaskComplete(session, task),
  }))
  const criticalTasks = taskResults.filter((task) => task.critical).length
  const completedCriticalTasks = taskResults.filter((task) => task.critical && task.complete).length
  const outcome = ledger.outcome
  const result = session.scenarioMode !== 'COMPLETE'
    ? 'IN PROGRESS'
    : outcome
      ? outcome.result
      // A run that ended without a recorded result: Pass only with every step done.
      : taskResults.every((task) => task.complete) ? 'PASS' : 'STOPPED'

  return {
    completedCriticalTasks,
    completedTasks: taskResults.filter((task) => task.complete).length,
    criticalTasks,
    result,
    taskResults,
    totalTasks: taskResults.length,
  }
}

// A run that ended in Fail is recorded once, in the ledger's outcome.
export function isTimedLessonFailed(session: Pick<OccSessionState, 'runLedger'>) {
  return session.runLedger?.outcome?.result === 'FAIL'
}

// Steps still open (the trainer's Review step left out).
export function getTrainingScenarioCompletionBlockers(session: OccSessionState) {
  return scoreTrainingScenario(session).taskResults.filter((task) => (
    !task.complete
    && task.mappedTaskId !== 'completeScenario'
  ))
}

// The one reader: a step is done when the ledger says so (or, for the five
// checklist flags, when its flag is set; the ledger records it as the change
// finishes).
export function isTrainingScenarioTaskComplete(
  session: OccSessionState,
  task: TrainingScenarioTaskDefinition,
) {
  return isRunLedgerStepDone(session, task.id) || Boolean(task.mappedTaskId && session.scenarioTasks[task.mappedTaskId])
}

export function hasTrainingScenarioDefinitionTaskEvidence(
  session: OccSessionState,
  taskId: string,
) {
  const definition = getTrainingScenarioDefinition(session.activeScenario.id)
  const task = definition.tasks.find((item) => item.id === taskId)

  return Boolean(task && isTrainingScenarioTaskComplete(session, task))
}
