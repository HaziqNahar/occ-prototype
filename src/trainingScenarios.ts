import { appendScenarioEvidence, createScenarioEvidence } from './scenario'
import {
  createMonitorEvent,
  createSummaryEvent,
} from './scenarioWorkflow'
import { serverNowMs } from './serverTime'
import { transitionRun } from './session-commands/runState'
import { finishSessionChange } from './session-commands/stamps'
import { getBaselineTrainState, initialScenarioTasks } from './sessionState'
import { clearTrainRecovery } from './training-scenarios/actionNeeded'
import { normalizeLineMapRuntimeState } from './screens/line-map/lineMapRuntimeState'
import type {
  OccSessionState,
  ScenarioTaskId,
  TrainState,
} from './types'
import {
  getTrainingScenarioDefinition,
  idleTrainingScenarioDefinition,
  trainingScenarioDefinitions,
} from './training-scenarios/definitions'
import type {
  TrainingScenarioDefinition,
  TrainingScenarioKind,
  TrainingScenarioRuntimeEvent,
  TrainingScenarioRuntimeEventResult,
} from './training-scenarios/types'
import { applyTrainingScenarioProcedure } from './training-scenarios/procedure'
import { isLaunchLessonTrainHandedOver } from './training-scenarios/launchLesson'
import { getLessonTrains } from './training-scenarios/lessons'
import { advanceDoorFaultLesson, markDoorFaultRelease } from './training-scenarios/doorFaultLesson'
import { advanceTimedLesson } from './training-scenarios/timedLesson'
import { advanceTrainMovements } from './training-scenarios/trainMovement'
import {
  revealTrainingScenarioTargetTrain,
} from './training-scenarios/runtimeState'
import {
  DEFAULT_FAULT_LOCATION,
  findFaultPlatformTrain,
  placeFaultTrain,
  resolveFaultText,
} from './training-scenarios/faultLocation'
import type { FaultLocation } from './training-scenarios/faultLocation'
export {
  DEFAULT_FAULT_LOCATION,
  FAULT_STATIONS,
  pickRandomFaultLocation,
  resolveFaultText,
} from './training-scenarios/faultLocation'
export type { FaultLocation } from './training-scenarios/faultLocation'
import {
  bindScenarioTargetForRuntimeEvent,
  getActiveTrainingScenarioTargetTrainId,
  isActiveTrainingScenarioTargetTrain,
} from './training-scenarios/targetSelection'
import {
  completeTrainingScenarioDefinitionTask,
  completeTrainingScenarioTask,
} from './training-scenarios/tasks'
export {
  applyTrainingScenarioWorkflowAction,
  isTrainingScenarioWorkflowActionComplete,
} from './training-scenarios/workflowActions'
export {
  getActiveTrainingScenarioTargetTrainId,
  getTrainingScenarioTrainActionDetail,
  isActiveTrainingScenarioTargetTrain,
} from './training-scenarios/targetSelection'
export {
  completeTrainingScenarioDefinitionTask,
  completeTrainingScenarioTask,
} from './training-scenarios/tasks'

export {
  getTrainingScenarioDefinition,
  idleTrainingScenarioDefinition,
  trainingScenarioDefinitions,
} from './training-scenarios/definitions'
export {
  getTrainingScenarioCompletionBlockers,
  scoreTrainingScenario,
} from './training-scenarios/assessment'
export {
  acknowledgeTrainingScenarioMessage,
  applyTrainingScenarioProcedure,
  getPendingTrainingScenarioMessage,
} from './training-scenarios/procedure'
export type { TrainingScenarioMessage } from './training-scenarios/procedure'
export type {
  TrainingScenarioDefinition,
  TrainingScenarioKind,
  TrainingScenarioRuntimeEvent,
  TrainingScenarioRuntimeEventResult,
  TrainingScenarioScore,
  TrainingScenarioTaskDefinition,
  TrainingScenarioWorkflowAction,
} from './training-scenarios/types'

