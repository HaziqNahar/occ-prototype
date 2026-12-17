import { getCommsMessage, getCommsRecipient } from '../comms/commsCatalog'
import type { CommsChannel } from '../comms/commsCatalog'
import { lowerSignals, platformData, upperSignals } from '../screens/line-map/model'
import { getDefinedSignalRouteByLabel, getDefinedSignalRoutes } from '../screens/line-map/routeDefinitions'
import type { OccSessionState, TrainReadinessMode, TrainState } from '../types'
import { isDoorFaultLesson } from './doorFaultLesson'
import { scoreTrainingScenario } from './assessment'
import { getTrainingScenarioDefinition } from './definitions'
import { resolveFaultText } from './faultLocation'
import { getCurrentLessonTrainId, isLessonScenario } from './lessons'
import { formatLessonDeadline, getLessonStatus } from './timedLesson'
import { buildStepTable } from '../stepTable'
import { areTrainingAidsOn } from '../trainingAids'
import { getActiveTrainingScenarioTargetTrainId } from './targetSelection'
import type { TrainingScenarioTaskDefinition } from './types'

// Next-step hints for the Practice coach (docs/training-layer-plan.md, piece 2).
// They come from what each checklist step already records, not from text
// written per step, so a new scenario gets hints without extra work.

export type CoachMonitor = 'ALARMS' | 'LINE_MAP' | 'TIMETABLE'

export const coachMonitorLabels: Record<CoachMonitor, string> = {
  ALARMS: 'Monitor 01 Alarms',
  LINE_MAP: 'Monitor 02 Line Map',
  TIMETABLE: 'Monitor 03 Timetable',
}

// A control in the train inspector. Show me walks to it one click at a time:
// the train (right-click), Open inspector..., the page's tab, then this
// control (components/coachTargets.ts finds each on screen).
export type InspectorControl =
  | { kind: 'button'; label: string }
  | { id: 'door-request' | 'train-readiness-request'; kind: 'dropdown'; option: string }
  // A command row's OK button (ITAMA), or an Information page row.
  | { kind: 'row'; label: string }

// What Show me outlines: the next thing to click for the step, found again on
// every frame, so it moves on as the trainee clicks through.
export type CoachTarget =
  | { kind: 'alarmRow'; trainId: string }
  | { channel: CommsChannel; kind: 'calls' }
  | { command: 'DISPATCH' | 'ROUTE'; kind: 'stationButton'; station: string }
  | { control?: InspectorControl; kind: 'inspector'; page: 'control' | 'information'; trainId: string }
  | { kind: 'scenarioMessage' }
  // With a route: once its Define Route window is open, the route's row, then the action button.
  | { action?: 'Set' | 'Unfleet' | 'Unset'; kind: 'signal'; routeLabel?: string; signalLabel: string }
  | { kind: 'timetableRow'; trainId: string }
  | { kind: 'train'; trainId: string }

export type StepHint = {
  // How to do it, one click path per line.
  how: string[]
  label: string
  // Monitors the step is done on. Empty: the trainer does it on the console.
  monitors: CoachMonitor[]
  target?: CoachTarget
  taskId: string
  // A trainer's step that waits on the trainee first: what the trainee does
  // now (Door Fault: release the train before the trainer's review, R12).
  traineeAction?: string
}

export type CoachState =
  | { kind: 'idle' }
  | { kind: 'complete' }
  // Every step done; the trainer still has to complete the run.
  | { kind: 'done' }
  | { kind: 'paused' }
  // Loaded; the trainer has not pressed Start yet.
  | { kind: 'waiting' }
  // stepNumber: none for a step below a lesson's step table (the trainer's Review).
  | { kind: 'step'; hint: StepHint; stepNumber?: number; totalSteps?: number }

const INSPECTOR = 'Open inspector... → Control page'

