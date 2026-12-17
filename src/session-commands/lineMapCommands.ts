import { getStationPanelTrain, isTrainAtStation } from '../screens/line-map/stationTrains'
import { prependAlarmRows } from '../alarmAcknowledgement'
import type { InspectorPage, TrainAuxiliaryView } from '../components/train-control/trainControlTypes'
import {
  getTrainDoorCommandLabel,
  getTrainDoorStateAfterCommand,
  getTrainDoorSummaryStatus,
  getTrainReadinessModeFromCommand,
} from '../components/train-control/trainCommandState'
import type { TrainDoorCommand } from '../components/train-control/trainCommandState'
import { appendScenarioEvidence, createScenarioEvidence } from '../scenario'
import { createMonitorEvent, createSummaryEvent, upsertTimetableRow } from '../scenarioWorkflow'
import { updateTrainDelay } from '../trainDelay'
import { updateLineMapRouteState } from '../screens/line-map/lineMapRouteState'
import { commandData, lowerSignals, upperSignals } from '../screens/line-map/model'
import type { LineMapSignalData } from '../screens/line-map/model'
import {
  applySignalRouteSetSession,
  applySignalRouteUnsetSession,
  getSignalRouteTargetTrainForSession,
  hasSignalRouteCommand,
} from '../screens/line-map/signalRouteCommands'
import {
  applyTrainingScenarioRuntimeEvent,
  applyTrainingScenarioTrainSelection,
  getActiveTrainingScenarioTargetTrainId,
  getTrainingScenarioDefinition,
  isActiveTrainingScenarioTargetTrain,
} from '../trainingScenarios'
import {
  isRecoveryScenarioKind,
  recordTrainRecoveryTime,
  restartTrainRecoveryTimes,
  startTrainRecovery,
  updateSessionTrain,
} from '../training-scenarios/actionNeeded'
import { isFleetControlAvailable, setRouteFleetStatus } from '../training-scenarios/fleetRoutes'
import { formatWrongChoiceReason, getWrongChoiceAlert, getWrongChoiceMode } from '../training-scenarios/wrongChoiceAlerts'
import { closeScenarioTrainSaloonDoors } from '../components/train-control/scenarioTrainDisplay'
import { getTimetableClockSeconds } from '../timetableClockState'
import { isTimedLesson } from '../training-scenarios/timedLesson'
import { addTrainerPopup, getManualRoutingPopup } from '../training-scenarios/trainerPopups'
import { startTrainDeparture } from '../training-scenarios/trainMovement'
import type {
  AlarmSummaryRow,
  MonitorAlarmRow,
  OccSessionState,
  RouteControlMode,
  ScenarioNoticeTone,
  TrainCommand,
  TrainDirection,
  TrainState,
  TrainStatus,
} from '../types'
import type { ItamaStep, SessionCommand, SessionCommandResult, TrainSelectionView } from './types'

// Monitor 02 Line Map commands: train selection, inspector, ITAMA, door, hold,
// SCADA commands, signal routes and manual departures.

const LINE_MAP = 'Monitor 02 Line Map'
const TRAIN_CONTROL = 'Line Map Train Control'

const accepted = (session: OccSessionState): SessionCommandResult => ({ accepted: true, session })
const refused = (session: OccSessionState): SessionCommandResult => ({
  accepted: false,
  reason: session.scenarioNotice.text,
  session,
})

// A command the lesson refuses changes nothing (OCC-03): the session stays as
// it was before the command, so the trainee keeps the last confirmed state.
// Only what the refusal itself adds stays: its notice, its "Action rejected"
// evidence and its "Command rejected" event row. `attempted` is the session
// the command would have made, `rejected` the refusal built on it.
function refusedAsBefore(current: OccSessionState, attempted: OccSessionState, rejected: OccSessionState): SessionCommandResult {
  const attemptedEvidence = new Set(attempted.evidenceLog)
  const attemptedEvents = new Set(attempted.eventRows)
  const addedEvidence = rejected.evidenceLog.filter((row) => !attemptedEvidence.has(row))
  const addedEvents = rejected.eventRows.filter((row) => !attemptedEvents.has(row))

  return refused({
    ...current,
    eventRows: [...addedEvents, ...current.eventRows].slice(0, 4),
    evidenceLog: addedEvidence.reduceRight((log, row) => appendScenarioEvidence(log, row), current.evidenceLog),
    runLedger: rejected.runLedger,
    scenarioNotice: rejected.scenarioNotice,
  })
}