// The run at the server instant `now`, on lesson time: commanded moves step on
// (training-scenarios/trainMovement.ts), a timed lesson's trains appear, a
// missed line ends the run with Fail and the last train done with Pass
// (timedLesson.ts; doorFaultLesson.ts for the Train Door Fault), and the steps
// those complete are recorded. The server runs this four times a second and before
// each command. Unchanged when nothing is due.
export function advanceTrainingScenarioClock(current: OccSessionState, now: number): OccSessionState {
  const moved = advanceTrainMovements(current, now)
  const afterMoves = moved === current || moved.scenarioMode !== 'RUNNING' ? moved : applyTrainingScenarioProcedure(moved)
  const next = advanceDoorFaultLesson(advanceTimedLesson(afterMoves, now), now)

  return next === afterMoves || next.scenarioMode !== 'RUNNING' ? next : applyTrainingScenarioProcedure(next)
}

// Fault scenarios have one definition per incident (e.g. EHS activation, PSD obstructed).
export function findTrainingScenarioDefinition(kind: TrainingScenarioKind, incident?: string) {
  const normalizedIncident = incident?.trim().toLowerCase()

  return (normalizedIncident
    ? trainingScenarioDefinitions.find((item) => item.kind === kind && item.incident.toLowerCase() === normalizedIncident)
    : undefined)
    ?? trainingScenarioDefinitions.find((item) => item.kind === kind)
    ?? trainingScenarioDefinitions[1]
}

// Load: the scenario, its train and its place are chosen and the run waits
// for Start. Nothing of the incident is shown yet: no alarm, the fault train
// still runs in the timetable, and the notice does not name the incident.
export function createTrainingScenarioLoadSession(
  current: OccSessionState,
  kind: TrainingScenarioKind,
  incident?: string,
  options: { faultLocation?: FaultLocation } = {},
): OccSessionState {
  const definition = findTrainingScenarioDefinition(kind, incident)
  // Fault scenarios happen at a location: a held train at a station platform.
  const faultLocation = definition.fault || definition.heldAtStation
    ? options.faultLocation ?? DEFAULT_FAULT_LOCATION
    : undefined
  const targetTrainId = faultLocation?.trainId ?? getInitialTrainingScenarioTargetTrainId(current, definition)
  // A fault train is not pre-selected: finding it from the alarm is part of the exercise.
  const selectedTrainId = faultLocation
    ? current.selectedTrainId
    : targetTrainId
      ?? (definition.noTargetTrain || definition.kind === 'TRAIN_WITHDRAWAL' || definition.kind === 'TRAIN_LAUNCH'
        ? current.selectedTrainId
        : definition.defaultTargetTrainId)
  const resolve = (text: string) => resolveFaultText(text, faultLocation)

  return {
    ...current,
    activeScenario: {
      duration: definition.duration,
      ...(faultLocation ? { faultLocation: { station: faultLocation.station, track: faultLocation.track } } : {}),
      id: definition.id,
      incident: definition.incident,
      target: resolve(definition.target),
      ...(targetTrainId ? { targetTrainId } : {}),
      title: definition.title,
    },
    evidenceLog: appendScenarioEvidence(
      [],
      createScenarioEvidence(
        'IOS Scenario Control',
        `${definition.title} loaded`,
        'info',
        resolve(definition.objective),
      ),
    ),
    scenarioNotice: {
      text: `${definition.title} loaded. Wait for your trainer to start the run.`,
      tone: 'info' as const,
    },
    scenarioRevision: (current.scenarioRevision ?? 0) + 1,
    scenarioStep: 0,
    scenarioTasks: initialScenarioTasks,
    selectedTrainId,
  }
}

