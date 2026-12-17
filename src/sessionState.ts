// Session model: creating, restoring and normalising OCC session state.
// Free of React and browser APIs so the backend can share it; the React hook
// that syncs it between screens lives in useOccSession.ts.
import {
  DEFAULT_NEL_TIMETABLE_NAME,
  createNelTimetableRows,
  createNelTrainRosterItems,
  normalizeNelTimetableName,
} from './data/nelTimetable'
import type { NelTimetableName, NelTrainRosterItem } from './data/nelTimetable'
import { createLineMapRuntimeState, LINE_MAP_LAYOUT_VERSION, clearStartupSignalRouteState, normalizeLineMapRuntimeState, resetLineMapRouteSegmentState } from './screens/line-map/lineMapRuntimeState'
import { clearTimetableGuideRouteState } from './screens/line-map/timetableRouteStateCleanup'
import { isLaunchTrainAwaitingItsTrip } from './screens/line-map/timetableLaunchHandoff'
import { getTimetablePlaybackTrainIds } from './screens/line-map/timetablePlayback'
import { isTrainAtPgcTurnback } from './screens/line-map/pgcTurnback'
import { clearLineMapPlatformDoorStatesForTrain } from './screens/line-map/platformDoorState'
import { MONITOR_WIDTH, initialTrains } from './screens/line-map/model'
import { getLaunchLesson } from './training-scenarios/launchLessonTrains'
import { getWithdrawalLesson } from './training-scenarios/withdrawalLessonTrains'
import {
  DEFAULT_TIMETABLE_VIEW_STATE,
  normalizeTimetableViewState,
} from './timetableViewState'
import {
  DEFAULT_TIMETABLE_CLOCK_STATE,
  normalizeTimetableClockState,
} from './timetableClockState'
import { createScenarioEvidence, scenarioTaskList } from './scenario'
import { keepFleetedRoutesSet } from './training-scenarios/fleetRoutes'
import type {
  AlarmSummaryRow,
  AssessmentTaskMetric,
  LineMapRuntimeState,
  MonitorAlarmRow,
  OccAssessmentMetrics,
  OccSessionMeta,
  OccSessionState,
  RunOutcome,
  ScenarioNotice,
  ScenarioTaskId,
  ScenarioTaskState,
  SessionLifecycle,
  TraineeParticipant,
  TimetableRow,
  TrainingMode,
  TrainDoorFailureState,
  TrainState,
} from './types'
import { createSessionCode } from './sessionCode'
import { serverNowMs } from './serverTime'
import { buildRunLedgerFromLog, createRunLedger } from './training-scenarios/runLedger'

const STALE_LINE_MAP_TRAIN_DELTAS = new Set([MONITOR_WIDTH - 1064, MONITOR_WIDTH * 2 - 2084, MONITOR_WIDTH * 3 - 3066, -164, -16, -2, 2, 3, 10])

export const alarmRows: MonitorAlarmRow[] = [
  {
    level: 'S',
    time: '05/11 11:00:06',
    asset: 'SIG/SKG/RT1/SIGN0655',
    message: 'Signal S655: Signal Lamp Filament Status',
    value: 'BURNT',
    tone: 'orange',
  },
  {
    level: 'S',
    time: '05/11 11:02:17',
    asset: 'EMU/032/TRN/XXXXXXX',
    message: 'Train 032: Action Needed (from operator for recovery)',
    value: 'YES',
    tone: 'red',
  },
  {
    level: 'S',
    time: '05/11 11:02:17',
    asset: 'EMU/032/TRN/XXXXXXX',
    message: 'Train 032: Train ITAMA Status',
    value: 'NOT GRANTED',
    tone: 'yellow',
  },
  {
    level: 'S',
    time: '05/11 11:02:21',
    asset: 'EMU/049/TRN/XXXXXXX',
    message: 'Train 049: Train Hold',
    value: 'APPLIED',
    tone: 'yellow',
  },
]

export const trainingModeDetails: Record<TrainingMode, { label: string; title: string; cue: string; report: string }> = {
  PRACTICE: {
    label: 'Practice',
    title: 'Guided practice mode',
    cue: 'Tips and trainer step controls are visible.',
    report: 'Guided learning with trainer support.',
  },
  ASSESSMENT: {
    label: 'Assessment',
    title: 'Assessment mode',
    cue: 'Tips hidden. The lesson fails at the first wrong command.',
    report: 'Timed competency check with reduced guidance.',
  },
  PLAYER: {
    label: 'Player',
    title: 'Player replay mode',
    cue: 'Auto-run playback walks through the scenario.',
    report: 'Playback for review and assessment preparation.',
  },
}