// A wrong Launch / Withdrawal choice (training-scenarios/wrongChoiceAlerts.ts).
// In 'block' mode it is refused with the alert as the reason, and
// applySessionCommand records the refusal; in 'allow' mode it is applied and
// recorded here as a wrong action.
function guardWrongChoice(current: OccSessionState, command: SessionCommand, apply: () => SessionCommandResult): SessionCommandResult {
  const alert = getWrongChoiceAlert(current, command)

  if (!alert) {
    return apply()
  }

  const reason = formatWrongChoiceReason(alert)

  if (getWrongChoiceMode() === 'block') {
    return { accepted: false, reason, session: current }
  }

  const result = apply()

  return result.accepted
    ? {
        ...result,
        session: {
          ...result.session,
          evidenceLog: appendScenarioEvidence(
            result.session.evidenceLog,
            createScenarioEvidence('Scenario Guard', 'Action rejected', 'rejected', reason),
          ),
        },
      }
    : result
}

function prependEvent(current: OccSessionState, event: MonitorAlarmRow, summaryTone?: AlarmSummaryRow['tone'] | null) {
  return {
    alarmSummaryRows: summaryTone === null
      ? current.alarmSummaryRows
      : prependAlarmRows([createSummaryEvent(event, summaryTone)], current.alarmSummaryRows),
    eventRows: [event, ...current.eventRows].slice(0, 4),
  }
}

function targetNotice(session: OccSessionState, trainId: string, onTarget: string, offTarget: string) {
  return isActiveTrainingScenarioTargetTrain(session, trainId)
    ? { text: onTarget, tone: 'info' as const }
    : { text: `${offTarget} ${getActiveTrainingScenarioTargetTrainId(session)}.`, tone: 'warning' as const }
}

export function selectTrain(
  current: OccSessionState,
  trainId: string,
  view: TrainSelectionView,
  page: InspectorPage = 'information',
): SessionCommandResult {
  const source = view === 'timetable' ? 'Monitor 03 Timetable' : LINE_MAP
  const selection = applyTrainingScenarioTrainSelection(current, source, trainId)

  if (!selection.allowed) {
    return refused(selection.next)
  }

  const selected = selection.next
  const title = selected.activeScenario.title

  switch (view) {
    case 'timetable':
      return accepted({ ...selected, selectedTrainId: trainId })
    case 'itama':
      return accepted({
        ...selected,
        evidenceLog: appendScenarioEvidence(
          selected.evidenceLog,
          createScenarioEvidence(LINE_MAP, 'ITAMA opened', 'info', `ITAMA status opened for Train ${trainId}.`),
        ),
        scenarioNotice: targetNotice(
          selected,
          trainId,
          `Train ${trainId} ITAMA status opened for ${title}.`,
          `ITAMA status opened for Train ${trainId}. Scenario target remains Train`,
        ),
        selectedTrainId: trainId,
      })
    case 'inspector':
      return accepted({
        ...selected,
        evidenceLog: appendScenarioEvidence(
          selected.evidenceLog,
          createScenarioEvidence(LINE_MAP, `Inspector ${page} opened`, 'info', `Inspecting page opened for Train ${trainId}.`),
        ),
        scenarioNotice: targetNotice(
          selected,
          trainId,
          `Train ${trainId} inspector ${page} page opened for ${title}.`,
          `Train ${trainId} inspector opened. Active scenario target remains Train`,
        ),
        selectedTrainId: trainId,
      })
    case 'menu':
    default:
      return accepted({
        ...selected,
        scenarioNotice: targetNotice(
          selected,
          trainId,
          `Train ${trainId} command menu opened for ${title}.`,
          `Train ${trainId} command menu opened. Active scenario target remains Train`,
        ),
        selectedTrainId: trainId,
      })
  }
}

