import { getTrainDoorSummaryStatus } from '../components/train-control/trainCommandState'
import { appendScenarioEvidence, createScenarioEvidence } from '../scenario'
import { getDefinedSignalRouteByLabel } from '../screens/line-map/routeDefinitions'
import { getSignalRouteSetLabels } from '../screens/line-map/signalRouteState'
import { isTrainAtStation } from '../screens/line-map/stationTrains'
import {
  RT1_S655_TO_SKG_LAUNCH_ROUTE_STEPS,
  TRAIN_MARKER_LOWER_ROUTE_Y,
  TRAIN_MARKER_UPPER_ROUTE_Y,
} from '../screens/line-map/trainMovementRoutes'
import type { SessionCommand, SessionCommandResult } from '../session-commands/types'
import type { OccSessionState, TrainState } from '../types'
import { isTrainingScenarioTaskComplete } from './assessment'
import { getTrainingScenarioDefinition } from './definitions'
import { getCurrentLessonTrainId, isLessonScenario } from './lessons'
import { hasLaunchTrainStopped } from './lessonScoring'
import { markRunLedgerStep } from './runLedger'
import { appendTrainingScenarioEvidence } from './runtimeState'
import type {
  TrainingScenarioProcedureTrigger,
  TrainingScenarioRuntimeEvent,
  TrainingScenarioTaskDefinition,
} from './types'

// Train Launch and Train Withdrawal follow the client's procedure document one
// step at a time. After every accepted command the server runs this: a command
// step completes on the trainee's command for the scenario train (checked
// against the state it left), and an observe step completes by itself once the
// simulator reaches that state or reports it (a runtime event, such as
// SALOON_DOORS_CLOSED or ROUTE_NORMALISED). isTriggerMet is the one place that
// maps commands, events and states to steps. Other scenarios have no procedure steps.

const LINE_MAP = 'Monitor 02 Line Map'
const SIMULATOR = 'Simulator'
const RT1_SEGMENT_IDS = new Set(RT1_S655_TO_SKG_LAUNCH_ROUTE_STEPS.slice(0, 2).map((step) => step.segmentId))
const LAUNCH_ROUTE_LABEL = 'Route R655_617'
// NB runs on the upper track of the line map.
const TRACK_MIDDLE_Y = (TRAIN_MARKER_UPPER_ROUTE_Y + TRAIN_MARKER_LOWER_ROUTE_Y) / 2

// What happened: the trainee's command, or a simulator event from inside one.
export type TrainingScenarioProcedureCause = {
  command?: SessionCommand
  event?: TrainingScenarioRuntimeEvent
}

type ProcedureContext = TrainingScenarioProcedureCause & {
  session: OccSessionState
  train?: TrainState
  trainId: string
}

function isRouteSet(session: OccSessionState, routeLabel: string) {
  const signalLabel = getDefinedSignalRouteByLabel(routeLabel)?.signalLabel

  return Boolean(signalLabel && getSignalRouteSetLabels(signalLabel, session.lineMap).includes(routeLabel))
}

function isCommandForTrain(command: SessionCommand | undefined, trainId: string) {
  return Boolean(trainId && command && 'trainId' in command && command.trainId === trainId)
}

function getLaunchRouteStepIndex(train: TrainState | undefined) {
  return RT1_S655_TO_SKG_LAUNCH_ROUTE_STEPS.findIndex((step) => step.segmentId === train?.occupancySegmentId)
}

