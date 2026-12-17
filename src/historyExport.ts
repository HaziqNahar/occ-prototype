import { describeAction } from './history'
import { getScenarioTaskPlaceLabel } from './iosScenarioRoles'
import { getNotesOnRecord } from './reportNotes'
import { buildRunStepTable } from './stepTable'
import type { StepCellState } from './stepTable'
import type { RunDetail, RunSummary, RunTaskResult, TraineeProgress } from './history'

// CSV exports of past runs and trainee progress, for training records and
// spreadsheets. Built from what the server already let this person see.

type Cell = string | number | boolean | null | undefined

// Excel would run a cell starting with = + - @ (or tab / CR) as a formula.
const FORMULA_START = /^[=+\-@\t\r]/

function csvCell(value: Cell) {
  if (value === null || value === undefined) {
    return ''
  }

  let text = String(value)

  if (typeof value === 'string' && FORMULA_START.test(text)) {
    text = `'${text}`
  }

  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text
}

export function toCsv(rows: readonly (readonly Cell[])[]) {
  return rows.map((row) => row.map(csvCell).join(',')).join('\r\n') + '\r\n'
}

// Local date and time, sortable: 2026-10-13 08:59 (or 08:59:47).
export function formatExportTime(value: string | undefined, withSeconds = false) {
  if (!value) {
    return ''
  }

  const date = new Date(value)

  if (Number.isNaN(date.getTime())) {
    return ''
  }

  const pad = (part: number) => String(part).padStart(2, '0')

  const time = `${pad(date.getHours())}:${pad(date.getMinutes())}${withSeconds ? `:${pad(date.getSeconds())}` : ''}`

  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${time}`
}

const resultLabel = (result: string) => result
const trainees = (run: RunSummary) => run.trainees.map((trainee) => trainee.name).join('; ')

// The notes as on record: the signed version and its signer, then words not
// covered by a sign-off (never signed, or changed after it).
const NOTES_HEADERS = ['Notes status', 'Signed notes', 'Signed by', 'Signed at', 'Unsigned notes'] as const

function notesCells(run: RunSummary): Cell[] {
  const notes = getNotesOnRecord({ notes: run.notes, signed: run.signed, status: run.notesStatus })

  return [
    notes.statusLabel,
    notes.signedBy && (notes.signedNotes ?? '(signed words not kept)'),
    notes.signedBy,
    formatExportTime(notes.signedAt),
    notes.unsignedNotes,
  ]
}

export function runsToCsv(runs: readonly RunSummary[]) {
  return toCsv([
    ['Date', 'Trainee', 'Scenario', 'Exercise', 'Session code', 'Mode', 'Result', 'Time', 'Show me used', 'Locate used', 'Completed', ...NOTES_HEADERS, 'Run id'],
    ...runs.map((run) => [
      formatExportTime(run.startedAt ?? run.completedAt),
      trainees(run),
      run.scenarioTitle,
      run.exercise,
      run.sessionCode,
      run.mode?.toLowerCase(),
      resultLabel(run.result),
      run.durationLabel,
      run.aidsUsed?.showMe,
      run.aidsUsed?.locate,
      run.completed ? 'yes' : 'no',
      ...notesCells(run),
      run.id,
    ]),
  ])
}

const where = (monitor: string | undefined) => monitor && getScenarioTaskPlaceLabel(monitor)
const checklistRows = (tasks: readonly RunTaskResult[]) => [
  ['Checklist', 'Done', 'Critical', 'Where'],
  ...tasks.map((task) => [task.label, task.complete ? 'yes' : 'no', task.critical ? 'yes' : '', where(task.monitor)]),
]
// A step table's cells as the checklist's words: done yes, the failed step
// no, not reached blank, not for this train a dash.
const cellText: Record<StepCellState, string> = { done: 'yes', failed: 'no', none: '–', open: '' }

// The checklist: a lesson with several trains as its table (a row per step,
// a column per train), its Review step below as before.
function checklist(run: RunDetail) {
  const table = buildRunStepTable(run.tasks, { result: run.result, scenarioId: run.scenarioId })

  if (!table) {
    return checklistRows(run.tasks)
  }

  return [
    ['Checklist', ...table.trainIds, 'Critical', 'Where'],
    ...table.rows.map((row) => [row.label, ...row.cells.map((cell) => cellText[cell.state]), row.critical ? 'yes' : '', where(row.monitor)]),
    ...(table.others.length > 0 ? [[], ...checklistRows(table.others)] : []),
  ]
}

// One run: its summary, checklist and every action, in one sheet.
export function runToCsv(run: RunDetail) {
  return toCsv([
    ['Run', run.scenarioTitle],
    ['Date', formatExportTime(run.startedAt ?? run.completedAt)],
    ['Trainee', trainees(run)],
    ['Exercise', run.exercise],
    ['Session code', run.sessionCode],
    ['Mode', run.mode?.toLowerCase()],
    ['Result', resultLabel(run.result)],
    ['Time', run.durationLabel],
    ['Show me used', run.aidsUsed?.showMe],
    ['Locate used', run.aidsUsed?.locate],
    ...NOTES_HEADERS.map((header, index) => [header, notesCells(run)[index]]),
    [],
    ...checklist(run),
    [],
    ['Time', 'Who', 'Role', 'Action', 'Detail', 'Result'],
    ...run.actions.map((action) => [
      formatExportTime(action.at, true),
      action.actor,
      action.actorRole,
      describeAction(action.actionType),
      action.subject,
      action.accepted === false ? `Refused${action.detail ? `: ${action.detail}` : ''}` : 'Done',
    ]),
  ])
}

export function progressToCsv(progress: TraineeProgress) {
  const { totals } = progress

  return toCsv([
    ['Trainee', progress.trainee.name],
    ['Username', progress.trainee.id],
    ['Runs on record', totals.runs],
    ['Completed', totals.completed],
    ['Passed', totals.passed],
    ['Failed', totals.failed],
    [],
    ['Scenario', 'Runs', 'Passed', 'Failed', 'Latest result', 'Latest date'],
    ...progress.byScenario.map((scenario) => [
      scenario.scenarioTitle,
      scenario.runs,
      scenario.passes,
      scenario.fails,
      resultLabel(scenario.lastResult),
      formatExportTime(scenario.lastRunAt),
    ]),
    [],
    ['Run date', 'Scenario', 'Result', 'Time'],
    ...progress.runs.map((run) => [
      formatExportTime(run.startedAt ?? run.completedAt),
      run.scenarioTitle,
      resultLabel(run.result),
      run.durationLabel,
    ]),
  ])
}

// A file name safe on Windows: occ-runs-alex.tan-2026-10-13.csv
export function exportFileName(...parts: Array<string | undefined>) {
  return `${parts
    .filter(Boolean)
    .map((part) => part!.replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^-+|-+$/g, ''))
    .filter(Boolean)
    .join('-')}.csv`
}
