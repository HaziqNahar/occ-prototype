import { appendScenarioEvidence, createScenarioEvidence } from './scenario'
import { initialScenarioTasks } from './sessionState'
import type {
  AlarmSummaryRow,
  MonitorAlarmRow,
  OccSessionState,
  ScenarioNoticeTone,
  ScenarioTaskId,
  ScenarioTaskState,
  TimetableRow,
} from './types'

export const scenarioSteps = [
  {
    label: 'T+00',
    title: 'Ready',
    text: 'Session reset and monitors synchronized',
  },
  {
    label: 'T+30',
    title: 'Hold train',
    text: 'Train 317 is held for launch / withdrawal handling',
  },
  {
    label: 'T+60',
    title: 'Inject alarm',
    text: 'Door fault alarm appears on Alarm Summary monitor',
  },
  {
    label: 'T+90',
    title: 'Route command',
    text: 'Route command selected and train waits for dispatch',
  },
  {
    label: 'T+120',
    title: 'Dispatch',
    text: 'Train dispatches and cycle mode starts movement',
  },
  {
    label: 'T+150',
    title: 'Complete',
    text: 'Scenario complete and operator response recorded',
  },
]

export const scenarioCues = [
  {
    primary: 'Confirm three monitor windows are online.',
    secondary: 'Start at IOS, then point to Monitor 02.',
  },
  {
    primary: 'Monitor 02: Train 317 changes to HOLD.',
    secondary: 'Explain launch / withdrawal control.',
  },
  {
    primary: 'Monitor 01: red alarm needs acknowledgement.',
    secondary: 'Show sync with IOS event feed.',
  },
  {
    primary: 'Monitor 03: timetable state changes.',
    secondary: 'Explain route and timetable linkage.',
  },
  {
    primary: 'Monitor 02: dispatch starts AUTO cycle.',
    secondary: 'Watch train state update across screens.',
  },
  {
    primary: 'Wrap up: acknowledge, replay, or reset.',
    secondary: 'Close the loop without stale state.',
  },
]

const scenarioTaskStep: Record<ScenarioTaskId, number> = {
  ackAlarm: 2,
  completeScenario: 5,
  dispatchTrain: 4,
  selectTrain: 1,
  setRoute: 3,
}

const scenarioTaskEvidenceLabels: Record<ScenarioTaskId, string> = {
  ackAlarm: 'Alarm acknowledged',
  completeScenario: 'Scenario reviewed',
  dispatchTrain: 'Train dispatched',
  selectTrain: 'Train selected',
  setRoute: 'Route command applied',
}

// The evidence row recorded when a checklist step is completed.
export function getScenarioTaskEvidenceLabel(taskId: ScenarioTaskId) {
  return scenarioTaskEvidenceLabels[taskId]
}

function createLiveTimetableRow(trainId: string, state: string): TimetableRow {
  return {
    state,
    train: trainId,
    sched: '',
    originPoint: '',
    originTime: '',
    selectedStation: '',
    stationPoint: '',
    stationTime: '',
    dwell: '',
    run: '',
    destinationPoint: '',
    destinationTime: '',
    revision: '',
    speed: '',
  }
}

export function upsertTimetableRow(rows: TimetableRow[], trainId: string, state: string): TimetableRow[] {
  const match = rows.findIndex((row) => row.train === trainId)

  if (match === -1) {
    return [...rows, createLiveTimetableRow(trainId, state)]
  }

  return rows.map((row, index) => (
    index === match ? { ...row, state } : row
  ))
}

// A new monitor or alarm row has no time yet: the server stamps it once, in
// lesson time, when the change is finished (session-commands/stamps.ts).
export function formatScenarioTime() {
  return ''
}

export function formatAlarmSummaryTimestamp(time: string) {
  return time
}

export function createMonitorEvent(
  trainId: string,
  message: string,
  value: string,
  tone: MonitorAlarmRow['tone'] = 'yellow',
): MonitorAlarmRow {
  return {
    level: 'S',
    time: formatScenarioTime(),
    asset: `EMU/${trainId}/TRN/OCC`,
    message,
    value,
    tone,
  }
}

// A new alarm is not acknowledged (Ack N) until the operator acknowledges it.
export function createSummaryEvent(event: MonitorAlarmRow, tone: AlarmSummaryRow['tone'] = 'yellow'): AlarmSummaryRow {
  return {
    ack: 'N',
    avl: '',
    mms: 'S',
    timestamp: formatAlarmSummaryTimestamp(event.time),
    asset: event.asset,
    description: event.message,
    value: event.value,
    tone,
  }
}

