import type {
  AlarmSummaryRow,
  MonitorAlarmRow,
  OccSessionState,
  RouteControlMode,
  ScenarioTaskId,
  TrainReadinessMode,
} from '../types'

export type TrainingScenarioKind =
  | 'TRAIN_LAUNCH'
  | 'TRAIN_WITHDRAWAL'
  | 'DOOR_FAULT'
  | 'PSD_FAULT'
  | 'SERVICE_DISRUPTION'
  | 'UNSCHEDULED_WITHDRAWAL'

export type TrainingScenarioTaskDefinition = {
  // Comms catalog message ids that must all be logged from the Calls panel.
  commsMessageIds?: readonly string[]
  // Completed when the target train is held (line-map HII command or Train Hold dialog).
  completesOnHold?: boolean
  critical?: boolean
  // Completed by a confirmed train door command with one of these labels or summary statuses.
  doorCommandLabels?: readonly string[]
  doorSummaryStatuses?: readonly string[]
  evidenceKeywords?: readonly string[]
  id: string
  label: string
  mappedTaskId?: ScenarioTaskId
  monitor: string
  // A step of the client's procedure document (Train Launch, Train Withdrawal):
  // what completes it, and the step that must be done first (procedure.ts).
  procedure?: TrainingScenarioProcedureStep
  runtimeOnly?: boolean
  // The lesson train this step is for (a lesson with several trains); without
  // it the step is for the scenario's target train.
  trainId?: string
  weight: number
}

// What completes a procedure step. Command steps complete on the trainee's
// command for the scenario train; observe steps complete by themselves when
// the simulator reaches that state.
export type TrainingScenarioProcedureTrigger =
  // The scenario train is chosen (the trainer assigns it, or its timetable row is clicked).
  | { type: 'TRAIN_ASSIGNED' }
  | { type: 'TIMETABLE_ROW_SELECTED' }
  | { type: 'INSPECTOR_OPENED' }
  | { mode: TrainReadinessMode; type: 'READINESS_SET' }
  | { type: 'PTI_INITIALISED' }
  | { mode: RouteControlMode; station: string; type: 'ROUTING_MODE_SET' }
  | { routeLabel: string; type: 'ROUTE_UNFLEETED' }
  | { routeLabel: string; type: 'ROUTE_UNSET' }
  | { routeLabel: string; type: 'ROUTE_SET' }
  | { status: 'GRANTED' | 'NOT_GRANTED'; type: 'ITAMA_SET' }
  // A simulated message the trainee acknowledges (Withdrawal step 5).
  | { from: string; text: string; type: 'MESSAGE_ACKNOWLEDGED' }
  // An Arrival Time and a Departure Time issued for the train after the step before.
  | { type: 'TIMES_ISSUED' }
  | { type: 'DEPOT_REACHED' }
  // Observe steps.
  | { type: 'AT_RT1' }
  | { station: string; type: 'AT_PLATFORM_NB' }
  | { type: 'DOORS_CLOSED' }
  | { type: 'ACTION_NEEDED_CLEARED' }
  | { type: 'DEPARTED' }
  | { type: 'STOPPED_AT_SKG_NB' }

export type TrainingScenarioProcedureStep = {
  // Task id of the step that must be complete first.
  after?: string
  // Launch lessons: this lesson train's steps (SKG Manual, UNFLEET, UNSET) wait
  // until the train before it has stopped at SKG NB and the system has given
  // SKG back to Auto. Set on the step as written; lessonTasks turns it into
  // afterStopOf for each later train.
  afterPreviousGiveBack?: boolean
  afterStopOf?: string
  on: TrainingScenarioProcedureTrigger
}

// The incident raised on the GWS when a fault scenario is armed.
export type TrainingScenarioFault = {
  alarm: {
    asset: string
    description: string
    value: string
  }
  // The PSD indicator at the fault location blinks on the line map.
  psdIndicator?: boolean
  // Puts the target train's saloon doors into FAULT_ALARM for the door command flow.
  trainDoorFault?: boolean
}

export type TrainingScenarioDefinition = {
  // Shown to the trainee when the scenario is armed; may use {train}, {station} and {bound}.
  armNotice?: string
  defaultTargetTrainId: string
  duration: string
  fault?: TrainingScenarioFault
  // Happens at a station platform without a fault alarm: the train is placed and held there.
  heldAtStation?: boolean
  id: string
  incident: string
  kind: TrainingScenarioKind
  // A line-wide incident with no scenario train (e.g. a service disruption).
  noTargetTrain?: boolean
  objective: string
  target: string
  tasks: readonly TrainingScenarioTaskDefinition[]
  title: string
}

export type TrainingScenarioScore = {
  completedCriticalTasks: number
  completedTasks: number
  criticalTasks: number
  // FAIL: a lesson's Fail line was missed or (Assessment) a wrong command was
  // made. STOPPED: the trainer ended the run with steps open.
  result: 'IN PROGRESS' | 'PASS' | 'FAIL' | 'STOPPED'
  taskResults: Array<TrainingScenarioTaskDefinition & { complete: boolean }>
  totalTasks: number
}

// Trainer shortcuts. The Launch and Withdrawal ones were retired when those
// scenarios got one checklist step per procedure step.
export type TrainingScenarioWorkflowAction =
  | 'INJECT_DOOR_FAULT'
  | 'ACKNOWLEDGE_DOOR_FAULT'
  | 'APPLY_DOOR_FAULT_PROCEDURE'
  | 'AUTHORISE_DOOR_FAULT_RECOVERY'
  | 'COMPLETE_DOOR_FAULT_REVIEW'

export type TrainingScenarioRuntimeEvent =
  | { source: string; trainId: string; type: 'TRAIN_SELECTED' }
  | { routeLabel: string; source: string; trainId: string; type: 'ROUTE_SET' }
  | { platformSiding: string; source: string; station: string; trainId: string; type: 'ARRIVAL_DESTINATION_SET' }
  | { routeLabel?: string; source: string; trainId: string; type: 'DEPARTURE_TIME_CONFIRMED' }
  | { routeLabel: string; source: string; trainId: string; type: 'DEPOT_ENDPOINT_REACHED' }
  // Train Launch step 13: the launch train stopped at SKG NB (platform 'SKG NB')
  // with its doors open, and R655_617 normalised behind it.
  | { platform: string; routeLabel: string; source: string; trainId: string; type: 'TRAIN_STOPPED_AT_PLATFORM' }
  | { routeLabel: string; source: string; trainId: string; type: 'ROUTE_NORMALISED' }
  // Train Withdrawal step 3: Mainline Off Service closes the doors (shown
  // CLOSED/LOCKED after a short delay).
  | { source: string; trainId: string; type: 'SALOON_DOORS_CLOSED' }
  | { source: string; trainId: string; type: 'ALARM_ACKNOWLEDGED' }
  | { source: string; trainId: string; type: 'TRAIN_HOLD_APPLIED' }
  | { commandLabel: string; source: string; summaryStatus: string; trainId: string; type: 'DOOR_COMMAND_CONFIRMED' }
  | { source: string; type: 'SCENARIO_REVIEWED' }

export type TrainingScenarioRuntimeEventResult = {
  allowed: boolean
  completedTaskIds: string[]
  next: OccSessionState
}

export type TrainingScenarioWorkflowDefinition = {
  kind: TrainingScenarioKind
  lineMapAction?: TrainingScenarioWorkflowAction
  message: string
  scenarioTaskIds?: readonly ScenarioTaskId[]
  summaryTone?: AlarmSummaryRow['tone']
  taskIds: readonly string[]
  tone?: MonitorAlarmRow['tone']
  value: string
}
