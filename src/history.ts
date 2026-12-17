import { getCommsMessage } from './comms/commsCatalog'
import type { SessionCommandType } from './session-commands/types'
import { getNotesStatus } from './reportNotes'
import type { NotesStatus, SignedNotes } from './reportNotes'
import { trainingAidLabels } from './trainingAids'
import type { TrainingAid } from './trainingAids'

// Past runs and trainee progress, built from the archived reports (judged by the
// server) and the action log. Shared by the server (server/history.ts) and pages.

export type RunTrainee = { id: string; name: string }

export type RunSummary = {
  // Show me / Locate uses in a Practice run; missing on older reports.
  aidsUsed?: { locate: number; showMe: number }
  // The run reached Complete (otherwise the trainer saved notes mid-run).
  completed: boolean
  completedAt?: string
  durationLabel?: string
  exercise?: number
  // Why a timed lesson failed (the Report's first To discuss line); missing on other runs.
  failReason?: string
  id: string
  mode?: string
  // The trainer's notes now, their version and whether a sign-off covers
  // them; signed: the last signed version (src/reportNotes.ts).
  notes: string
  notesStatus: NotesStatus
  notesVersion: number
  // The trainee's refused actions, oldest first; missing on older reports.
  refusals?: string[]
  // PASS, FAIL or STOPPED (the trainer ended the run, or it never finished).
  result: 'PASS' | 'FAIL' | 'STOPPED'
  // The scenario the run was; missing on older reports.
  scenarioId?: string
  scenarioTitle: string
  sessionCode?: string
  sessionId?: string
  signed?: SignedNotes
  startedAt?: string
  trainees: RunTrainee[]
}

export type RunTaskResult = {
  complete: boolean
  critical?: boolean
  // The step's id, and its lesson train (a lesson with several trains); older
  // reports may lack them (src/stepTable.ts reads the train from the id).
  id?: string
  label: string
  monitor?: string
  trainId?: string
}

// One command from the action log, during the run.
export type RunActionEntry = {
  accepted: boolean | null
  actionType: string | null
  actor: string | null
  actorRole: string | null
  at: string
  detail: string | null
  // What it was about: the train, the call, the state.
  subject?: string
}

export type RunDetail = RunSummary & {
  actions: RunActionEntry[]
  averageResponseSeconds?: number
  tasks: RunTaskResult[]
}

export type ScenarioProgress = {
  fails: number
  lastResult: RunSummary['result']
  lastRunAt?: string
  passes: number
  runs: number
  scenarioTitle: string
}

export type TraineeProgress = {
  byScenario: ScenarioProgress[]
  // Newest first.
  runs: RunSummary[]
  totals: {
    completed: number
    failed: number
    passed: number
    runs: number
  }
  trainee: RunTrainee
}

const asString = (value: unknown) => (typeof value === 'string' && value ? value : undefined)
const asNumber = (value: unknown) => (typeof value === 'number' && Number.isFinite(value) ? value : 0)

// A stored result as Pass, Fail or Stopped. Runs saved before Pass/Fail only
// may say "Needs review" or "In progress": they read as Stopped.
export function toRunResult(value: unknown): RunSummary['result'] {
  const text = typeof value === 'string' ? value.toUpperCase() : ''

  return text === 'PASS' ? 'PASS' : text === 'FAIL' ? 'FAIL' : 'STOPPED'
}
const pad = (value: number) => String(value).padStart(2, '0')

// A run's id: its session and when it started. The server keys its report by
// it, so the console can link to a run it has just ended.
export function getRunId(sessionId: string, startedAt: string | undefined) {
  return `${sessionId}#${startedAt ?? 'not-started'}`
}

// Run time as mm:ss, or h:mm:ss past an hour (a run left open overnight).
export function formatDuration(totalSeconds: number) {
  const seconds = Math.max(0, Math.floor(totalSeconds))
  const hours = Math.floor(seconds / 3600)

  return hours > 0
    ? `${hours}:${pad(Math.floor((seconds % 3600) / 60))}:${pad(seconds % 60)}`
    : `${pad(Math.floor(seconds / 60))}:${pad(seconds % 60)}`
}