const TRAIN_VIEWS: Record<TrainAuxiliaryView, {
  action: string
  message: (trainId: string) => string
  notice: (trainId: string) => string
  noticeTone: ScenarioNoticeTone
  summaryTone?: AlarmSummaryRow['tone']
  tone: MonitorAlarmRow['tone']
  value: string
}> = {
  alarms: {
    action: 'Train alarm list opened',
    message: (trainId) => `Train ${trainId}: Active alarms opened`,
    notice: (trainId) => `Train ${trainId} active alarm list opened from line map.`,
    noticeTone: 'warning',
    summaryTone: 'red',
    tone: 'red',
    value: 'ALARM LIST',
  },
  cctv: {
    action: 'Restricted CCTV selected',
    message: (trainId) => `Train ${trainId}: Restricted CCTV request`,
    notice: (trainId) => `Restricted CCTV request opened for Train ${trainId}.`,
    noticeTone: 'info',
    tone: 'yellow',
    value: 'CCTV',
  },
  details: {
    action: 'Train details opened',
    message: (trainId) => `Train ${trainId}: Details page opened`,
    notice: (trainId) => `Train ${trainId} details page opened.`,
    noticeTone: 'info',
    tone: 'yellow',
    value: 'DETAILS',
  },
  'pec-reset': {
    action: 'PEC reset requested',
    message: (trainId) => `Train ${trainId}: PEC Reset All request`,
    notice: (trainId) => `PEC Reset All request prepared for Train ${trainId}. No reset applied.`,
    noticeTone: 'warning',
    summaryTone: 'yellow',
    tone: 'orange',
    value: 'PEC RESET',
  },
  pis: {
    action: 'Restricted PIS selected',
    message: (trainId) => `Train ${trainId}: Restricted PIS request`,
    notice: (trainId) => `Restricted PIS request opened for Train ${trainId}.`,
    noticeTone: 'info',
    tone: 'yellow',
    value: 'PIS',
  },
  regulation: {
    action: 'Regulation parameters opened',
    message: (trainId) => `Train ${trainId}: Regulation parameters opened`,
    notice: (trainId) => `Train ${trainId} regulation parameters opened.`,
    noticeTone: 'info',
    tone: 'yellow',
    value: 'REG PARAM',
  },
}

export function isTrainAuxiliaryView(value: unknown): value is TrainAuxiliaryView {
  return typeof value === 'string' && value in TRAIN_VIEWS
}

export function openTrainView(current: OccSessionState, trainId: string, view: TrainAuxiliaryView): SessionCommandResult {
  const item = TRAIN_VIEWS[view]
  const event = createMonitorEvent(trainId, item.message(trainId), item.value, item.tone)
  const selection = applyTrainingScenarioTrainSelection(current, LINE_MAP, trainId)

  if (!selection.allowed) {
    return refused(selection.next)
  }

  const selected = selection.next

  return accepted({
    ...selected,
    ...prependEvent(selected, event, item.summaryTone ?? null),
    evidenceLog: appendScenarioEvidence(
      selected.evidenceLog,
      createScenarioEvidence(LINE_MAP, item.action, 'info', item.notice(trainId)),
    ),
    scenarioNotice: { text: item.notice(trainId), tone: item.noticeTone },
    selectedTrainId: trainId,
  })
}

const ITAMA_STEPS: Record<ItamaStep, {
  action: string
  detail: (trainId: string) => string
  message: string
  notice: string
  update: (train: OccSessionState['trains'][number]) => OccSessionState['trains'][number]
  value: string
}> = {
  'authorised-preparation': {
    action: 'ITAMA authorised preparation',
    detail: (trainId) => `Train ${trainId} ITAMA authorised preparation confirmed.`,
    message: 'ITAMA AM/CM Authorised Preparation',
    notice: 'ITAMA authorised preparation successful.',
    update: (train) => ({ ...train, itamaAuthorisedPreparationConfirmed: true, itamaNotAuthorisedPreparationConfirmed: false }),
    value: 'OK',
  },
  authorised: {
    action: 'ITAMA authorised confirmation',
    detail: (trainId) => `Train ${trainId} ITAMA status set to GRANTED.`,
    message: 'ITAMA AM/CM Authorised Confirmation',
    notice: 'ITAMA authorised confirmation successful.',
    update: (train) => ({
      ...train,
      itamaAuthorisedPreparationConfirmed: false,
      itamaGranted: true,
      itamaNotAuthorisedPreparationConfirmed: false,
      itamaStatus: 'GRANTED',
    }),
    value: 'GRANTED',
  },
  'not-authorised-preparation': {
    action: 'ITAMA not authorised preparation',
    detail: (trainId) => `Train ${trainId} ITAMA not authorised preparation confirmed.`,
    message: 'ITAMA AM/CM Not Authorised Preparation',
    notice: 'ITAMA not authorised preparation successful.',
    update: (train) => ({ ...train, itamaAuthorisedPreparationConfirmed: false, itamaNotAuthorisedPreparationConfirmed: true }),
    value: 'OK',
  },
  'not-authorised': {
    action: 'ITAMA not authorised confirmation',
    detail: (trainId) => `Train ${trainId} ITAMA status set to NOT GRANTED.`,
    message: 'ITAMA AM/CM Not Authorised Confirmation',
    notice: 'ITAMA not authorised confirmation successful.',
    update: (train) => ({
      ...train,
      itamaAuthorisedPreparationConfirmed: false,
      itamaGranted: false,
      itamaNotAuthorisedPreparationConfirmed: false,
      itamaStatus: 'NOT_GRANTED',
      isMoving: false,
      status: 'WAIT',
    }),
    value: 'NOT GRANTED',
  },
}