const scenarioTaskThresholds: Record<ScenarioTaskId, number> = {
  ackAlarm: 45,
  completeScenario: 150,
  dispatchTrain: 105,
  selectTrain: 20,
  setRoute: 75,
}

export const initialScenarioTasks: ScenarioTaskState = {
  ackAlarm: false,
  completeScenario: false,
  dispatchTrain: false,
  selectTrain: false,
  setRoute: false,
}


export const initialScenarioNotice: ScenarioNotice = {
  text: 'Ready. Choose a scenario and load it to start the exercise.',
  tone: 'info',
}

export const initialActiveScenario = {
  duration: '00:00',
  id: 'idle',
  incident: 'None',
  target: 'No active scenario',
  title: 'Idle',
}

// Trainees join from the trainee page; a new session starts with nobody joined.
export const initialTrainees: TraineeParticipant[] = []

export const alarmSummaryRows: AlarmSummaryRow[] = [
  {
    ack: 'Y',
    avl: '',
    mms: 'S',
    timestamp: '21/06/26 06:55:01',
    asset: 'SIG/VKN/B2/DMS0501',
    description: 'DMS: Timetable Loading Acknowledgement',
    value: 'NO ACK',
    tone: 'yellow',
  },
  {
    ack: 'Y',
    avl: '',
    mms: 'S',
    timestamp: '21/06/26 06:55:01',
    asset: 'SIG/SKG/B2/DMS1401',
    description: 'DMS: Timetable Loading Acknowledgement',
    value: 'NO ACK',
    tone: 'yellow',
  },
  {
    ack: 'Y',
    avl: '',
    mms: 'S',
    timestamp: '21/06/26 06:55:01',
    asset: 'SIG/HGN/B2/DMS0401',
    description: 'DMS: Timetable Loading Acknowledgement',
    value: 'NO ACK',
    tone: 'yellow',
  },
  {
    ack: 'Y',
    avl: '',
    mms: 'S',
    timestamp: '21/06/26 06:55:01',
    asset: 'SIG/PGC/B2/DMS1700',
    description: 'DMS: Timetable Loading Acknowledgement',
    value: 'NO ACK',
    tone: 'yellow',
  },
  {
    ack: 'Y',
    avl: '',
    mms: 'S',
    timestamp: '21/06/26 06:55:01',
    asset: 'SIG/SER/B2/DMS0601',
    description: 'DMS: Timetable Loading Acknowledgement',
    value: 'NO ACK',
    tone: 'yellow',
  },
]

// The reference OCC display reports the full alarm archive count while only
// the current rows are rendered in the viewport. Each alarm raised during the
// session adds to that baseline.
export const ALARM_SUMMARY_TOTAL = 63

const baselineAlarmKeys = new Set(alarmSummaryRows.map((row) => `${row.timestamp}|${row.asset}|${row.description}`))

function isSessionAlarm(row: AlarmSummaryRow) {
  return !baselineAlarmKeys.has(`${row.timestamp}|${row.asset}|${row.description}`)
}

// A row from the reference display (already there at shift start), not one
// raised in this exercise (OCC-14).
export function isReferenceAlarm(row: AlarmSummaryRow) {
  return !isSessionAlarm(row)
}

export const REFERENCE_ALARM_TEXT = 'Reference alarm: on the display at shift start'

export function getAlarmSummaryCounts(rows: readonly AlarmSummaryRow[]) {
  return {
    notAcknowledged: rows.filter((row) => row.ack === 'N').length,
    total: ALARM_SUMMARY_TOTAL + rows.filter(isSessionAlarm).length,
  }
}

// What the Total box counts, said on hover: the reference count apart from
// this exercise's alarms.
export function getAlarmTotalTitle(rows: readonly AlarmSummaryRow[]) {
  return `${ALARM_SUMMARY_TOTAL} reference + ${rows.filter(isSessionAlarm).length} in this exercise`
}

export type AlarmBannerRow = {
  asset: string
  description: string
  mms: string
  // From the reference display, not this exercise.
  reference?: boolean
  time: string
  tone: 'grey' | 'orange' | 'red' | 'yellow'
  value: string
}