// Start: the incident happens. The scenario train is revealed, a fault train
// stops at its platform with its fault, the incident alarm is raised and the
// trainee is told what to do. Every fault scenario is armed here, so the
// response time counts from the alarm.
export function armTrainingScenario(current: OccSessionState, now: number): OccSessionState {
  const definition = getTrainingScenarioDefinition(current.activeScenario.id)
  const location = current.activeScenario.faultLocation
  const loadedTargetTrainId = current.activeScenario.targetTrainId
  // A train already at the fault platform has the fault where it stands: a
  // second train is never put on its block.
  const standingTrainId = location && loadedTargetTrainId
    ? findFaultPlatformTrain(current.trains, { station: location.station, track: location.track, trainId: loadedTargetTrainId })
    : undefined
  const targetTrainId = standingTrainId ?? loadedTargetTrainId
  const faultLocation: FaultLocation | undefined = location && targetTrainId
    ? { station: location.station, track: location.track, trainId: targetTrainId }
    : undefined
  const displayTargetTrainId = targetTrainId
    ?? (definition.noTargetTrain
      ? 'LINE'
      : definition.kind === 'TRAIN_WITHDRAWAL' || definition.kind === 'TRAIN_LAUNCH'
        ? 'PENDING'
        : definition.defaultTargetTrainId)
  const injected = injectTrainingScenarioFault(
    revealTrainingScenarioTargetTrain(current.trains, targetTrainId),
    definition,
    targetTrainId,
  )
  const trains = faultLocation ? placeFaultTrain(injected, faultLocation, now) : injected
  const resolve = (text: string) => resolveFaultText(text, faultLocation)
  const armedEvent = createMonitorEvent(
    displayTargetTrainId,
    `IOS scenario armed: ${definition.title}`,
    'ARMED',
    'yellow',
  )
  const faultEvent = definition.fault
    ? {
        ...createMonitorEvent(displayTargetTrainId, resolve(definition.fault.alarm.description), definition.fault.alarm.value, 'red'),
        asset: resolve(definition.fault.alarm.asset),
      }
    : undefined
  const events = faultEvent ? [faultEvent, armedEvent] : [armedEvent]
  // The real Alarms monitor has no "IOS scenario armed" row; the trainer keeps it in the evidence log.
  const summaryRows = faultEvent
    ? [{ ...createSummaryEvent(faultEvent, 'red'), scenarioAlarm: true }]
    : []

  return {
    ...current,
    ...(standingTrainId ? { activeScenario: { ...current.activeScenario, targetTrainId: standingTrainId } } : {}),
    alarmSummaryRows: [...summaryRows, ...current.alarmSummaryRows].slice(0, 12),
    eventRows: [...events, ...current.eventRows].slice(0, 4),
    evidenceLog: appendScenarioEvidence(
      current.evidenceLog,
      createScenarioEvidence('IOS Scenario Control', `${definition.title} armed`, 'info', resolve(definition.objective)),
    ),
    scenarioNotice: {
      text: getTrainingScenarioArmNotice(definition, faultLocation),
      tone: 'info' as const,
    },
    trains,
  }
}

// A loaded and started scenario in one go (Load then Start through the run's
// phase code, rows stamped as the server does), for callers that need a
// running scenario at once.
export function createTrainingScenarioStartSession(
  current: OccSessionState,
  kind: TrainingScenarioKind,
  incident?: string,
  options: { faultLocation?: FaultLocation; now?: number } = {},
): OccSessionState {
  const now = options.now ?? serverNowMs()
  const loaded = transitionRun(createTrainingScenarioLoadSession(current, kind, incident, options), { timedLesson: false, type: 'LOAD' }, { now })

  return finishSessionChange(current, armTrainingScenario(transitionRun(loaded, { type: 'START' }, { now }), now), { now })
}

// The fault train stops where it is; door faults also put its saloon doors into alarm.
function injectTrainingScenarioFault(
  trains: TrainState[],
  definition: TrainingScenarioDefinition,
  targetTrainId: string | undefined,
): TrainState[] {
  if (!definition.fault || !targetTrainId) {
    return trains
  }

  return trains.map((train) => (
    train.id === targetTrainId
      ? {
          ...train,
          ...(definition.fault?.trainDoorFault ? { doorFailureState: 'FAULT_ALARM' as const } : {}),
          isMoving: false,
          status: 'HOLD' as const,
        }
      : train
  ))
}

