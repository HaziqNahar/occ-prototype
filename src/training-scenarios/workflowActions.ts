import { prependAlarmRows } from '../alarmAcknowledgement'
import { createMonitorEvent, createSummaryEvent } from '../scenarioWorkflow'
import type { OccSessionState } from '../types'
import { isTrainingScenarioTaskComplete } from './assessment'
import {
  getTrainingScenarioDefinition,
  trainingScenarioWorkflowDefinitions,
} from './definitions'
import { upsertScenarioDoorFaultTrain } from './runtimeState'
import {
  completeTrainingScenarioDefinitionTask,
  completeTrainingScenarioTask,
} from './tasks'
import { getActiveTrainingScenarioTargetTrainId } from './targetSelection'
import type {
  TrainingScenarioWorkflowAction,
  TrainingScenarioWorkflowDefinition,
} from './types'

export function applyTrainingScenarioWorkflowAction(
  current: OccSessionState,
  action: TrainingScenarioWorkflowAction,
): { allowed: boolean; message: string; next: OccSessionState } {
  const workflow = trainingScenarioWorkflowDefinitions[action]
  const definition = getTrainingScenarioDefinition(current.activeScenario.id)

  if (definition.kind !== workflow.kind || definition.id === 'idle') {
    const message = `${workflow.message} is not available for ${definition.title}.`

    return {
      allowed: false,
      message,
      next: {
        ...current,
        scenarioNotice: {
          text: message,
          tone: 'warning' as const,
        },
      },
    }
  }

  let next = current

  for (const taskId of workflow.taskIds) {
    const result = completeTrainingScenarioDefinitionTask(next, taskId, 'IOS Scenario Workflow', {
      allowRuntimeOnly: true,
    })

    if (!result.allowed) {
      return {
        allowed: false,
        message: result.next.scenarioNotice.text,
        next: result.next,
      }
    }

    next = result.next
  }

  for (const taskId of workflow.scenarioTaskIds ?? []) {
    const result = completeTrainingScenarioTask(next, taskId, workflow.message, 'IOS Scenario Workflow')

    if (!result.allowed) {
      return {
        allowed: false,
        message: result.next.scenarioNotice.text,
        next: result.next,
      }
    }

    next = result.next
  }

  const workflowState = applyTrainingScenarioWorkflowLineMapAction(next, workflow)
  const targetTrainId = getActiveTrainingScenarioTargetTrainId(workflowState)
  const event = createMonitorEvent(targetTrainId, workflow.message, workflow.value, workflow.tone ?? 'yellow')

  return {
    allowed: true,
    message: workflow.message,
    next: {
      ...workflowState,
      alarmSummaryRows: prependAlarmRows([createSummaryEvent(event, workflow.summaryTone ?? 'yellow')], workflowState.alarmSummaryRows),
      eventRows: [event, ...workflowState.eventRows].slice(0, 4),
      scenarioNotice: {
        text: workflow.message,
        tone: 'info' as const,
      },
      selectedTrainId: targetTrainId,
    },
  }
}

export function isTrainingScenarioWorkflowActionComplete(
  session: OccSessionState,
  action: TrainingScenarioWorkflowAction,
) {
  const workflow = trainingScenarioWorkflowDefinitions[action]
  const definition = getTrainingScenarioDefinition(session.activeScenario.id)

  if (definition.kind !== workflow.kind || definition.id === 'idle') {
    return false
  }

  return workflow.taskIds.every((taskId) => {
    const task = definition.tasks.find((item) => item.id === taskId)

    if (!task) {
      return false
    }

    return isTrainingScenarioTaskComplete(session, task)
  })
}

function applyTrainingScenarioWorkflowLineMapAction(
  current: OccSessionState,
  workflow: TrainingScenarioWorkflowDefinition,
): OccSessionState {
  if (!workflow.lineMapAction) {
    return current
  }

  const trainId = getActiveTrainingScenarioTargetTrainId(current)

  switch (workflow.lineMapAction) {
    case 'INJECT_DOOR_FAULT':
      return {
        ...current,
        selectedTrainId: trainId,
        trains: upsertScenarioDoorFaultTrain(current.trains, trainId, {
          doorFailureState: 'FAULT_ALARM',
          isMoving: false,
          status: 'HOLD',
        }),
      }

    case 'ACKNOWLEDGE_DOOR_FAULT':
      return {
        ...current,
        selectedTrainId: trainId,
        trains: upsertScenarioDoorFaultTrain(current.trains, trainId, {
          doorFailureState: 'FAULT_ALARM',
          isMoving: false,
          status: 'HOLD',
        }),
      }

    case 'APPLY_DOOR_FAULT_PROCEDURE':
      return {
        ...current,
        selectedTrainId: trainId,
        trains: upsertScenarioDoorFaultTrain(current.trains, trainId, {
          doorFailureState: 'CLOSED_LOCKED_CONFIRMED',
          isMoving: false,
          status: 'HOLD',
        }),
      }

    case 'AUTHORISE_DOOR_FAULT_RECOVERY':
      return {
        ...current,
        selectedTrainId: trainId,
        trains: upsertScenarioDoorFaultTrain(current.trains, trainId, {
          doorFailureState: 'AUTHORIZED_TO_MOVE',
          isMoving: true,
          status: 'RUN',
        }),
      }

    case 'COMPLETE_DOOR_FAULT_REVIEW':
      return {
        ...current,
        selectedTrainId: trainId,
        trains: upsertScenarioDoorFaultTrain(current.trains, trainId, {
          doorFailureState: 'AUTHORIZED_TO_MOVE',
          isMoving: false,
          status: 'WAIT',
        }),
      }

    default:
      return current
  }
}