// Whether the trigger is met now. Command triggers need this command.
function isTriggerMet(
  trigger: TrainingScenarioProcedureTrigger,
  task: TrainingScenarioTaskDefinition,
  { command, event, session, train, trainId }: ProcedureContext,
) {
  const forTrain = isCommandForTrain(command, trainId)
  // Simulator events for the scenario train (training-scenarios/types.ts). Read
  // as plain strings so events added by the movement work need no change here.
  const eventType: string = event && (!('trainId' in event) || event.trainId === trainId) ? event.type : ''
  const eventField = (name: 'platform' | 'routeLabel') => (event as Partial<Record<typeof name, string>> | undefined)?.[name]

  switch (trigger.type) {
    case 'TRAIN_ASSIGNED':
      return Boolean(trainId && train)
    case 'TIMETABLE_ROW_SELECTED':
      return forTrain && command?.type === 'SELECT_TRAIN' && command.view === 'timetable'
    case 'INSPECTOR_OPENED':
      return forTrain && command?.type === 'SELECT_TRAIN' && command.view === 'inspector'
    case 'READINESS_SET':
      return forTrain && command?.type === 'TRAIN_READINESS' && train?.readinessMode === trigger.mode
    case 'PTI_INITIALISED':
      return forTrain && command?.type === 'PTI_INITIALISATION'
    case 'ROUTING_MODE_SET':
      return command?.type === 'SET_ROUTE_MODE' && command.panelCode === trigger.station && command.mode === trigger.mode
    case 'ROUTE_UNFLEETED':
      return command?.type === 'SIGNAL_ROUTE_FLEET'
        && !command.fleet
        && command.routeLabel === trigger.routeLabel
        && session.routeFleetStatuses?.[trigger.routeLabel] === 'Not Fleet'
    case 'ROUTE_UNSET':
      return command?.type === 'SIGNAL_ROUTE'
        && !command.set
        && command.routeLabel === trigger.routeLabel
        && !isRouteSet(session, trigger.routeLabel)
    case 'ROUTE_SET':
      return command?.type === 'SIGNAL_ROUTE'
        && command.set
        && command.routeLabel === trigger.routeLabel
        && isRouteSet(session, trigger.routeLabel)
    case 'ITAMA_SET':
      return forTrain && command?.type === 'ITAMA_CONFIRM' && train?.itamaStatus === trigger.status
    case 'MESSAGE_ACKNOWLEDGED':
      return command?.type === 'SCENARIO_MESSAGE_ACK' && command.messageId === task.id
    case 'TIMES_ISSUED':
      return Boolean(train?.recoveryArrivalIssued && train.recoveryDepartureIssued)
    case 'DEPOT_REACHED':
      // The server's move reached the depot (trainMovement.ts).
      return eventType === 'DEPOT_ENDPOINT_REACHED'
    case 'AT_RT1':
      return Boolean(train?.occupancySegmentId && RT1_SEGMENT_IDS.has(train.occupancySegmentId))
    case 'AT_PLATFORM_NB':
      return Boolean(train && !train.isMoving && train.y < TRACK_MIDDLE_Y && isTrainAtStation(train, trigger.station))
    case 'DOORS_CLOSED':
      // The simulator's door-close event, or its doors commanded closed (they
      // show CLOSED/LOCKED moments later); a train with no open doors to close
      // shows CLOSED/LOCKED already.
      return eventType === 'SALOON_DOORS_CLOSED'
        || (train as { saloonDoorsCloseAt?: number } | undefined)?.saloonDoorsCloseAt !== undefined
        || Boolean(train && !('saloonDoorsOpenAt' in train) && getTrainDoorSummaryStatus(train.doorFailureState ?? 'NORMAL') === 'CLOSED/LOCKED')
    case 'ACTION_NEEDED_CLEARED':
      return train?.recoveryPending === false
    case 'DEPARTED':
      // The instant the server starts the train moving off RT1 or PGC NB (its
      // move's departure time), or a launch train already beyond RT1. Train
      // positions are the server's own: a browser cannot move a
      // server-controlled train.
      return Boolean(train && (train.movement?.departedAtSeconds !== undefined || getLaunchRouteStepIndex(train) > 1))
    case 'STOPPED_AT_SKG_NB':
      // The server's move stopped at SKG NB and normalised R655_617.
      return (eventType === 'TRAIN_STOPPED_AT_PLATFORM' && eventField('platform') === 'SKG NB')
        || (eventType === 'ROUTE_NORMALISED' && eventField('routeLabel') === LAUNCH_ROUTE_LABEL)
  }
}

function isObserveTrigger(trigger: TrainingScenarioProcedureTrigger) {
  return ['AT_RT1', 'AT_PLATFORM_NB', 'DOORS_CLOSED', 'ACTION_NEEDED_CLEARED', 'DEPARTED', 'STOPPED_AT_SKG_NB', 'DEPOT_REACHED']
    .includes(trigger.type)
}

function getTaskSource(task: TrainingScenarioTaskDefinition, trigger: TrainingScenarioProcedureTrigger) {
  if (isObserveTrigger(trigger)) {
    return SIMULATOR
  }

  return trigger.type === 'TRAIN_ASSIGNED' ? 'IOS Scenario Runtime' : task.monitor
}