export function isItamaStep(value: unknown): value is ItamaStep {
  return typeof value === 'string' && value in ITAMA_STEPS
}

// The Launch / Withdrawal scenario train: Action Needed follows its recovery
// (training-scenarios/actionNeeded.ts).
function isRecoveryScenarioTrain(session: OccSessionState, trainId: string) {
  return isRecoveryScenarioKind(getTrainingScenarioDefinition(session.activeScenario.id).kind)
    && isActiveTrainingScenarioTargetTrain(session, trainId)
}

function updateTrainRecovery(current: OccSessionState, trainId: string, step: ItamaStep) {
  if (step === 'not-authorised' && isRecoveryScenarioTrain(current, trainId)) {
    return startTrainRecovery
  }

  return step === 'authorised' ? restartTrainRecoveryTimes : (train: TrainState) => train
}

export function confirmItama(current: OccSessionState, trainId: string, step: ItamaStep): SessionCommandResult {
  const item = ITAMA_STEPS[step]
  const event = createMonitorEvent(trainId, `Train ${trainId}: ${item.message}`, item.value, 'yellow')
  const recovery = updateTrainRecovery(current, trainId, step)

  return accepted({
    ...current,
    ...prependEvent(current, event),
    evidenceLog: appendScenarioEvidence(
      current.evidenceLog,
      createScenarioEvidence(LINE_MAP, item.action, 'accepted', item.detail(trainId)),
    ),
    scenarioNotice: { text: `Train ${trainId} ${item.notice}`, tone: 'success' },
    selectedTrainId: trainId,
    trains: current.trains.map((train) => (train.id === trainId ? recovery(item.update(train)) : train)),
  })
}

export function acknowledgeItama(current: OccSessionState, trainId: string): SessionCommandResult {
  const event = createMonitorEvent(trainId, `Train ${trainId}: Train ITAMA Status`, 'ACK', 'yellow')

  return accepted({
    ...current,
    ...prependEvent(current, event),
    evidenceLog: appendScenarioEvidence(
      current.evidenceLog,
      createScenarioEvidence(LINE_MAP, 'ITAMA acknowledged', 'accepted', `ITAMA status acknowledged for Train ${trainId}.`),
    ),
    scenarioNotice: { text: `ITAMA status acknowledged for Train ${trainId}.`, tone: 'info' },
  })
}

export function confirmReadiness(current: OccSessionState, trainId: string, command: string, now: number): SessionCommandResult {
  return guardWrongChoice(current, { command, trainId, type: 'TRAIN_READINESS' }, () => applyReadiness(current, trainId, command, now))
}

