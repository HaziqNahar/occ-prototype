import { acknowledgeAlarmRows, acknowledgesScenarioAlarm, prependAlarmRows } from '../alarmAcknowledgement'
import { applyCommsRequest } from '../comms/commsCatalog'
import type { CommsRequest } from '../comms/commsCatalog'
import { appendScenarioEvidence, createScenarioEvidence } from '../scenario'
import { completeScenarioTask, createMonitorEvent, createSummaryEvent } from '../scenarioWorkflow'
import { updateTrainDelay } from '../trainDelay'
import { getLineMapRouteStatus, updateLineMapRouteState } from '../screens/line-map/lineMapRouteState'
import { sessionCodesMatch } from '../sessionCode'
import { areTrainingAidsOn } from '../trainingAids'
import type { TrainingAid } from '../trainingAids'
import { applyTrainingScenarioRuntimeEvent, getActiveTrainingScenarioTargetTrainId } from '../trainingScenarios'
import type {
  MonitorAlarmRow,
  OccSessionState,
  ScenarioTaskId,
  TimetableViewDirection,
  TraineeParticipant,
  TrainStatus,
} from '../types'
import { getAlarmRowKey } from './types'
import type { SessionActor, SessionCommandResult, TimetableTripAction } from './types'

// Monitor 01 (alarms), Monitor 03 (timetable), the Calls panel and the trainee page.

const accepted = (session: OccSessionState): SessionCommandResult => ({ accepted: true, session })

// Only acknowledging the scenario's incident alarm is scored; any other row is
// simply acknowledged on the GWS.
export function acknowledgeAlarms(
  current: OccSessionState,
  rowKeys: readonly string[],
  keepRedTone = false,
): SessionCommandResult {
  const keys = new Set(rowKeys)
  const indexes = new Set(current.alarmSummaryRows.flatMap((row, index) => (keys.has(getAlarmRowKey(row)) ? [index] : [])))

  if (indexes.size === 0) {
    return { accepted: false, reason: 'Those alarm rows are no longer in the alarm summary.', session: current }
  }

  const options = { keepRedTone }

  if (!acknowledgesScenarioAlarm(current.alarmSummaryRows, indexes)) {
    return accepted({ ...current, alarmSummaryRows: acknowledgeAlarmRows(current.alarmSummaryRows, indexes, options) })
  }

  const guard = applyTrainingScenarioRuntimeEvent(current, {
    source: 'Monitor 01 Alarms',
    trainId: getActiveTrainingScenarioTargetTrainId(current) || '317',
    type: 'ALARM_ACKNOWLEDGED',
  })

  if (!guard.allowed) {
    return { accepted: false, reason: guard.next.scenarioNotice.text, session: guard.next }
  }

  return accepted({ ...guard.next, alarmSummaryRows: acknowledgeAlarmRows(current.alarmSummaryRows, indexes, options) })
}

const TRIP_ACTIONS: Record<TimetableTripAction, { state: string; status: TrainStatus; tone: MonitorAlarmRow['tone']; value: string }> = {
  'Creation of additional trips': { state: 'A>', status: 'WAIT', tone: 'yellow', value: 'ADDED' },
  'Service cancellation': { state: 'C>', status: 'HOLD', tone: 'red', value: 'CANCELLED' },
  'Service restoration': { state: '>', status: 'RUN', tone: 'yellow', value: 'RESTORED' },
  'Shift trips': { state: 'S>', status: 'WAIT', tone: 'yellow', value: 'SHIFTED' },
  'Trip interruption': { state: 'H>', status: 'HOLD', tone: 'orange', value: 'INTERRUPT' },
  'Trip modification': { state: 'M>', status: 'WAIT', tone: 'yellow', value: 'MODIFIED' },
}

export function isTimetableTripAction(value: unknown): value is TimetableTripAction {
  return typeof value === 'string' && value in TRIP_ACTIONS
}

// Trip regulation from the timetable's trip buttons.
export function applyTimetableTripAction(
  current: OccSessionState,
  trainId: string,
  sched: string,
  action: TimetableTripAction,
): SessionCommandResult {
  const meta = TRIP_ACTIONS[action]
  const taskId: ScenarioTaskId = action === 'Service restoration' ? 'dispatchTrain' : 'setRoute'
  const detail = `${action} accepted for Train ${trainId}.`
  const guard = completeScenarioTask(current, taskId, detail, 'Monitor 03 Timetable')

  if (!guard.allowed) {
    return { accepted: false, reason: guard.next.scenarioNotice.text, session: guard.next }
  }

  const event = createMonitorEvent(trainId, `Timetable ${action.toLowerCase()}: Train ${trainId}`, meta.value, meta.tone)

  return accepted({
    ...guard.next,
    alarmSummaryRows: prependAlarmRows([createSummaryEvent(event, meta.tone === 'red' ? 'red' : 'yellow')], current.alarmSummaryRows),
    eventRows: [event, ...current.eventRows].slice(0, 4),
    lineMap: updateLineMapRouteState(current.lineMap, { id: trainId }, getLineMapRouteStatus(meta.status)),
    selectedTrainId: trainId,
    timetableRows: current.timetableRows.map((row) => (
      row.train === trainId && row.sched === sched ? { ...row, state: meta.state } : row
    )),
    trains: current.trains.map((train) => (train.id === trainId ? { ...updateTrainDelay(train, meta.status), status: meta.status } : train)),
  })
}