const controlOf = (trainId: string, control?: InspectorControl): CoachTarget | undefined => (
  trainId ? { control, kind: 'inspector', page: 'control', trainId } : undefined
)
const informationOf = (trainId: string, label?: string): CoachTarget | undefined => (
  trainId ? { control: label ? { kind: 'row', label } : undefined, kind: 'inspector', page: 'information', trainId } : undefined
)

// The first signal with routes ahead of a train in its direction, on its
// track: a signal drawn above its track faces right (northbound), one drawn
// below faces left (model.ts).
function getFirstRouteSignal(train: Pick<TrainState, 'x' | 'y'>, facingRight: boolean) {
  const trainTrack = train.y < 350 ? 'upper' : 'lower'
  const signals = [
    ...upperSignals.map((signal) => ({ signal, track: ('track' in signal && signal.track) || 'upper', side: ('side' in signal && signal.side) || 'above' })),
    ...lowerSignals.map((signal) => ({ signal, track: ('track' in signal && signal.track) || 'lower', side: ('side' in signal && signal.side) || 'below' })),
  ]
  const ahead = signals
    .filter(({ side, signal, track }) => (
      track === trainTrack
      && (side === 'above') === facingRight
      && (facingRight ? signal.x > train.x : signal.x < train.x)
      && getDefinedSignalRoutes(signal.label).length > 0
    ))
    .sort((left, right) => (facingRight ? left.signal.x - right.signal.x : right.signal.x - left.signal.x))

  return ahead[0]?.signal.label
}

export function getSignalAheadOfTrain(train: Pick<TrainState, 'direction' | 'x' | 'y'>) {
  return getFirstRouteSignal(train, train.direction === 'right')
}

// The signal a train's next route starts from. Mostly the signal ahead. A
// northbound train at PGC has none: PGC is the end of the line, and a train
// that ends its northbound trip there turns back on the same platform
// (pgcTurnback.ts, B3); its route starts at the platform's signal for the
// other way (S1104 at PGCN: the Withdrawal lesson sets R1104_704 there).
export function getRouteSignalForTrain(train: Pick<TrainState, 'direction' | 'x' | 'y'>) {
  const ahead = getSignalAheadOfTrain(train)

  if (ahead) {
    return { signalLabel: ahead, turnsBack: false }
  }

  const back = getFirstRouteSignal(train, train.direction !== 'right')

  return back ? { signalLabel: back, turnsBack: true } : undefined
}

// Door Fault: the lesson ends when the trainee releases this run's faulted
// train within 2 minutes (doorFaultLesson.ts). Until then the trainer's review
// step waits on it; both the trainer and the coach show it (R12).
export function getDoorFaultReleaseWait(session: Pick<OccSessionState, 'activeScenario' | 'runLedger' | 'scenarioMode'>) {
  const trainId = session.activeScenario.targetTrainId

  if (!isDoorFaultLesson(session) || !trainId || session.runLedger.doorFaultReleasedTrainId !== undefined) {
    return undefined
  }

  return { label: `Release Train ${trainId}`, trainId }
}

function monitorsFor(monitor: string): CoachMonitor[] {
  if (monitor.includes('Timetable')) return ['TIMETABLE']
  if (monitor.includes('Line Map')) return ['LINE_MAP']
  if (monitor.includes('Alarm')) return ['ALARMS']
  // The Calls tab is on the Alarms and Line Map monitors.
  if (monitor === 'Calls') return ['ALARMS', 'LINE_MAP']
  return []
}

// A step that names the Arrival or Departure Time dialog is done there, not
// with the station panel buttons.
function timeDialogIn(label: string) {
  if (/arrival time/i.test(label)) return 'Arrival Time'
  if (/departure time/i.test(label)) return 'Departure Time'
  return ''
}

// The station panel nearest the scenario train (or the fault station).
function stationFor(session: OccSessionState, trainId: string) {
  const train = session.trains.find((item) => item.id === trainId)

  if (!train) {
    return session.activeScenario.faultLocation?.station ?? ''
  }

  return platformData.reduce((nearest, platform) => (
    Math.abs(platform.x - train.x) < Math.abs(nearest.x - train.x) ? platform : nearest
  )).code
}

