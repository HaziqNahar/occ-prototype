import { completeScenarioTask, getScenarioTaskEvidenceLabel, updateScenarioTask } from '../scenarioWorkflow'
import type { OccSessionState, ScenarioTaskId } from '../types'
import { getTrainingScenarioCompletionBlockers } from './assessment'
import { getTrainingScenarioDefinition } from './definitions'
import { getNotFinishedLine } from './notFinished'
import { markRunLedgerStep } from './runLedger'
import { appendTrainingScenarioEvidence } from './runtimeState'

// Steps completed by live events or the trainer's Confirm. Completing a step
// never changes the run's phase: only runState.ts does (a step done while the
// run is paused is refused before it gets here).

// One of the five checklist flags (select, ack, route, dispatch, complete),
// set with its evidence row; the steps mapped to it are done with it.
export function completeTrainingScenarioTask(
  current: OccSessionState,
  taskId: ScenarioTaskId,
  successText: string,
  source = 'IOS Scenario Runtime',
): { allowed: boolean; next: OccSessionState } {
  // The trainer's Review step is earned only once every other step is done.
  // (Complete still ends the run then: trainerCommands.ts.)
  if (taskId === 'completeScenario') {
    const blockers = getTrainingScenarioCompletionBlockers(current)

    if (blockers.length > 0) {
      return {
        allowed: false,
        next: {
          ...current,
          scenarioNotice: { text: getNotFinishedLine(current), tone: 'warning' as const },
        },
      }
    }
  }

  if (current.activeScenario.id === 'door-fault') {
    return completeScenarioTask(current, taskId, successText, source)
  }

  return {
    allowed: true,
    next: {
      ...appendTrainingScenarioEvidence(current, source, getScenarioTaskEvidenceLabel(taskId), successText),
      scenarioNotice: {
        text: successText,
        tone: taskId === 'completeScenario' ? 'success' as const : 'info' as const,
      },
      scenarioTasks: updateScenarioTask(current.scenarioTasks, taskId),
    },
  }
}

export function completeTrainingScenarioDefinitionTask(
  current: OccSessionState,
  trainingTaskId: string,
  source = 'IOS Scenario Runtime',
  options: { allowRuntimeOnly?: boolean } = {},
): { allowed: boolean; next: OccSessionState } {
  const definition = getTrainingScenarioDefinition(current.activeScenario.id)
  const task = definition.tasks.find((item) => item.id === trainingTaskId)

  if (!task) {
    return {
      allowed: false,
      next: {
        ...current,
        scenarioNotice: {
          text: 'Selected task is not part of the active scenario.',
          tone: 'warning' as const,
        },
      },
    }
  }

  if (definition.kind === 'TRAIN_WITHDRAWAL' && !current.activeScenario.targetTrainId) {
    return {
      allowed: false,
      next: {
        ...current,
        scenarioNotice: {
          text: 'Select a live timetable train to withdraw before confirming withdrawal tasks.',
          tone: 'warning' as const,
        },
      },
    }
  }

  const detail = [
    task.label,
    ...(task.evidenceKeywords ?? []),
  ].join(' | ')

  if (task.runtimeOnly && !options.allowRuntimeOnly) {
    return {
      allowed: false,
      next: {
        ...current,
        scenarioNotice: {
          text: `${task.label} must be completed from ${task.monitor}.`,
          tone: 'warning' as const,
        },
      },
    }
  }

  if (task.mappedTaskId) {
    const result = completeTrainingScenarioTask(current, task.mappedTaskId, detail, source)

    if (!result.allowed) {
      return result
    }

    const next = task.runtimeOnly && options.allowRuntimeOnly
      ? appendTrainingScenarioEvidence(result.next, source, task.label, detail)
      : result.next

    return { allowed: true, next: markRunLedgerStep(next, task.id) }
  }

  return {
    allowed: true,
    next: markRunLedgerStep({
      ...appendTrainingScenarioEvidence(current, source, task.label, detail),
      scenarioNotice: {
        text: detail,
        tone: 'info' as const,
      },
    }, task.id),
  }
}