export function setTimetableView(
  current: OccSessionState,
  view: { direction?: TimetableViewDirection; station?: string },
): SessionCommandResult {
  return accepted({
    ...current,
    timetableView: {
      ...current.timetableView,
      ...(view.direction ? { direction: view.direction } : {}),
      ...(view.station ? { station: view.station } : {}),
    },
  })
}

// A call made from the Calls panel. Scenario tasks that need calls are scored from these.
export function logCall(current: OccSessionState, request: CommsRequest): SessionCommandResult {
  const next = applyCommsRequest(current, request)

  return next === current
    ? { accepted: false, reason: 'Unknown call message.', session: current }
    : accepted(next)
}

// Counts a Show me or Locate for the run report. Only while aids show: in
// Assessment the coach is not drawn, so a use there cannot be real.
export function recordTrainingAidUse(current: OccSessionState, aid: TrainingAid): SessionCommandResult {
  if (!areTrainingAidsOn(current)) {
    return { accepted: false, reason: 'Training aids are off.', session: current }
  }

  if (current.scenarioMode !== 'RUNNING') {
    return { accepted: false, reason: 'No scenario is running.', session: current }
  }

  const used = current.assessmentMetrics.aidsUsed ?? { locate: 0, showMe: 0 }

  return accepted({
    ...current,
    assessmentMetrics: {
      ...current.assessmentMetrics,
      aidsUsed: aid === 'LOCATE' ? { ...used, locate: used.locate + 1 } : { ...used, showMe: used.showMe + 1 },
    },
  })
}

export function showNotice(current: OccSessionState, notice: OccSessionState['scenarioNotice']): SessionCommandResult {
  return accepted({ ...current, scenarioNotice: notice })
}

// One trainee per exercise.
export function getExerciseFullReason(current: OccSessionState) {
  const inIt = current.trainees[0]

  return `Exercise ${current.sessionMeta.exercise ?? 1} already has a trainee${inIt ? ` (${inIt.name})` : ''}. Remove them first.`
}

// Puts a trainee into this exercise as its Traffic Controller. An exercise has
// one trainee; the one already in it can join again (a reload, a new window).
export function addTrainee(current: OccSessionState, trainee: { id: string; name: string }, detail: string): SessionCommandResult {
  if (current.trainees.some((joined) => joined.email !== trainee.id)) {
    return { accepted: false, reason: getExerciseFullReason(current), session: current }
  }

  const participant: TraineeParticipant = {
    email: trainee.id,
    joinedAt: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
    monitor: 'Monitor 02 - Line Map',
    name: trainee.name.trim(),
    role: 'Traffic Controller',
    status: 'Joined',
  }

  return accepted({
    ...current,
    evidenceLog: appendScenarioEvidence(
      current.evidenceLog,
      createScenarioEvidence('Trainee', 'Trainee joined', 'info', `${participant.name} ${detail}`),
    ),
    trainees: [participant],
  })
}

// A signed-in trainee joins with the code on the trainer's screen.
export function joinTrainee(current: OccSessionState, code: string, actor: SessionActor): SessionCommandResult {
  if (actor.role !== 'trainee' || !actor.id) {
    return { accepted: false, reason: 'Sign in with a trainee account to join.', session: current }
  }

  if (!sessionCodesMatch(code, current.sessionMeta.code)) {
    return { accepted: false, reason: 'That code does not match. Check the code on your trainer’s screen.', session: current }
  }

  return addTrainee(current, { id: actor.id, name: actor.name }, 'joined as Traffic Controller.')
}

// Trainees can only leave themselves; a trainer can remove anyone.
export function leaveTrainee(current: OccSessionState, traineeId: string, actor: SessionActor): SessionCommandResult {
  if (actor.role === 'trainee' && actor.id !== traineeId) {
    return { accepted: false, reason: 'You can only leave the session yourself.', session: current }
  }

  return accepted({ ...current, trainees: current.trainees.filter((trainee) => trainee.email !== traineeId) })
}