function isTaskDone(session: OccSessionState, taskId: string | undefined) {
  const task = taskId ? getTrainingScenarioDefinition(session.activeScenario.id).tasks.find((item) => item.id === taskId) : undefined

  return !taskId || Boolean(task && isTrainingScenarioTaskComplete(session, task))
}

export function hasTrainingScenarioProcedure(session: OccSessionState) {
  return getTrainingScenarioDefinition(session.activeScenario.id).tasks.some((task) => task.procedure)
}

// Completes every open procedure step whose trigger this command (or the state
// it left) meets, in checklist order.
export function applyTrainingScenarioProcedure(
  after: OccSessionState,
  { command, event }: TrainingScenarioProcedureCause = {},
): OccSessionState {
  if (after.scenarioMode !== 'RUNNING' || !hasTrainingScenarioProcedure(after)) {
    return after
  }

  const definition = getTrainingScenarioDefinition(after.activeScenario.id)
  const done = definition.tasks.reduce((session, task) => {
    const step = task.procedure
    // A lesson step is for its own train; otherwise the scenario train.
    const trainId = task.trainId ?? after.activeScenario.targetTrainId ?? ''
    const train = trainId ? session.trains.find((item) => item.id === trainId) : undefined

    if (!step || isTrainingScenarioTaskComplete(session, task) || !isTaskDone(session, step.after)) {
      return session
    }

    // A launch train's SKG steps wait for the give-back after the train before it.
    if (step.afterStopOf && !hasLaunchTrainStopped(session, step.afterStopOf)) {
      return session
    }

    if (!isTriggerMet(step.on, task, { command, event, session, train, trainId })) {
      return session
    }

    // The ledger records the step now, so a later step that waits for it in
    // this same pass sees it done.
    return markRunLedgerStep(appendTrainingScenarioEvidence(
      session,
      getTaskSource(task, step.on),
      task.label,
      trainId ? `Train ${trainId}: ${task.label}.` : `${task.label}.`,
    ), task.id)
  }, after)
  // A timed lesson's scenario train is the one the trainee is on.
  const lessonTrainId = isLessonScenario(done) ? getCurrentLessonTrainId(done) : undefined

  return lessonTrainId && lessonTrainId !== done.activeScenario.targetTrainId
    ? { ...done, activeScenario: { ...done.activeScenario, targetTrainId: lessonTrainId } }
    : done
}

export type TrainingScenarioMessage = {
  from: string
  id: string
  text: string
  trainId: string
}

// A simulated message waiting for the trainee's Acknowledge (Withdrawal step 5:
// the CSO declares train clear once ITAMA is removed).
export function getPendingTrainingScenarioMessage(session: OccSessionState): TrainingScenarioMessage | undefined {
  const trainId = session.activeScenario.targetTrainId

  if (session.scenarioMode !== 'RUNNING' || !trainId) {
    return undefined
  }

  const task = getTrainingScenarioDefinition(session.activeScenario.id).tasks.find((item) => (
    item.procedure?.on.type === 'MESSAGE_ACKNOWLEDGED'
    && !isTrainingScenarioTaskComplete(session, item)
    && isTaskDone(session, item.procedure.after)
  ))
  const trigger = task?.procedure?.on

  return task && trigger?.type === 'MESSAGE_ACKNOWLEDGED'
    ? { from: trigger.from, id: task.id, text: trigger.text, trainId }
    : undefined
}

export function acknowledgeTrainingScenarioMessage(current: OccSessionState, messageId: string): SessionCommandResult {
  const message = getPendingTrainingScenarioMessage(current)

  if (!message || message.id !== messageId) {
    return { accepted: false, reason: 'No message is waiting to be acknowledged.', session: current }
  }

  return {
    accepted: true,
    session: {
      ...current,
      evidenceLog: appendScenarioEvidence(
        current.evidenceLog,
        createScenarioEvidence(
          LINE_MAP,
          `${message.from} message acknowledged`,
          'accepted',
          `${message.from}, Train ${message.trainId}: ${message.text} Acknowledged.`,
        ),
      ),
      scenarioNotice: { text: `${message.from} message acknowledged for Train ${message.trainId}.`, tone: 'info' },
    },
  }
}