function applyReadiness(current: OccSessionState, trainId: string, command: string, now: number): SessionCommandResult {
  const readinessMode = getTrainReadinessModeFromCommand(command)
  const event = createMonitorEvent(trainId, `Train ${trainId}: Train Readiness Request`, command, 'yellow')
  const train = current.trains.find((item) => item.id === trainId)

  // Withdrawal step 3: Mainline Off Service closes the scenario train's open doors.
  if (
    readinessMode === 'MAINLINE_OFF_SERVICE'
    && train?.saloonDoorsOpenAt
    && train.saloonDoorsCloseAt === undefined
    && isRecoveryScenarioTrain(current, trainId)
  ) {
    const confirmed = confirmReadiness(updateSessionTrain(current, trainId, (item) => (
      closeScenarioTrainSaloonDoors(item, getTimetableClockSeconds(current.timetableClock, now))
    )), trainId, command, now)

    return accepted(applyTrainingScenarioRuntimeEvent(confirmed.session, {
      source: LINE_MAP,
      trainId,
      type: 'SALOON_DOORS_CLOSED',
    }).next)
  }

  return accepted({
    ...current,
    ...prependEvent(current, event),
    evidenceLog: appendScenarioEvidence(
      current.evidenceLog,
      createScenarioEvidence(LINE_MAP, 'Train readiness request confirmed', 'accepted', `Train ${trainId} readiness request set to ${command}.`),
    ),
    scenarioNotice: { text: `Train ${trainId} readiness command successful: ${command}.`, tone: 'success' },
    selectedTrainId: trainId,
    trains: current.trains.map((train) => (
      train.id === trainId
        ? {
            ...train,
            readinessMode,
            ...(readinessMode === 'MAINLINE_SERVICE' ? {} : { isMoving: false, status: 'WAIT' as const }),
          }
        : train
    )),
  })
}

export function confirmDoorCommand(current: OccSessionState, trainId: string, command: TrainDoorCommand, now: number): SessionCommandResult {
  const doorFailureState = getTrainDoorStateAfterCommand(command)
  const commandLabel = getTrainDoorCommandLabel(command)
  const summaryStatus = getTrainDoorSummaryStatus(doorFailureState)
  const nextTrainStatus: TrainStatus = command === 'confirm-closed-locked' || command === 'authorize-move' ? 'RUN' : 'HOLD'
  const isWithdrawal = command === 'withdraw-service'
  const event = createMonitorEvent(trainId, `Train ${trainId}: ${commandLabel}`, summaryStatus, isWithdrawal ? 'red' : 'yellow')
  const commandState: OccSessionState = {
    ...current,
    ...prependEvent(current, event, isWithdrawal ? 'red' : 'yellow'),
    evidenceLog: appendScenarioEvidence(
      current.evidenceLog,
      createScenarioEvidence(LINE_MAP, commandLabel, 'accepted', `Train ${trainId} door failure state set to ${summaryStatus}.`),
    ),
    scenarioNotice: {
      text: `Train ${trainId} ${commandLabel.toLowerCase()} command successful.`,
      tone: isWithdrawal ? 'warning' : 'success',
    },
    selectedTrainId: trainId,
    timetableRows: upsertTimetableRow(current.timetableRows, trainId, nextTrainStatus === 'HOLD' ? 'H>' : '>'),
    trains: current.trains.map((train) => (
      train.id === trainId ? { ...updateTrainDelay(train, nextTrainStatus, now), doorFailureState, status: nextTrainStatus } : train
    )),
  }
  const result = applyTrainingScenarioRuntimeEvent(commandState, {
    commandLabel,
    source: LINE_MAP,
    summaryStatus,
    trainId,
    type: 'DOOR_COMMAND_CONFIRMED',
  })

  return result.allowed ? accepted(result.next) : refusedAsBefore(current, commandState, result.next)
}

export function applyTrainHold(current: OccSessionState, trainId: string, detail: string, now: number): SessionCommandResult {
  const event = createMonitorEvent(trainId, `Train ${trainId}: Train Hold`, 'APPLIED', 'yellow')
  const held: OccSessionState = {
    ...current,
    ...prependEvent(current, event),
    evidenceLog: appendScenarioEvidence(current.evidenceLog, createScenarioEvidence(LINE_MAP, 'Train Hold', 'accepted', detail)),
    selectedTrainId: trainId,
    timetableRows: upsertTimetableRow(current.timetableRows, trainId, 'H>'),
    trains: current.trains.map((train) => (
      train.id === trainId ? { ...updateTrainDelay(train, 'HOLD', now), isMoving: false, status: 'HOLD' as const } : train
    )),
  }
  const result = applyTrainingScenarioRuntimeEvent(held, {
    source: LINE_MAP,
    trainId,
    type: 'TRAIN_HOLD_APPLIED',
  })

  return result.allowed ? accepted(result.next) : refusedAsBefore(current, held, result.next)
}