function callPath(messageId: string, trainLabel: string, station?: string) {
  const message = getCommsMessage(messageId)

  if (!message) {
    return ''
  }

  const recipient = getCommsRecipient(message.recipient)
  const target = recipient.needsTrain ? ` (${trainLabel})` : recipient.needsStation && station ? ` (${station})` : ''

  return `Calls → ${recipient.channel === 'RADIO' ? 'Radio' : 'Teleph.'} → ${recipient.label}${target} → ${message.label}`
}

// The scenario train is chosen in the timetable (a launch lesson's trains are
// set by the lesson); until a withdrawal train is chosen, any running train.
function timetableSelectStep(base: Omit<StepHint, 'how'>, trainId: string): StepHint {
  if (trainId) {
    return { ...base, how: [`Click Train ${trainId}'s row in the timetable`], target: { kind: 'timetableRow', trainId } }
  }

  return { ...base, how: ['Click the row of a running train to withdraw it'] }
}

const SIGNAL_ROUTE_ACTIONS = { ROUTE_SET: 'Set → Confirm', ROUTE_UNFLEETED: 'Unfleet', ROUTE_UNSET: 'Unset' } as const
const READINESS_OPTIONS: Partial<Record<TrainReadinessMode, string>> = {
  MAINLINE_OFF_SERVICE: 'Mainline off service',
  MAINLINE_SERVICE: 'Mainline service',
}