export function updateScenarioTask(
  tasks: ScenarioTaskState | undefined,
  taskId: ScenarioTaskId,
  complete = true,
): ScenarioTaskState {
  return {
    ...initialScenarioTasks,
    ...tasks,
    [taskId]: complete,
  }
}

export function getScenarioTaskBlocker(
  tasks: ScenarioTaskState | undefined,
  taskId: ScenarioTaskId,
  activeScenarioId?: string,
  targetTrainId?: string,
) {
  const currentTasks = { ...initialScenarioTasks, ...tasks }
  const defaultTrainId = activeScenarioId === 'train-withdrawal'
    ? '312'
    : activeScenarioId === 'train-launch'
      ? '306'
      : '317'
  const trainLabel = (targetTrainId || defaultTrainId) ? `Train ${targetTrainId || defaultTrainId}` : 'the target train'
  const isDoorFault = activeScenarioId === 'door-fault' || activeScenarioId === 'idle' || !activeScenarioId

  if (taskId === 'ackAlarm' && isDoorFault && !currentTasks.selectTrain) {
    return `Select ${trainLabel} before acknowledging its alarm.`
  }

  if (taskId === 'setRoute') {
    if (!currentTasks.selectTrain) {
      return `Select ${trainLabel} before applying route.`
    }

    if (isDoorFault && !currentTasks.ackAlarm) {
      return 'Acknowledge the door fault before applying route.'
    }
  }

  if (taskId === 'dispatchTrain') {
    if (isDoorFault && !currentTasks.ackAlarm) {
      return 'Acknowledge the door fault before dispatch.'
    }

    // SOP fault variants release the held train with IDT, without a new route.
    const releasesWithoutRoute = /^(door-fault-|psd-fault-)/.test(activeScenarioId ?? '')

    if (!currentTasks.setRoute && !releasesWithoutRoute) {
      return 'Apply route command before dispatch.'
    }
  }

  if (taskId === 'completeScenario' && !currentTasks.dispatchTrain) {
    return `Dispatch ${trainLabel} before completing the scenario.`
  }

  return ''
}

export function withScenarioNotice(
  current: OccSessionState,
  text: string,
  tone: ScenarioNoticeTone = 'info',
): OccSessionState {
  return {
    ...current,
    scenarioNotice: { text, tone },
  }
}

export function rejectScenarioAction(
  current: OccSessionState,
  text: string,
  trainId = '317',
  source = 'Scenario Guard',
): OccSessionState {
  const event = createMonitorEvent(trainId, `Command rejected: ${text}`, 'REJECTED', 'red')

  return {
    ...withScenarioNotice(current, text, 'warning'),
    evidenceLog: appendScenarioEvidence(
      current.evidenceLog,
      createScenarioEvidence(source, 'Action rejected', 'rejected', text),
    ),
    eventRows: [event, ...current.eventRows].slice(0, 4),
  }
}

export function completeScenarioTask(
  current: OccSessionState,
  taskId: ScenarioTaskId,
  successText: string,
  source = 'OCC Workflow',
): { allowed: boolean; next: OccSessionState } {
  const blocker = getScenarioTaskBlocker(current.scenarioTasks, taskId, current.activeScenario.id, current.activeScenario.targetTrainId)

  if (blocker) {
    return {
      allowed: false,
      next: rejectScenarioAction(current, blocker),
    }
  }

  return {
    allowed: true,
    next: {
      ...withScenarioNotice(current, successText, taskId === 'completeScenario' ? 'success' : 'info'),
      evidenceLog: appendScenarioEvidence(
        current.evidenceLog,
        createScenarioEvidence(source, scenarioTaskEvidenceLabels[taskId], 'accepted', successText),
      ),
      scenarioStep: Math.max(current.scenarioStep, scenarioTaskStep[taskId]),
      scenarioTasks: updateScenarioTask(current.scenarioTasks, taskId),
    },
  }
}

export function getScenarioStepBlocker(current: OccSessionState, nextStep: number) {
  if (nextStep === 3) {
    return getScenarioTaskBlocker(current.scenarioTasks, 'setRoute', current.activeScenario.id, current.activeScenario.targetTrainId)
  }

  if (nextStep === 4) {
    return getScenarioTaskBlocker(current.scenarioTasks, 'dispatchTrain', current.activeScenario.id, current.activeScenario.targetTrainId)
  }

  if (nextStep >= 5) {
    return getScenarioTaskBlocker(current.scenarioTasks, 'completeScenario', current.activeScenario.id, current.activeScenario.targetTrainId)
  }

  return ''
}