// The SCADA command dialog (route, dispatch or hold for the selected train).
export function applyScadaTrainCommand(current: OccSessionState, trainId: string, command: TrainCommand, now: number): SessionCommandResult {
  const nextStatus: TrainStatus = command === 'DISPATCH' ? 'RUN' : command === 'HOLD' ? 'HOLD' : 'WAIT'
  const message = command === 'DISPATCH'
    ? `Train ${trainId}: Dispatch command executed`
    : command === 'HOLD'
      ? `Train ${trainId}: Train Hold`
      : `Train ${trainId}: Route command selected`
  const event = createMonitorEvent(trainId, message, nextStatus, command === 'HOLD' ? 'orange' : 'yellow')
  const guard = command === 'DISPATCH'
    ? applyTrainingScenarioRuntimeEvent(current, { source: LINE_MAP, trainId, type: 'DEPARTURE_TIME_CONFIRMED' })
    : command === 'ROUTE'
      ? applyTrainingScenarioRuntimeEvent(current, { routeLabel: 'Line Map route command', source: LINE_MAP, trainId, type: 'ROUTE_SET' })
      : applyTrainingScenarioTrainSelection(current, LINE_MAP, trainId)

  if (!guard.allowed) {
    return refused(guard.next)
  }

  const scenarioNext = command === 'HOLD'
    ? applyTrainingScenarioRuntimeEvent(guard.next, { source: LINE_MAP, trainId, type: 'TRAIN_HOLD_APPLIED' }).next
    : guard.next

  return accepted({
    ...scenarioNext,
    ...prependEvent(current, event),
    lineMap: updateLineMapRouteState(
      current.lineMap,
      { id: trainId },
      command === 'DISPATCH' ? 'DISPATCHED' : command === 'HOLD' ? 'HELD' : 'SET',
    ),
    timetableRows: upsertTimetableRow(current.timetableRows, trainId, command === 'HOLD' ? 'H>' : command === 'DISPATCH' ? '>' : 'R'),
    trains: current.trains.map((train) => (train.id === trainId ? { ...updateTrainDelay(train, nextStatus, now), status: nextStatus } : train)),
  })
}

// A station panel's ROUTE / DISPATCH / HII: only the train at that station.
export function applyStationPanelCommand(
  current: OccSessionState,
  { command, station, trainId }: { command: TrainCommand; station?: string; trainId?: string },
  now: number,
): SessionCommandResult {
  if (!station) {
    return applyScadaTrainCommand(current, trainId ?? '', command, now)
  }

  const train = trainId ? current.trains.find((item) => item.id === trainId) : getStationPanelTrain(current, station)

  if (!train) {
    return { accepted: false, reason: `No train at ${station}.`, session: current }
  }

  if (!isTrainAtStation(train, station)) {
    return { accepted: false, reason: `Train ${train.id} is not at ${station}. Use the panel at the train's station.`, session: current }
  }

  return applyScadaTrainCommand(current, train.id, command, now)
}

export function findLineMapSignal(signalLabel: string): LineMapSignalData | undefined {
  return [...upperSignals, ...lowerSignals].find((signal) => signal.label === signalLabel)
}

export function applySignalRoute(current: OccSessionState, signalLabel: string, routeLabel: string, set: boolean): SessionCommandResult {
  return guardWrongChoice(
    current,
    { routeLabel, set, signalLabel, type: 'SIGNAL_ROUTE' },
    () => applySignalRouteCommand(current, signalLabel, routeLabel, set),
  )
}

function applySignalRouteCommand(current: OccSessionState, signalLabel: string, routeLabel: string, set: boolean): SessionCommandResult {
  const signal = findLineMapSignal(signalLabel)

  if (!signal || !hasSignalRouteCommand(signal, routeLabel)) {
    return { accepted: false, reason: `${routeLabel} cannot be commanded from ${signalLabel}.`, session: current }
  }

  if (!set) {
    return accepted(applySignalRouteUnsetSession(current, signal, routeLabel))
  }

  const routed = applySignalRouteSetSession(current, signal, routeLabel)
  const routedTrain = getSignalRouteTargetTrainForSession(routed)

  if (!routedTrain || !isActiveTrainingScenarioTargetTrain(routed, routedTrain.id)) {
    return accepted(routed)
  }

  const result = applyTrainingScenarioRuntimeEvent(routed, {
    routeLabel,
    source: LINE_MAP,
    trainId: routedTrain.id,
    type: 'ROUTE_SET',
  })

  return result.allowed ? accepted(result.next) : refusedAsBefore(current, routed, result.next)
}