// Train Launch / Withdrawal steps: the clicks for each step of the client's
// procedure (procedure.ts completes them).
function procedureStepHint(
  session: OccSessionState,
  task: TrainingScenarioTaskDefinition,
  base: Omit<StepHint, 'how'>,
  trainId: string,
): StepHint {
  const trigger = task.procedure!.on
  const trainLabel = trainId ? `Train ${trainId}` : 'the scenario train'
  const train = trainId ? { kind: 'train' as const, trainId } : undefined
  const lineMap = { ...base, monitors: ['LINE_MAP'] as CoachMonitor[] }
  const inspector = (page: 'Control' | 'Information') => `Right-click ${trainLabel} → Open inspector... → ${page} page`
  const watch = (first: string): StepHint => ({ ...lineMap, how: [first, 'This step completes by itself'], target: train })
  const isLaunch = getTrainingScenarioDefinition(session.activeScenario.id).kind === 'TRAIN_LAUNCH'

  switch (trigger.type) {
    case 'TRAIN_ASSIGNED':
    case 'TIMETABLE_ROW_SELECTED':
      return timetableSelectStep({ ...base, monitors: ['TIMETABLE'] }, trainId)
    case 'INSPECTOR_OPENED':
      return { ...lineMap, how: [inspector('Information')], target: informationOf(trainId) }
    case 'READINESS_SET': {
      const option = READINESS_OPTIONS[trigger.mode] ?? trigger.mode

      return {
        ...lineMap,
        how: [inspector('Control'), `Train Readiness Request → ${option} → Confirm`],
        target: controlOf(trainId, { id: 'train-readiness-request', kind: 'dropdown', option }),
      }
    }
    case 'PTI_INITIALISED':
      return {
        ...lineMap,
        how: [`${inspector('Control')} → PTI Initialisation`, 'Enter the train and schedule number from the timetable → Apply'],
        target: controlOf(trainId, { kind: 'button', label: 'PTI Initialisation' }),
      }
    case 'ROUTING_MODE_SET':
      return {
        ...lineMap,
        how: [`Click ROUTE on the ${trigger.station} station panel → Routing mode → Central ${trigger.mode === 'OCCM' ? 'MANUAL' : 'AUTO'} → Confirm`],
        target: { command: 'ROUTE', kind: 'stationButton', station: trigger.station },
      }
    case 'ROUTE_UNFLEETED':
    case 'ROUTE_UNSET':
    case 'ROUTE_SET': {
      const signalLabel = getDefinedSignalRouteByLabel(trigger.routeLabel)?.signalLabel ?? ''
      const action = ({ ROUTE_SET: 'Set', ROUTE_UNFLEETED: 'Unfleet', ROUTE_UNSET: 'Unset' } as const)[trigger.type]

      return {
        ...lineMap,
        how: [`Right-click signal ${signalLabel} → Define Route → select ${trigger.routeLabel} → ${SIGNAL_ROUTE_ACTIONS[trigger.type]}`],
        target: { action, kind: 'signal', routeLabel: trigger.routeLabel, signalLabel },
      }
    }
    case 'ITAMA_SET': {
      const name = trigger.status === 'GRANTED' ? 'Authorised' : 'Not Authorised'
      const trainState = session.trains.find((item) => item.id === trainId)
      const prepared = trigger.status === 'GRANTED' ? trainState?.itamaAuthorisedPreparationConfirmed : trainState?.itamaNotAuthorisedPreparationConfirmed

      return {
        ...lineMap,
        how: [inspector('Control'), `ITAMA AM/CM ${name} Preparation → OK → Confirm`, `then ITAMA AM/CM ${name} Confirmation → OK → Confirm`],
        target: controlOf(trainId, { kind: 'row', label: `ITAMA AM/CM ${name} ${prepared ? 'Confirmation' : 'Preparation'}` }),
      }
    }
    case 'MESSAGE_ACKNOWLEDGED':
      return {
        ...lineMap,
        how: [`Read the ${trigger.from} message on the Line Map`, 'Click Acknowledge'],
        target: { kind: 'scenarioMessage' },
      }
    case 'TIMES_ISSUED': {
      const arrivalIssued = session.trains.find((item) => item.id === trainId)?.recoveryArrivalIssued

      return {
        ...lineMap,
        how: [
          `${inspector('Control')} → Arrival Time (${isLaunch ? 'SKG / SKGN' : 'NED / RT2D'}) → Apply → Confirm`,
          'then Departure Time → Apply → Confirm',
        ],
        target: controlOf(trainId, { kind: 'button', label: arrivalIssued ? 'Departure Time' : 'Arrival Time' }),
      }
    }
    case 'ACTION_NEEDED_CLEARED':
      return { ...lineMap, how: [inspector('Information'), 'Action Needed turns NO by itself'], target: informationOf(trainId, 'Action Needed') }
    case 'DOORS_CLOSED':
      return {
        ...lineMap,
        how: [inspector('Information'), 'Train Saloon Doors Summary Status turns CLOSED/LOCKED by itself'],
        target: informationOf(trainId, 'Train Saloon Doors Summary Status'),
      }
    case 'AT_RT1':
      return watch(`${trainLabel} waits at RT1 (signal S655)`)
    case 'AT_PLATFORM_NB':
      return watch(`${trainLabel} stops at ${trigger.station} NB`)
    case 'DEPARTED':
      return watch(isLaunch ? `${trainLabel} departs RT1 for SKG NB` : `${trainLabel} departs PGC NB for the depot`)
    case 'STOPPED_AT_SKG_NB':
      return watch(`${trainLabel} stops at SKG NB`)
    case 'DEPOT_REACHED':
      return watch(`${trainLabel} runs to the depot`)
  }
}