export function getTrainingScenarioArmNotice(definition: TrainingScenarioDefinition, faultLocation?: FaultLocation) {
  if (definition.armNotice) {
    return resolveFaultText(definition.armNotice, faultLocation)
  }

  if (definition.fault) {
    return `${definition.title}: ${resolveFaultText(definition.fault.alarm.description, faultLocation)}. Respond as per SOP.`
  }

  return `${definition.title} armed for Train ${definition.defaultTargetTrainId}.`
}

function getInitialTrainingScenarioTargetTrainId(
  _current: OccSessionState,
  definition: TrainingScenarioDefinition,
) {
  if (definition.noTargetTrain || definition.kind === 'TRAIN_LAUNCH') {
    return undefined
  }

  if (definition.kind === 'TRAIN_WITHDRAWAL') {
    return undefined
  }

  return definition.defaultTargetTrainId
}

// Stop: the run ends and the timetable runs live again. Signal routes clear;
// timetable trains keep running.
// Moves, hand-set destinations and routing modes are part of the run: Stop
// clears them with it. The phase and clock go back by runState's STOP.
export function resetTrainingScenarioRuntime(current: OccSessionState, now = serverNowMs()): OccSessionState {
  const lineMap = normalizeLineMapRuntimeState(current.lineMap)
  const stopped = transitionRun(current, { type: 'STOP' }, { now })

  return {
    ...stopped,
    routeControlModes: {},
    activeScenario: {
      duration: idleTrainingScenarioDefinition.duration,
      id: idleTrainingScenarioDefinition.id,
      incident: idleTrainingScenarioDefinition.incident,
      target: idleTrainingScenarioDefinition.target,
      title: idleTrainingScenarioDefinition.title,
    },
    evidenceLog: [],
    scenarioNotice: {
      text: 'Scenario runtime reset. Signal routes cleared and timetable state preserved.',
      tone: 'info',
    },
    scenarioRevision: (current.scenarioRevision ?? 0) + 1,
    selectedTrainId: '317',
    scenarioStep: 0,
    scenarioTasks: initialScenarioTasks,
    lineMap: {
      ...lineMap,
      routeSegments: {},
    },
    routeFleetStatuses: {},
    trains: resetTrainingScenarioTrainCommandState(current, getLessonTrains(current).map((train) => train.trainId)),
  }
}

// A lesson train not yet handed over to the timetable (a withdrawal train is
// never handed over) leaves the map and gets
// its roster train and schedule numbers back (it was launched as 0 / 0). One
// handed over at SKG NB stays and runs on as its timetable service.
function resetTrainingScenarioTrainCommandState(current: OccSessionState, launchTrainIds: readonly string[]): TrainState[] {
  return current.trains.map((train) => {
    const launchTrain = launchTrainIds.includes(train.id)
    const handedOver = launchTrain && (train.timetablePlayback === true || isLaunchLessonTrainHandedOver(current, train.id))
    const clearLaunchTrain = launchTrain && !handedOver
    const baselineLaunchTrain = clearLaunchTrain ? getBaselineTrainState(current.timetableName, train.id) : undefined
    const next: TrainState = {
      ...clearTrainRecovery(train),
      ...(baselineLaunchTrain
        ? { scheduleNumber: baselineLaunchTrain.scheduleNumber, trainNumber: baselineLaunchTrain.trainNumber }
        : {}),
      ...(clearLaunchTrain ? { isMoving: false, lineMapVisible: false, status: 'WAIT' as const } : {}),
      ...(handedOver ? { timetablePlayback: true } : {}),
      doorFailureState: undefined,
      itamaAuthorisedPreparationConfirmed: false,
      itamaGranted: true,
      itamaNotAuthorisedPreparationConfirmed: false,
      itamaStatus: 'GRANTED',
      readinessMode: 'MAINLINE_SERVICE',
    }

    if (clearLaunchTrain) {
      delete next.occupancySegmentId
    }

    // A commanded move stops where it is; a hand-set destination is forgotten.
    if (next.movement) {
      next.isMoving = false
    }

    delete next.movement
    delete next.arrivalDestination
    return next
  })
}