// Alarms already on the display when the shift starts.
const BASELINE_ALARM_BANNER_ROWS: AlarmBannerRow[] = [
  { asset: 'EMU/008/TRN/XXXXXXX', description: 'Train 008: Train ITAMA Status', mms: 'S', reference: true, time: '21/06 06:59:23', tone: 'yellow', value: 'NOT GRANTED' },
  { asset: 'EMU/028/TRN/XXXXXXX', description: 'Train 028 Car 055: DT TCI Status', mms: 'S', reference: true, time: '21/06 08:29:29', tone: 'orange', value: 'FAILURE' },
  { asset: 'EMU/026/TRN/XXXXXXX', description: 'Train 026: TCI communication status through radio', mms: 'S', reference: true, time: '21/06 08:55:58', tone: 'orange', value: 'FAILURE' },
  { asset: 'EMU/032/TRN/XXXXXXX', description: 'Train 032 Car 063: DT Driving Console Cover Status', mms: 'S', reference: true, time: '21/06 09:08:24', tone: 'orange', value: 'OPENED (ACTIVE)' },
]

const ALARM_BANNER_SIZE = 4

// The header panel lists the latest alarms, oldest first, as the SCADA header does.
export function getAlarmBannerRows(rows: readonly AlarmSummaryRow[]): AlarmBannerRow[] {
  const sessionRows = rows.filter(isSessionAlarm).reverse().map((row) => ({
    asset: row.asset,
    description: row.description,
    mms: row.mms,
    time: row.timestamp.replace(/^(\d\d\/\d\d)\/\d\d /, '$1 '),
    tone: row.tone,
    value: row.value,
  }))

  return [...BASELINE_ALARM_BANNER_ROWS, ...sessionRows].slice(-ALARM_BANNER_SIZE)
}

const timetableRowsByName = new Map<NelTimetableName, TimetableRow[]>()
const trainRosterItemsByName = new Map<NelTimetableName, NelTrainRosterItem[]>()

export function getTimetableRows(timetableName: NelTimetableName = DEFAULT_NEL_TIMETABLE_NAME): TimetableRow[] {
  let rows = timetableRowsByName.get(timetableName)

  if (!rows) {
    rows = createNelTimetableRows({ timetable: timetableName })
    timetableRowsByName.set(timetableName, rows)
  }

  return rows
}

function getTrainRosterItems(timetableName: NelTimetableName): NelTrainRosterItem[] {
  let items = trainRosterItemsByName.get(timetableName)

  if (!items) {
    items = createNelTrainRosterItems({ timetable: timetableName })
    trainRosterItemsByName.set(timetableName, items)
  }

  return items
}

const lineMapTrainPlacementById = new Map(initialTrains.map((train) => [train.id, train]))

function getTimetableRowKey(row: TimetableRow) {
  return [
    row.run,
    row.sched,
    row.train,
    row.originPoint,
    row.originTime,
    row.stationPoint,
    row.stationTime,
    row.destinationPoint,
    row.destinationTime,
  ].join('|')
}

export function normalizeTimetableRows(
  rows: TimetableRow[] | undefined,
  timetableName: NelTimetableName = DEFAULT_NEL_TIMETABLE_NAME,
): TimetableRow[] {
  const timetableRows = getTimetableRows(timetableName)

  if (!rows?.length) {
    return timetableRows
  }

  const normalizedRows = rows.filter((row) => !(row.originPoint === 'HBFS' && row.stationPoint === 'SKGN' && row.sched !== ''))
  const hasTimetableRows = normalizedRows.some((row) => row.run === 'NB' || row.run === 'SB')

  if (!hasTimetableRows) {
    return timetableRows
  }

  const storedRowsByKey = new Map(normalizedRows.map((row) => [getTimetableRowKey(row), row]))
  const activeRowsAreStored = timetableRows.every((row) => storedRowsByKey.has(getTimetableRowKey(row)))

  if (activeRowsAreStored && normalizedRows.length === timetableRows.length) {
    return normalizedRows
  }

  return timetableRows.map((row) => {
    const storedRow = storedRowsByKey.get(getTimetableRowKey(row))

    return storedRow
      ? {
          ...row,
          state: storedRow.state,
        }
      : row
  })
}

function clearTrainOwnedRouteState(
  lineMap: Partial<LineMapRuntimeState> | undefined,
  trainIds: ReadonlySet<string>,
): LineMapRuntimeState {
  const current = normalizeLineMapRuntimeState(lineMap)
  const routeSegments = { ...current.routeSegments }

  Object.entries(routeSegments).forEach(([segmentId, state]) => {
    if (trainIds.has(state.trainId)) {
      resetLineMapRouteSegmentState(routeSegments, segmentId)
    }
  })

  return {
    ...current,
    routeSegments,
  }
}