// Date and time as DD/MM/YYYY HH:MM, the same on every page and browser.
export function formatDateTime(value: string | number | Date | undefined) {
  const date = value === undefined || value === '' ? null : new Date(value)

  if (!date || Number.isNaN(date.getTime())) {
    return '—'
  }

  return `${pad(date.getDate())}/${pad(date.getMonth() + 1)}/${date.getFullYear()} ${formatClock(date)}`
}

// Time of day as HH:MM (24-hour).
export function formatClock(date: Date = new Date()) {
  return `${pad(date.getHours())}:${pad(date.getMinutes())}`
}

// An evidence row's stored time ("14:03:27", or "02:03:27 PM" from older
// sessions) as HH:MM.
export function toClockTime(time: string) {
  const match = /^(\d{1,2}):(\d{2})(?::\d{2})?\s*([ap])?\.?\s*m?\.?$/i.exec(time.trim())

  if (!match) {
    return time
  }

  const hours = Number(match[1]) % (match[3] ? 12 : 24) + (match[3]?.toLowerCase() === 'p' ? 12 : 0)

  return `${pad(hours)}:${match[2]}`
}

// When a run happened, for ordering; reports from before phase 6 may lack times.
export function getRunTime(run: Pick<RunSummary, 'completedAt' | 'startedAt'>) {
  return run.startedAt ?? run.completedAt ?? ''
}

// Reads an archived report. Older reports (before phase 2) have fewer fields.
export function toRunSummary(report: { id: string; notes: unknown; notesVersion?: number; signed?: SignedNotes; summary: Record<string, unknown> }): RunSummary {
  const summary = report.summary
  const trainees = Array.isArray(summary.trainees)
    ? (summary.trainees as Array<Partial<RunTrainee>>).filter((trainee): trainee is RunTrainee => (
        typeof trainee?.id === 'string' && typeof trainee.name === 'string'
      ))
    : []

  const aidsUsed = summary.aidsUsed && typeof summary.aidsUsed === 'object'
    ? summary.aidsUsed as Record<string, unknown>
    : undefined

  return {
    aidsUsed: aidsUsed ? { locate: asNumber(aidsUsed.locate), showMe: asNumber(aidsUsed.showMe) } : undefined,
    completed: summary.lifecycle === 'COMPLETE',
    completedAt: asString(summary.completedAt),
    // mm:ss; older reports wrote "3m 05s" but also kept the seconds.
    durationLabel: typeof summary.durationSeconds === 'number' ? formatDuration(summary.durationSeconds) : asString(summary.durationLabel),
    exercise: typeof summary.exercise === 'number' ? summary.exercise : undefined,
    failReason: asString(summary.failReason),
    id: report.id,
    mode: asString(summary.mode),
    notes: typeof report.notes === 'string' ? report.notes : '',
    notesStatus: getNotesStatus(report.notesVersion ?? 0, report.signed),
    notesVersion: report.notesVersion ?? 0,
    refusals: Array.isArray(summary.refusals) ? summary.refusals.filter((item): item is string => typeof item === 'string') : undefined,
    result: toRunResult(summary.result),
    ...(asString(summary.scenarioId) ? { scenarioId: asString(summary.scenarioId) } : {}),
    scenarioTitle: asString(summary.scenarioTitle) ?? 'Unknown scenario',
    sessionCode: asString(summary.sessionCode),
    sessionId: asString(summary.sessionId),
    ...(report.signed ? { signed: report.signed } : {}),
    startedAt: asString(summary.startedAt),
    trainees,
  }
}

export function toRunTasks(summary: Record<string, unknown>): RunTaskResult[] {
  return Array.isArray(summary.taskMetrics)
    ? (summary.taskMetrics as Array<Record<string, unknown>>).map((task) => ({
        complete: task.complete === true,
        critical: task.critical === true,
        ...(asString(task.id) ? { id: asString(task.id) } : {}),
        label: asString(task.label) ?? 'Task',
        monitor: asString(task.monitor),
        ...(asString(task.trainId) ? { trainId: asString(task.trainId) } : {}),
      }))
    : []
}