// Fleet / Unfleet on the Define Route window. The status-box text stays as today.
export function applySignalRouteFleet(current: OccSessionState, signalLabel: string, routeLabel: string, fleet: boolean): SessionCommandResult {
  if (!isFleetControlAvailable(signalLabel, routeLabel)) {
    return { accepted: false, reason: `${routeLabel} cannot be fleeted from ${signalLabel}.`, session: current }
  }

  const status = fleet ? 'Fleet' : 'Not Fleet'

  if ((current.routeFleetStatuses?.[routeLabel] ?? 'Not Fleet') === status) {
    return accepted(current)
  }

  return accepted(setRouteFleetStatus(current, routeLabel, status))
}

// The routing mode a station panel's ROUTE menu sets (Central AUTO / Central
// MANUAL), kept in the session for the run.
export function setRouteMode(current: OccSessionState, panelCode: string, mode: RouteControlMode): SessionCommandResult {
  if (!commandData.some((command) => command.code === panelCode)) {
    return { accepted: false, reason: `No station panel ${panelCode}.`, session: current }
  }

  const modeLabel = mode === 'OCCM' ? 'Central MANUAL (OCCM)' : 'Central AUTO (OCCA)'
  const set: OccSessionState = {
    ...current,
    evidenceLog: appendScenarioEvidence(
      current.evidenceLog,
      createScenarioEvidence(LINE_MAP, 'Routing mode set', 'accepted', `${panelCode} routing mode set to ${modeLabel}.`),
    ),
    routeControlModes: { ...current.routeControlModes, [panelCode]: mode },
    scenarioNotice: { text: `${panelCode} routing mode: ${modeLabel}.`, tone: 'info' },
  }

  // In a timed lesson the through trains run on whatever the routing mode:
  // the trainer is told so (a notice on the trainer's screen only).
  return accepted(mode === 'OCCM' && isTimedLesson(current) ? addTrainerPopup(set, getManualRoutingPopup(panelCode)) : set)
}

// PTI Initialisation (Launch step 5) gives the launch train its train and
// schedule numbers. Other trains keep theirs, as before.
export function applyPtiInitialisation(
  current: OccSessionState,
  options: { scheduleNumber: string; trainId: string; trainNumber: string },
): SessionCommandResult {
  return guardWrongChoice(current, { ...options, type: 'PTI_INITIALISATION' }, () => applyPtiNumbers(current, options))
}

function applyPtiNumbers(
  current: OccSessionState,
  options: { scheduleNumber: string; trainId: string; trainNumber: string },
): SessionCommandResult {
  const { scheduleNumber, trainId, trainNumber } = options
  const isLaunchTrain = getTrainingScenarioDefinition(current.activeScenario.id).kind === 'TRAIN_LAUNCH'
    && isActiveTrainingScenarioTargetTrain(current, trainId)

  if (!isLaunchTrain) {
    return accepted(current)
  }

  return accepted(updateSessionTrain(current, trainId, (train) => ({
    ...train,
    scheduleNumber: String(Number(scheduleNumber)),
    trainNumber: String(Number(trainNumber)),
  })))
}

function normalizeSelectionValue(value: string | undefined) {
  return (value ?? '').trim().toUpperCase()
}

export function isRt2DepotDestinationSelection(selection: { platformSiding: string; station: string } | undefined) {
  return normalizeSelectionValue(selection?.station) === 'NED' && normalizeSelectionValue(selection?.platformSiding) === 'RT2D'
}

// Manual (non-timetable) destinations: the RT2 depot, or the SKG siding.
export function isManualDestinationSelection(selection: { platformSiding: string; station: string } | undefined) {
  const station = normalizeSelectionValue(selection?.station)
  const platformSiding = normalizeSelectionValue(selection?.platformSiding)

  return (station === 'NED' && platformSiding === 'RT2D') || (station === 'SKG' && platformSiding === 'SKGS')
}

// Arrival time (or the destination carried by a departure) for a train. Only the
// scenario's target train is scored; any train's marker turns to face the destination.
type ArrivalDestinationOptions = { direction: TrainDirection; fromDeparture?: boolean; platformSiding: string; station: string; trainId: string }