export function clearInactiveTimetablePlaybackTrains(
  current: OccSessionState,
  activeTrainIds: ReadonlySet<string>,
  // Trains the timetable has standing at PGC now (pgcTurnback.ts), when the
  // time is known; otherwise any standing train with a turnback to come.
  pgcStandingTrainIds?: ReadonlySet<string>,
): OccSessionState {
  const timetablePlaybackTrainIds = new Set(getTimetablePlaybackTrainIds(current.timetableRows))
  const scenarioTargetTrainId = current.activeScenario.targetTrainId
  const launchLessonTrainIds = new Set(current.scenarioMode === 'IDLE'
    ? []
    : getLaunchLesson(current.activeScenario.id)?.trains.map((train) => train.trainId) ?? [])
  // A train whose trip is still under way is active (its plan is scheduled);
  // anything else left over is cleared, even during a scenario, so finished
  // trips cannot pile up on the map. A launch lesson train handed over at SKG
  // NB before its timetable trip has started stays there until the trip takes
  // it on (timetableLaunchHandoff.ts). A train turning back at PGC stands on
  // its platform until its southbound trip starts (pgcTurnback.ts).
  const inactiveTrainIds = current.trains
    .filter((train) => (
      (train.timetablePlayback || timetablePlaybackTrainIds.has(train.id))
      && !activeTrainIds.has(train.id)
      && train.id !== scenarioTargetTrainId
      && !isLaunchTrainAwaitingItsTrip(train, launchLessonTrainIds)
      && !(pgcStandingTrainIds ? pgcStandingTrainIds.has(train.id) : isTrainAtPgcTurnback(current.timetableRows, train))
    ))
    .map((train) => train.id)

  if (inactiveTrainIds.length === 0) {
    return current
  }

  const inactiveTrainIdSet = new Set(inactiveTrainIds)
  const cleanedLineMap = inactiveTrainIds.reduce(
    (lineMap, trainId) => clearLineMapPlatformDoorStatesForTrain(lineMap, trainId),
    clearTrainOwnedRouteState(current.lineMap, inactiveTrainIdSet),
  )

  return {
    ...current,
    lineMap: cleanedLineMap,
    trains: current.trains.map((train) => (
      inactiveTrainIdSet.has(train.id)
        ? {
            ...train,
            isMoving: false,
            lineMapVisible: false,
            occupancySegmentId: undefined,
            timetablePlayback: false,
          }
        : train
    )),
  }
}

export function getTimetablePlaybackTrainIdSet(trains: readonly TrainState[]) {
  return new Set(trains
    .filter((train) => train.timetablePlayback)
    .map((train) => train.id))
}

function cleanSessionTimetableGuideRouteState(session: OccSessionState): OccSessionState {
  const cleanedLineMap = clearTimetableGuideRouteState(
    session.lineMap,
    getTimetablePlaybackTrainIdSet(session.trains),
  )

  return cleanedLineMap === session.lineMap
    ? session
    : {
        ...session,
        lineMap: cleanedLineMap,
      }
}

function revealActiveScenarioTargetTrain(session: OccSessionState): OccSessionState {
  const targetTrainId = session.activeScenario.targetTrainId

  // A timed lesson places its trains itself (launchLesson.ts, withdrawalLesson.ts).
  if (!targetTrainId || session.scenarioMode !== 'RUNNING' || getLaunchLesson(session.activeScenario.id) || getWithdrawalLesson(session.activeScenario.id)) {
    return session
  }

  let changed = false
  const trains = session.trains.map((train) => {
    if (train.id !== targetTrainId) {
      return train
    }

    const nextTrain = {
      ...train,
      lineMapVisible: true,
      timetablePlayback: false,
    }

    if (nextTrain.lineMapVisible === train.lineMapVisible && nextTrain.timetablePlayback === train.timetablePlayback) {
      return train
    }

    changed = true
    return nextTrain
  })

  return changed
    ? {
        ...session,
        trains,
      }
    : session
}

export function createSessionMeta(lifecycle: SessionLifecycle = 'CREATED', now = serverNowMs()): OccSessionMeta {
  const createdAt = new Date(now).toISOString()

  return {
    // Each new or reset session gets a fresh code; the backend keeps it until the next reset.
    code: createSessionCode(),
    createdAt,
    lifecycle,
    screens: {},
    trainer: 'MNADZRULS [TSR1] @ OCC',
  }
}