export function applyTrainingScenarioRuntimeEvent(
  current: OccSessionState,
  event: TrainingScenarioRuntimeEvent,
): TrainingScenarioRuntimeEventResult {
  const definition = getTrainingScenarioDefinition(current.activeScenario.id)

  if (definition.id === 'idle') {
    return { allowed: true, completedTaskIds: [], next: current }
  }

  const targetBinding = bindScenarioTargetForRuntimeEvent(current, event)

  if (!targetBinding.allowed) {
    return { allowed: false, completedTaskIds: [], next: targetBinding.next }
  }

  const scenarioSession = targetBinding.next
  const trainId = 'trainId' in event ? event.trainId : getActiveTrainingScenarioTargetTrainId(scenarioSession)

  if ('trainId' in event && !isActiveTrainingScenarioTargetTrain(scenarioSession, event.trainId)) {
    return { allowed: true, completedTaskIds: [], next: current }
  }

  const taskIds = getRuntimeEventTrainingTaskIds(scenarioSession, definition.kind, event)
  const scenarioTaskIds = getRuntimeEventScenarioTaskIds(scenarioSession, definition.kind, event)
  let next = scenarioSession
  const completedTaskIds: string[] = []

  for (const taskId of taskIds) {
    const result = completeTrainingScenarioDefinitionTask(next, taskId, event.source, {
      allowRuntimeOnly: true,
    })

    if (!result.allowed) {
      return { allowed: false, completedTaskIds, next: result.next }
    }

    next = result.next
    completedTaskIds.push(taskId)
  }

  for (const taskId of scenarioTaskIds) {
    const result = completeTrainingScenarioTask(
      next,
      taskId,
      getRuntimeEventScenarioTaskDetail(event, trainId),
      event.source,
    )

    if (!result.allowed) {
      return { allowed: false, completedTaskIds, next: result.next }
    }

    next = result.next
    completedTaskIds.push(taskId)
  }

  // Train Door Fault: an accepted release of the faulted train itself is what
  // marks it away (doorFaultLesson.ts). The event's own train, already checked
  // to be the scenario's train above.
  if ('trainId' in event && scenarioTaskIds.includes('dispatchTrain')) {
    next = markDoorFaultRelease(next, event.trainId)
  }

  const trainSelectionNotice = event.type === 'TRAIN_SELECTED'
    && isActiveTrainingScenarioTargetTrain(next, event.trainId)
    ? getTrainingScenarioTrainSelectionNotice(definition, event.trainId)
    : undefined

  // Train Launch / Withdrawal steps the simulator reports with this event.
  const procedural = applyTrainingScenarioProcedure(next, { event })

  return {
    allowed: true,
    completedTaskIds,
    next: trainSelectionNotice
      ? { ...procedural, scenarioNotice: trainSelectionNotice }
      : procedural,
  }
}

function getTrainingScenarioTrainSelectionNotice(
  definition: TrainingScenarioDefinition,
  trainId: string,
) {
  if (definition.kind === 'TRAIN_LAUNCH') {
    return { text: `Train ${trainId} selected for launch.`, tone: 'info' as const }
  }

  if (definition.kind === 'TRAIN_WITHDRAWAL' || definition.kind === 'UNSCHEDULED_WITHDRAWAL') {
    return { text: `Train ${trainId} selected for withdrawal.`, tone: 'info' as const }
  }

  return { text: `Train ${trainId} selected for door fault response.`, tone: 'info' as const }
}