export function getStepHint(session: OccSessionState, task: TrainingScenarioTaskDefinition): StepHint {
  const trainId = task.trainId ?? getActiveTrainingScenarioTargetTrainId(session)
  const trainLabel = trainId ? `Train ${trainId}` : 'the scenario train'
  const station = session.activeScenario.faultLocation?.station
  const label = resolveFaultText(task.label, { ...session.activeScenario.faultLocation, trainId: trainId || undefined })
  const base = { label, monitors: monitorsFor(task.monitor), taskId: task.id }

  if (task.procedure) {
    return procedureStepHint(session, task, base, trainId)
  }
  const timeDialog = timeDialogIn(label)
  const train = trainId ? { kind: 'train' as const, trainId } : undefined
  const timeButton = timeDialog ? controlOf(trainId, { kind: 'button', label: timeDialog }) : undefined
  const panelStation = trainId ? stationFor(session, trainId) : station ?? ''

  if (task.commsMessageIds?.length) {
    // Calls made are in the run's ledger (the log keeps only its last rows).
    const open = task.commsMessageIds.filter((id) => session.runLedger.calls[id] === undefined)
    const first = open.map((id) => getCommsMessage(id)).find(Boolean)

    return {
      ...base,
      how: open.map((id) => callPath(id, trainLabel, station)).filter(Boolean),
      target: first ? { channel: getCommsRecipient(first.recipient).channel, kind: 'calls' } : undefined,
    }
  }

  if (task.completesOnHold) {
    return {
      ...base,
      how: [`Right-click ${trainLabel} → ${INSPECTOR} → Train Hold`, panelStation ? `or HII on the ${panelStation} station panel` : `or HII on the station panel where ${trainLabel} is`],
      target: controlOf(trainId, { kind: 'button', label: 'Train Hold' }),
    }
  }

  if (task.doorCommandLabels?.length) {
    return {
      ...base,
      how: [`Right-click ${trainLabel} → ${INSPECTOR} → Door Open/Close Request → ${task.doorCommandLabels.join(' or ')}`],
      target: controlOf(trainId, { id: 'door-request', kind: 'dropdown', option: task.doorCommandLabels[0] }),
    }
  }

  // DISPATCH (and HII) act on the train at the panel's station, so only the
  // panel at the train's station will do.
  const dispatchStep = (): StepHint => {
    if (timeDialog) {
      return { ...base, how: [`Right-click ${trainLabel} → ${INSPECTOR} → ${timeDialog}`], target: timeButton }
    }

    return panelStation
      ? {
          ...base,
          how: [`DISPATCH on the ${panelStation} station panel (${trainLabel} is there)`],
          target: { command: 'DISPATCH', kind: 'stationButton', station: panelStation },
        }
      : { ...base, how: [`DISPATCH on the station panel where ${trainLabel} is`] }
  }

  // A route is set from a signal (the station panel's ROUTE only switches the
  // panel between Central AUTO and MANUAL): the signal ahead of the train.
  const routeStep = (): StepHint => {
    if (timeDialog) {
      return { ...base, how: [`Right-click ${trainLabel} → ${INSPECTOR} → ${timeDialog}`], target: timeButton }
    }

    const trainState = session.trains.find((item) => item.id === trainId)
    const signal = trainState ? getRouteSignalForTrain(trainState) : undefined

    if (!signal) {
      return { ...base, how: [`Right-click the signal ahead of ${trainLabel} → Define Route → choose the route`], target: train }
    }

    const where = signal.turnsBack ? `${trainLabel} turns back at ${panelStation}` : `ahead of ${trainLabel}`

    return {
      ...base,
      how: [`Right-click signal ${signal.signalLabel} (${where}) → Define Route → choose the route → Set → Confirm`],
      target: { action: 'Set', kind: 'signal', signalLabel: signal.signalLabel },
    }
  }

  switch (task.mappedTaskId) {
    case 'selectTrain':
      return base.monitors.includes('TIMETABLE')
        ? timetableSelectStep(base, trainId)
        : { ...base, how: [`Right-click ${trainLabel} on the Line Map`], target: train }
    case 'ackAlarm':
      return {
        ...base,
        how: [`Select the red incident row for ${trainLabel}`, 'then Ack. selection'],
        target: trainId ? { kind: 'alarmRow', trainId } : undefined,
      }
    case 'setRoute':
      return routeStep()
    case 'dispatchTrain':
      return dispatchStep()
    case 'completeScenario': {
      // Door Fault: the review is the trainer's, as on the console; the lesson
      // ends when the trainee releases the train (not a scored step, R12).
      const release = getDoorFaultReleaseWait(session)

      if (release) {
        return {
          ...base,
          how: [
            panelStation ? `DISPATCH on the ${panelStation} station panel (${trainLabel} is there)` : `DISPATCH on the station panel where ${trainLabel} is`,
            `or Right-click ${trainLabel} → ${INSPECTOR} → Door Open/Close Request → Confirm Closed/Locked, then Authorize movement`,
          ],
          monitors: ['LINE_MAP'],
          target: panelStation ? { command: 'DISPATCH', kind: 'stationButton', station: panelStation } : train,
          traineeAction: release.label,
        }
      }

      return { ...base, how: ['The trainer completes the run on the console'], monitors: [] }
    }
  }

  if (base.monitors.length === 0) {
    return { ...base, how: ['Wait for the trainer to confirm'] }
  }

  // Steps the simulation completes (the train reaching its endpoint): watch it.
  if (task.runtimeOnly && base.monitors.includes('LINE_MAP') && !timeDialog) {
    return { ...base, how: [`Watch ${trainLabel} on the Line Map`, 'This step completes by itself'], target: train }
  }

  if (timeDialog && base.monitors.includes('LINE_MAP')) {
    return { ...base, how: [`Right-click ${trainLabel} → ${INSPECTOR} → ${timeDialog}`], target: timeButton }
  }

  return { ...base, how: [`On ${base.monitors.map((monitor) => coachMonitorLabels[monitor]).join(' or ')}`] }
}