export function createAssessmentMetrics(): OccAssessmentMetrics {
  const tasks = scenarioTaskList.reduce((currentTasks, task) => ({
    ...currentTasks,
    [task.id]: {
      label: task.label,
      status: 'PENDING',
      taskId: task.id,
      thresholdSeconds: scenarioTaskThresholds[task.id],
    } satisfies AssessmentTaskMetric,
  }), {} as OccAssessmentMetrics['tasks'])

  return {
    aidsUsed: { locate: 0, showMe: 0 },
    lateTasks: 0,
    onTimeTasks: 0,
    result: 'INCOMPLETE',
    tasks,
  }
}

function normalizeAssessmentMetrics(metrics: Partial<OccAssessmentMetrics> | undefined): OccAssessmentMetrics {
  const fallback = createAssessmentMetrics()
  const tasks = scenarioTaskList.reduce((currentTasks, task) => ({
    ...currentTasks,
    [task.id]: {
      ...fallback.tasks[task.id],
      ...metrics?.tasks?.[task.id],
    },
  }), {} as OccAssessmentMetrics['tasks'])

  // A session saved before Pass/Fail only: its Needs review is Stopped, and
  // its score figures are dropped.
  const kept: Partial<OccAssessmentMetrics> & { rejectedActions?: number; score?: number } = { ...metrics }

  delete kept.rejectedActions
  delete kept.score

  const result = (kept.result as string | undefined) === 'NEEDS_REVIEW' ? 'STOPPED' : kept.result

  Object.values(tasks).forEach((task) => delete (task as { score?: number }).score)

  return {
    ...fallback,
    ...kept,
    ...(result ? { result } : {}),
    tasks,
  }
}

function getOpenPauseMs(meta: Pick<OccSessionMeta, 'pausedAt'>, atMs: number) {
  const pausedAtMs = meta.pausedAt ? Date.parse(meta.pausedAt) : Number.NaN

  return Number.isFinite(pausedAtMs) ? Math.max(0, atMs - pausedAtMs) : 0
}

// Time the run has spent paused up to atMs (epoch ms).
export function getRunPausedMs(meta: Pick<OccSessionMeta, 'pausedAt' | 'pausedSeconds'> | undefined, atMs: number) {
  if (!meta) {
    return 0
  }

  return Math.max(0, (meta.pausedSeconds ?? 0) * 1000) + getOpenPauseMs(meta, atMs)
}

// Run time from startedAt to atMs, leaving paused time out.
export function getRunElapsedSeconds(
  meta: Pick<OccSessionMeta, 'pausedAt' | 'pausedSeconds' | 'startedAt'> | undefined,
  atMs: number,
  startedAtMs = meta?.startedAt ? Date.parse(meta.startedAt) : Number.NaN,
) {
  if (!Number.isFinite(startedAtMs) || !Number.isFinite(atMs)) {
    return 0
  }

  return Math.max(0, (atMs - startedAtMs - getRunPausedMs(meta, atMs)) / 1000)
}

function createInitialTrainStates(timetableName: NelTimetableName = DEFAULT_NEL_TIMETABLE_NAME): TrainState[] {
  return getTrainRosterItems(timetableName).map((item) => {
    const placement = lineMapTrainPlacementById.get(item.trainNumber)

    return {
      ...(placement ?? {
        direction: item.service === 'SB' ? 'left' as const : 'right' as const,
        id: item.trainNumber,
        service: item.service,
        status: 'WAIT' as const,
        x: 0,
        y: 0,
      }),
      doorFailureState: undefined,
      itamaAuthorisedPreparationConfirmed: false,
      itamaGranted: true,
      itamaNotAuthorisedPreparationConfirmed: false,
      itamaStatus: 'GRANTED',
      isMoving: false,
      lineMapVisible: false,
      readinessMode: placement?.readinessMode ?? 'MAINLINE_SERVICE',
      scheduleNumber: item.firstScheduleNumber,
      service: placement?.service ?? item.service,
      trainNumber: item.trainNumber,
    }
  })
}

// A train as the timetable's roster starts it.
export function getBaselineTrainState(timetableName: NelTimetableName, trainId: string) {
  return createInitialTrainStates(timetableName).find((train) => train.id === trainId)
}