export function setArrivalDestination(current: OccSessionState, options: ArrivalDestinationOptions): SessionCommandResult {
  return guardWrongChoice(current, { ...options, type: 'ARRIVAL_DESTINATION' }, () => applyArrivalDestination(current, options))
}

function applyArrivalDestination(current: OccSessionState, options: ArrivalDestinationOptions): SessionCommandResult {
  const { direction, fromDeparture, platformSiding, station, trainId } = options
  // The destination the train's departure will run to. A departure's own
  // destination is kept only when it is a manual one (RT2 depot, SKG siding);
  // otherwise the Arrival Time set before stands.
  const keep = !fromDeparture || isManualDestinationSelection({ platformSiding, station })
  const directionState: OccSessionState = {
    ...current,
    trains: current.trains.map((train) => (
      train.id === trainId
        ? {
            ...train,
            direction,
            ...(keep ? { arrivalDestination: { command: 'Arrival Time', kind: 'arrival' as const, platformSiding, station } } : {}),
          }
        : train
    )),
  }

  // A destination carried by a departure is not an Arrival Time: nothing to score.
  if (!isActiveTrainingScenarioTargetTrain(current, trainId) || fromDeparture) {
    return accepted(directionState)
  }

  const event = createMonitorEvent(trainId, `Set arrival time destination ${station} ${platformSiding}`, 'ARRIVAL TIME', 'yellow')
  const arrivalState: OccSessionState = {
    ...directionState,
    eventRows: [event, ...directionState.eventRows].slice(0, 4),
    evidenceLog: appendScenarioEvidence(
      directionState.evidenceLog,
      createScenarioEvidence(
        TRAIN_CONTROL,
        'Arrival time destination set',
        'accepted',
        `Arrival time destination set for Train ${trainId}: ${station} / ${platformSiding}.`,
      ),
    ),
    scenarioNotice: { text: `Arrival Time set for Train ${trainId}: ${station} / ${platformSiding}.`, tone: 'info' as const },
    selectedTrainId: trainId,
  }
  const result = applyTrainingScenarioRuntimeEvent(arrivalState, {
    platformSiding,
    source: TRAIN_CONTROL,
    station,
    trainId,
    type: 'ARRIVAL_DESTINATION_SET',
  })

  if (!result.allowed) {
    return refusedAsBefore(current, arrivalState, result.next)
  }

  // An Arrival Time issued from its own dialog counts towards Action Needed.
  return accepted(updateSessionTrain(result.next, trainId, (train) => recordTrainRecoveryTime(train, 'arrival')))
}

// A confirmed departure time. The server checks it (readiness, ITAMA,
// destination, routes ahead) and runs the move (training-scenarios/
// trainMovement.ts); a refused departure is answered with the reason and,
// during a run, recorded as a wrong action.
export function confirmDeparture(current: OccSessionState, trainId: string, now: number): SessionCommandResult {
  const check = startTrainDeparture(current, trainId, now)

  if (!check.accepted) {
    return { accepted: false, reason: check.reason, session: { ...current, scenarioNotice: { text: check.reason, tone: 'warning' } } }
  }

  const routeLabel = check.session.trains.find((train) => train.id === trainId)?.movement?.routeLabel ?? ''
  const startMove = (session: OccSessionState) => {
    const started = startTrainDeparture(session, trainId, now)

    return started.accepted ? started.session : session
  }
  const event = createMonitorEvent(trainId, `Train ${trainId}: Departure time set, stepping on ${routeLabel}`, 'RUN', 'yellow')
  const confirmed: OccSessionState = {
    ...current,
    ...prependEvent(current, event),
    scenarioNotice: { text: `Train ${trainId} departure confirmed. Stepping rail-by-rail on ${routeLabel}.`, tone: 'info' },
    timetableRows: upsertTimetableRow(current.timetableRows, trainId, '>'),
  }

  if (!isActiveTrainingScenarioTargetTrain(current, trainId)) {
    return accepted(startMove(confirmed))
  }

  const result = applyTrainingScenarioRuntimeEvent(confirmed, {
    routeLabel,
    source: TRAIN_CONTROL,
    trainId,
    type: 'DEPARTURE_TIME_CONFIRMED',
  })

  return result.allowed
    ? accepted(updateSessionTrain(startMove(result.next), trainId, (train) => recordTrainRecoveryTime(train, 'departure')))
    : refusedAsBefore(current, confirmed, result.next)
}