// The coach's deadline line in a timed lesson ("316 due 07:06:46"), from the
// server's lesson clock. Practice with Tips on only: in Assessment, or with
// Tips off, only the trainer sees it (Haziq, 11 Dec). Scoring is unchanged.
export function getCoachDeadline(session: OccSessionState, nowMs: number) {
  if (!areTrainingAidsOn(session) || (session.scenarioMode !== 'RUNNING' && session.scenarioMode !== 'PAUSED')) {
    return undefined
  }

  const next = getLessonStatus(session, nowMs)?.next

  return next ? formatLessonDeadline(next) : undefined
}

// stepWhilePaused: the step stays in view while paused (a monitor whose lock
// banner already says the run is paused).
export function getCoachState(session: OccSessionState, { stepWhilePaused = false } = {}): CoachState {
  const definition = getTrainingScenarioDefinition(session.activeScenario.id)

  if (definition.id === 'idle') {
    return { kind: 'idle' }
  }

  if (session.scenarioMode === 'COMPLETE') {
    return { kind: 'complete' }
  }

  if (session.scenarioMode === 'READY') {
    return { kind: 'waiting' }
  }

  if (session.scenarioMode === 'PAUSED' && !stepWhilePaused) {
    return { kind: 'paused' }
  }

  const { taskResults } = scoreTrainingScenario(session)
  // A timed lesson's coach follows the train being launched or withdrawn; the
  // train before finishes its run to SKG NB or the depot by itself.
  const currentTrainId = isLessonScenario(session) ? getCurrentLessonTrainId(session) : undefined
  const currentIndex = currentTrainId ? taskResults.findIndex((task) => !task.complete && task.trainId === currentTrainId) : -1
  const index = currentIndex >= 0 ? currentIndex : taskResults.findIndex((task) => !task.complete)

  if (index < 0) {
    return { kind: 'done' }
  }

  // A lesson with several trains counts its SOP steps, the rows of its step
  // table (stepTable.ts): 316's first step is Step 1 of 13, not 14 of 40.
  const table = buildStepTable(taskResults)
  const row = table?.rows.findIndex((item) => item.cells.some((cell) => cell.task === taskResults[index])) ?? -1
  const position = !table
    ? { stepNumber: index + 1, totalSteps: taskResults.length }
    : row >= 0 ? { stepNumber: row + 1, totalSteps: table.rows.length } : {}

  return { hint: getStepHint(session, taskResults[index]), kind: 'step', ...position }
}