// A new run on the same timetable starts clean: the previous run's train goes
// back to where it normally is, its timetable trip returns to the plan, and the
// alarm list starts from the shift's opening alarms, so an old incident alarm
// can neither confuse the trainee nor be acknowledged for credit.
export function clearPreviousScenarioRun(session: OccSessionState): OccSessionState {
  // A timed lesson's trains (not yet handed to the timetable) all go back.
  const lessonTrainIds = (getLaunchLesson(session.activeScenario.id) ?? getWithdrawalLesson(session.activeScenario.id))?.trains
    .map((train) => train.trainId)
    .filter((trainId) => session.trains.some((train) => train.id === trainId && train.timetablePlayback !== true))
  const previousTrainIds = new Set(lessonTrainIds ?? [session.activeScenario.targetTrainId ?? ''])
  const baselineTrains = createInitialTrainStates(session.timetableName).filter((train) => previousTrainIds.has(train.id))
  const plannedRows = getTimetableRows(session.timetableName)

  return {
    ...session,
    alarmSummaryRows,
    eventRows: alarmRows,
    timetableRows: session.timetableRows.flatMap((row) => {
      if (!previousTrainIds.has(row.train)) {
        return [row]
      }

      const planned = plannedRows.find((item) => item.train === row.train && item.sched === row.sched)

      return planned ? [planned] : []
    }),
    trains: session.trains.map((train) => baselineTrains.find((baseline) => baseline.id === train.id) ?? train),
  }
}

export function createInitialSession(
  trainingMode: TrainingMode = 'PRACTICE',
  timetableName: NelTimetableName = DEFAULT_NEL_TIMETABLE_NAME,
): OccSessionState {
  return {
    activeScenario: initialActiveScenario,
    alarmSummaryRows,
    assessmentMetrics: createAssessmentMetrics(),
    cycleMode: 'NONE',
    evidenceLog: [
      createScenarioEvidence(
        'IOS',
        'Session initialized',
        'info',
        `${trainingModeDetails[trainingMode].label} session ready for IOS training scenario selection.`,
      ),
    ],
    eventRows: alarmRows,
    lineMap: createLineMapRuntimeState(),
    scenarioMode: 'IDLE',
    sessionMeta: createSessionMeta(),
    scenarioNotice: initialScenarioNotice,
    scenarioRevision: 0,
    scenarioStep: 0,
    scenarioTasks: initialScenarioTasks,
    routeFleetStatuses: {},
    selectedTrainId: '317',
    timetableClock: DEFAULT_TIMETABLE_CLOCK_STATE,
    timetableName,
    timetableRows: getTimetableRows(timetableName),
    timetableView: DEFAULT_TIMETABLE_VIEW_STATE,
    trainingAids: true,
    trainingMode,
    trainees: initialTrainees,
    trains: createInitialTrainStates(timetableName),
    runLedger: createRunLedger(),
    updatedAt: serverNowMs(),
  }
}

export function createResetSessionState(
  trainingMode: TrainingMode = 'PRACTICE',
  updatedAt = serverNowMs(),
  scenarioRevision = 0,
  timetableName: NelTimetableName = DEFAULT_NEL_TIMETABLE_NAME,
): OccSessionState {
  const baseSession = createInitialSession(trainingMode, timetableName)
  const baselineReady = isTrainBaselineSession(baseSession)

  return cleanSessionTimetableGuideRouteState({
    ...baseSession,
    scenarioNotice: {
      text: baselineReady
        ? 'Train reset complete. Trains, routes and movement state returned to baseline.'
        : 'Train reset requested. Review train baseline state.',
      tone: baselineReady ? 'success' : 'warning',
    },
    scenarioRevision,
    updatedAt,
  })
}

function isTrainBaselineSession(session: OccSessionState) {
  const baselineTrains = createInitialTrainStates(session.timetableName)

  return baselineTrains.every((baselineTrain) => {
    const train = session.trains.find((item) => item.id === baselineTrain.id)

    return Boolean(train)
      && train?.x === baselineTrain.x
      && train?.y === baselineTrain.y
      && train?.direction === baselineTrain.direction
      && train?.status === baselineTrain.status
      && train?.isMoving !== true
      && !train?.doorFailureState
  })
}