// One trainee's record: completed runs count towards pass rate and averages.
export function summarizeProgress(trainee: RunTrainee, allRuns: readonly RunSummary[]): TraineeProgress {
  const runs = allRuns
    .filter((run) => run.trainees.some((item) => item.id === trainee.id))
    .sort((left, right) => getRunTime(right).localeCompare(getRunTime(left)))
  const completed = runs.filter((run) => run.completed)
  const byTitle = new Map<string, RunSummary[]>()

  completed.forEach((run) => byTitle.set(run.scenarioTitle, [...(byTitle.get(run.scenarioTitle) ?? []), run]))

  return {
    byScenario: [...byTitle.entries()]
      .map(([scenarioTitle, scenarioRuns]) => ({
        fails: scenarioRuns.filter((run) => run.result === 'FAIL').length,
        lastResult: scenarioRuns[0].result,
        lastRunAt: getRunTime(scenarioRuns[0]) || undefined,
        passes: scenarioRuns.filter((run) => run.result === 'PASS').length,
        runs: scenarioRuns.length,
        scenarioTitle,
      }))
      .sort((left, right) => left.scenarioTitle.localeCompare(right.scenarioTitle)),
    runs,
    totals: {
      completed: completed.length,
      failed: completed.filter((run) => run.result === 'FAIL').length,
      passed: completed.filter((run) => run.result === 'PASS').length,
      runs: runs.length,
    },
    trainee,
  }
}

// Plain names for the commands in a run's action log.
const ACTION_LABELS: Partial<Record<SessionCommandType, string>> = {
  ACK_ALARMS: 'Acknowledged alarms',
  ARRIVAL_DESTINATION: 'Set arrival destination',
  ASSIGN_TRAINEE: 'Assigned a trainee',
  CONFIRM_TASK: 'Confirmed a checklist step',
  ITAMA_ACK: 'Acknowledged ITAMA status',
  ITAMA_CONFIRM: 'Confirmed ITAMA',
  LOAD_SCENARIO: 'Loaded the scenario',
  LOG_CALL: 'Made a call',
  OPEN_TRAIN_VIEW: 'Opened a train view',
  RESET_SCENARIO: 'Stopped the scenario',
  RESET_SESSION: 'Reset the session',
  SCADA_TRAIN_COMMAND: 'Station panel command',
  SCENARIO_MESSAGE_ACK: 'Acknowledged a message',
  SELECT_TRAIN: 'Selected a train',
  SET_ROUTE_MODE: 'Changed a routing mode',
  SET_SCENARIO_STATE: 'Changed scenario state',
  SET_TIMETABLE_VIEW: 'Changed the timetable view',
  PTI_INITIALISATION: 'PTI initialisation',
  SIGNAL_ROUTE: 'Set or unset a signal route',
  START_SCENARIO: 'Started the run',
  SIGNAL_ROUTE_FLEET: 'Fleet or unfleet a signal route',
  TIMETABLE_TRIP_ACTION: 'Timetable trip action',
  TRAIN_DEPARTURE: 'Confirmed a departure',
  TRAIN_DOOR_COMMAND: 'Door command',
  TRAIN_HOLD: 'Held a train',
  TRAIN_READINESS: 'Train readiness command',
  TRAINEE_JOIN: 'Joined the exercise',
  TRAINEE_LEAVE: 'Left the exercise',
  USE_TRAINING_AID: 'Used a tip',
}

export function describeAction(type: string | null) {
  return (type && ACTION_LABELS[type as SessionCommandType]) ?? type ?? 'Action'
}

// The detail worth showing from a logged command: which train, call or state.
export function describeActionSubject(payload: unknown) {
  const command = (payload && typeof payload === 'object' ? payload : {}) as Record<string, unknown>
  const text = (value: unknown) => (typeof value === 'string' && value ? value : undefined)
  const request = command.request && typeof command.request === 'object' ? command.request as Record<string, unknown> : undefined
  const call = text(request?.messageId)
  const parts = [
    call ? getCommsMessage(call)?.label ?? call : undefined,
    text(command.trainId) ? `Train ${String(command.trainId)}` : undefined,
    text(command.incident),
    text(command.command),
    text(command.step),
    text(command.state)?.toLowerCase(),
    text(command.routeLabel),
    text(command.view) && command.type === 'OPEN_TRAIN_VIEW' ? text(command.view) : undefined,
    text(command.action),
    text(command.aid) ? trainingAidLabels[command.aid as TrainingAid] ?? text(command.aid) : undefined,
  ].filter(Boolean)

  return parts.length > 0 ? parts.join(' · ') : undefined
}