export function applyTrainingScenarioTrainSelection(
  current: OccSessionState,
  source: string,
  trainId: string,
): TrainingScenarioRuntimeEventResult {
  return applyTrainingScenarioRuntimeEvent(current, {
    source,
    trainId,
    type: 'TRAIN_SELECTED',
  })
}

function getRuntimeEventTrainingTaskIds(
  session: OccSessionState,
  kind: TrainingScenarioKind,
  event: TrainingScenarioRuntimeEvent,
): readonly string[] {
  // Train Launch and Train Withdrawal: the procedure steps complete in
  // procedure.ts; only the trainer's Review step completes here.
  if (kind === 'TRAIN_LAUNCH' || kind === 'TRAIN_WITHDRAWAL') {
    return event.type === 'SCENARIO_REVIEWED'
      ? getTrainingScenarioDefinition(session.activeScenario.id).tasks
        .filter((task) => task.mappedTaskId === 'completeScenario')
        .map((task) => task.id)
      : []
  }

  // Fault, disruption and unscheduled withdrawal scenarios: each task declares which live event completes it.
  return getTrainingScenarioDefinition(session.activeScenario.id).tasks
    .filter((task) => {
      switch (event.type) {
        case 'TRAIN_SELECTED':
          return task.mappedTaskId === 'selectTrain'
        case 'ALARM_ACKNOWLEDGED':
          return task.mappedTaskId === 'ackAlarm'
        case 'ROUTE_SET':
          return task.mappedTaskId === 'setRoute'
        case 'SCENARIO_REVIEWED':
          return task.mappedTaskId === 'completeScenario'
        case 'TRAIN_HOLD_APPLIED':
          return task.completesOnHold === true
        case 'DOOR_COMMAND_CONFIRMED':
          return Boolean(
            task.doorCommandLabels?.includes(event.commandLabel)
            || task.doorSummaryStatuses?.includes(event.summaryStatus),
          )
        default:
          return false
      }
    })
    .map((task) => task.id)
}

function getRuntimeEventScenarioTaskIds(
  session: OccSessionState,
  kind: TrainingScenarioKind,
  event: TrainingScenarioRuntimeEvent,
): readonly ScenarioTaskId[] {
  if ((kind === 'DOOR_FAULT' || kind === 'PSD_FAULT') && event.type === 'DOOR_COMMAND_CONFIRMED' && event.commandLabel === 'Authorize Movement') {
    return ['dispatchTrain']
  }

  // Launch and Withdrawal keep the run's selected / route / dispatched flags
  // (the line map and step timings use them) next to their procedure steps.
  if (kind === 'TRAIN_LAUNCH' || kind === 'TRAIN_WITHDRAWAL') {
    const flag: ScenarioTaskId | undefined = event.type === 'TRAIN_SELECTED'
      ? 'selectTrain'
      : event.type === 'ROUTE_SET' && (kind === 'TRAIN_WITHDRAWAL' || event.routeLabel === 'Route R655_617')
        ? 'setRoute'
        : event.type === 'DEPARTURE_TIME_CONFIRMED' ? 'dispatchTrain' : undefined

    return flag && !session.scenarioTasks[flag] ? [flag] : []
  }

  if (event.type === 'DEPARTURE_TIME_CONFIRMED') {
    return ['dispatchTrain']
  }

  return []
}

function getRuntimeEventScenarioTaskDetail(event: TrainingScenarioRuntimeEvent, trainId: string) {
  switch (event.type) {
    case 'DEPARTURE_TIME_CONFIRMED':
      return `Departure time confirmed for Train ${trainId}${event.routeLabel ? ` on ${event.routeLabel}` : ''}.`
    case 'DOOR_COMMAND_CONFIRMED':
      return `Door command confirmed for Train ${trainId}: ${event.commandLabel}.`
    default:
      return `Scenario event accepted for Train ${trainId}: ${event.type}.`
  }
}