function mergeStoredTrains(
  storedTrains: TrainState[] | undefined,
  preserveGeometry = true,
  timetableName: NelTimetableName = DEFAULT_NEL_TIMETABLE_NAME,
): TrainState[] {
  if (!storedTrains) {
    return createInitialTrainStates(timetableName)
  }

  const storedById = new Map(storedTrains.map((train) => [train.id, train]))

  return createInitialTrainStates(timetableName).map((train) => {
    const stored = storedById.get(train.id)

    if (!stored) {
      return train
    }

    if (train.id === '314') {
      return {
        ...train,
        ...stored,
        itamaGranted: stored.itamaGranted ?? train.itamaGranted,
        readinessMode: stored.readinessMode ?? train.readinessMode,
      }
    }

    // A train on the map on a block was put there by this layout's steps: it
    // stays where it was after a restart. The old-layout offsets only apply
    // to a train with no block (309 standing at PGCS, x 4460, is 3 px from
    // its roster x 4463 and was being reset off the map).
    const isOnBlock = stored.lineMapVisible === true && Boolean(stored.occupancySegmentId)
    const hasStaleGeometry = !isOnBlock && STALE_LINE_MAP_TRAIN_DELTAS.has(Math.round(train.x - stored.x))

    if (preserveGeometry && !hasStaleGeometry) {
      return {
        ...train,
        ...stored,
        direction: getMergedStoredTrainDirection(train, stored),
        itamaGranted: stored.itamaGranted ?? train.itamaGranted,
        readinessMode: stored.readinessMode ?? train.readinessMode,
        y: stored.y ?? train.y,
      }
    }

    return {
      ...train,
      direction: getMergedStoredTrainDirection(train, stored),
      status: stored.status ?? train.status,
    }
  })
}

function getMergedStoredTrainDirection(train: TrainState, stored: TrainState): TrainState['direction'] {
  return stored.direction ?? train.direction
}

// The door fault train is the scenario's target; sessions from before targets were
// chosen per run used Train 317.
function getDoorFaultTrainId(session: Partial<OccSessionState>) {
  return session.activeScenario?.targetTrainId ?? '317'
}

function hasTrain317DoorFaultIncident(session: Partial<OccSessionState>) {
  return session.scenarioMode === 'RUNNING'
    && Number(session.scenarioStep ?? 0) >= 2
    && String(session.activeScenario?.incident ?? '').trim().toLowerCase() === 'door fault'
}

function getTrain317DoorFailureStateFromRows(session: Partial<OccSessionState>): TrainDoorFailureState | null {
  const rows = [
    ...(session.eventRows ?? []).map((row) => ({
      message: row.message,
      value: row.value,
    })),
    ...(session.alarmSummaryRows ?? []).map((row) => ({
      message: row.description,
      value: row.value,
    })),
  ]

  for (const row of rows) {
    const message = String(row.message ?? '').toLowerCase()
    const value = String(row.value ?? '').toUpperCase()

    if (!message.includes(`train ${getDoorFaultTrainId(session)}`)) {
      continue
    }

    switch (value) {
      case 'CYCLE DOOR REQUESTED':
        return 'CYCLE_DOOR_REQUESTED'
      case 'CLOSED/LOCKED':
        return 'CLOSED_LOCKED_CONFIRMED'
      case 'DOOR ISOLATED':
        return 'DOOR_ISOLATED'
      case 'AUTHORISED TO MOVE':
      case 'AUTHORIZED TO MOVE':
        return 'AUTHORIZED_TO_MOVE'
      case 'WITHDRAW FROM SERVICE':
        return 'WITHDRAW_FROM_SERVICE'
      default:
        break
    }
  }

  return null
}

// Legacy door-fault scenario: derives the target train's door state from alarm rows.
export function inferTrain317DoorFailureState(session: Partial<OccSessionState>, trains: TrainState[]) {
  if (!hasTrain317DoorFaultIncident(session)) {
    return trains
  }

  const derivedDoorFailureState = getTrain317DoorFailureStateFromRows(session)

  return trains.map((train) => {
    if (train.id !== getDoorFaultTrainId(session)) {
      return train
    }

    if (derivedDoorFailureState) {
      return {
        ...train,
        doorFailureState: derivedDoorFailureState,
      }
    }

    if (train.doorFailureState && train.doorFailureState !== 'NORMAL') {
      return train
    }

    return {
      ...train,
      doorFailureState: 'FAULT_ALARM' as const,
    }
  })
}

export function normalizeClientSession(session: OccSessionState): OccSessionState {
  const lineMap = normalizeLineMapRuntimeState(session.lineMap)
  const timetableName = normalizeNelTimetableName(session.timetableName)
  const trains = mergeStoredTrains(session.trains, session.lineMap?.layoutVersion === LINE_MAP_LAYOUT_VERSION, timetableName)

  return revealActiveScenarioTargetTrain(cleanSessionTimetableGuideRouteState({
    ...session,
    lineMap,
    timetableClock: normalizeTimetableClockState(session.timetableClock),
    timetableName,
    timetableRows: normalizeTimetableRows(session.timetableRows, timetableName),
    timetableView: normalizeTimetableViewState(session.timetableView),
    trains: inferTrain317DoorFailureState(session, trains),
  }))
}

// Rebuilds a full session from a saved copy (browser storage or the backend
// database), filling anything older versions did not store.
export function restoreSession(parsed: Partial<OccSessionState>): OccSessionState {
  try {
    const timetableName = normalizeNelTimetableName(parsed.timetableName)
    const storedTrains = mergeStoredTrains(parsed.trains, parsed.lineMap?.layoutVersion === LINE_MAP_LAYOUT_VERSION, timetableName)
    const storedLineMap = normalizeLineMapRuntimeState(parsed.lineMap)
    const lineMap = clearTimetableGuideRouteState(
      keepFleetedRoutesSet(storedLineMap, clearStartupSignalRouteState(storedLineMap), parsed.routeFleetStatuses),
      getTimetablePlaybackTrainIdSet(storedTrains),
    )

    const nextSession: OccSessionState = {
      ...createInitialSession('PRACTICE', timetableName),
      ...parsed,
      activeScenario: parsed.activeScenario ?? initialActiveScenario,
      alarmSummaryRows: parsed.alarmSummaryRows ?? alarmSummaryRows,
      assessmentMetrics: normalizeAssessmentMetrics(parsed.assessmentMetrics),
      evidenceLog: parsed.evidenceLog ?? [],
      eventRows: parsed.eventRows ?? alarmRows,
      scenarioMode: parsed.scenarioMode ?? 'IDLE',
      sessionMeta: {
        ...createSessionMeta(parsed.scenarioMode === 'COMPLETE' ? 'COMPLETE' : 'CREATED'),
        ...parsed.sessionMeta,
        screens: parsed.sessionMeta?.screens ?? {},
      },
      scenarioNotice: parsed.scenarioNotice ?? initialScenarioNotice,
      scenarioRevision: parsed.scenarioRevision ?? 0,
      scenarioStep: parsed.scenarioStep ?? 0,
      scenarioTasks: { ...initialScenarioTasks, ...parsed.scenarioTasks },
      routeFleetStatuses: parsed.routeFleetStatuses ?? {},
      lineMap,
      timetableClock: normalizeTimetableClockState(parsed.timetableClock),
      timetableName,
      timetableRows: normalizeTimetableRows(parsed.timetableRows, timetableName),
      timetableView: normalizeTimetableViewState(parsed.timetableView),
      trainingAids: parsed.trainingAids ?? true,
      trainingMode: parsed.trainingMode ?? 'PRACTICE',
      trainees: parsed.trainees ?? initialTrainees,
      trains: storedTrains,
      updatedAt: serverNowMs(),
    }

    // A session saved before the run ledger existed gets it from its log.
    if (!parsed.runLedger) {
      nextSession.runLedger = buildRunLedgerFromLog(nextSession)
    }

    // A run saved before Pass/Fail only: its Needs review is Stopped.
    const savedOutcome = nextSession.runLedger.outcome as (RunOutcome & { result: string }) | undefined

    if (savedOutcome && (savedOutcome.result as string) === 'NEEDS_REVIEW') {
      nextSession.runLedger = { ...nextSession.runLedger, outcome: { ...savedOutcome, reason: 'STOPPED', result: 'STOPPED' } }
    }

    return revealActiveScenarioTargetTrain({
      ...nextSession,
      trains: inferTrain317DoorFailureState(nextSession, nextSession.trains),
    })
  } catch {
    return createInitialSession()
  }
}

// Run after every command: clears timetable guide routes, keeps the scenario train
// on the map and derives the legacy door-fault state from the alarm rows.
export function finalizeSessionUpdate(session: OccSessionState): OccSessionState {
  const revealed = revealActiveScenarioTargetTrain(cleanSessionTimetableGuideRouteState(session))
  const trains = inferTrain317DoorFailureState(revealed, revealed.trains)

  return trains === revealed.trains ? revealed : { ...revealed, trains }
}
