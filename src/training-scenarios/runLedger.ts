import { getCommsMessageId } from '../comms/commsCatalog'
import { isWrongAction } from '../scenario'
import type { OccSessionState, RunLedger, RunLedgerStep, ScenarioEvidence } from '../types'
import { getTrainingScenarioDefinition } from './definitions'
import type { TrainingScenarioTaskDefinition } from './types'

// The run's ledger: what the trainee did, kept as facts. A step is done when
// its writer says so, at the moment it happens (procedure.ts, tasks.ts) or
// when the change that made its evidence row is finished (foldNewEvidence,
// run once per server change). Nothing is decided by re-reading the 400-row
// evidence log, so rows falling off the end of the log change nothing.

// The report lists at most this many refused actions; the counts are exact.
export const RUN_LEDGER_REFUSAL_LIMIT = 500

export function createRunLedger(): RunLedger {
  return { calls: {}, kind: 'SCORED', refusals: [], steps: {} }
}

export function getRunLedger(session: Pick<OccSessionState, 'runLedger'>): RunLedger {
  return session.runLedger ?? createRunLedger()
}

export function isRunLedgerStepDone(session: Pick<OccSessionState, 'runLedger'>, taskId: string) {
  return Boolean(session.runLedger?.steps[taskId])
}

// Marks a step done now. The server fills in when and by whom as it finishes
// the change. A step already done keeps its first record.
export function markRunLedgerStep(session: OccSessionState, taskId: string): OccSessionState {
  const ledger = getRunLedger(session)

  if (ledger.steps[taskId]) {
    return session
  }

  return { ...session, runLedger: { ...ledger, steps: { ...ledger.steps, [taskId]: { status: 'DONE' } } } }
}

function rowText(row: ScenarioEvidence) {
  return `${row.action} ${row.detail}`.toLowerCase()
}

// The step an accepted evidence row completes, by the scenario's own rules:
// a procedure step by its label, other steps by a keyword (fault scenarios).
function isTaskCompletedByRow(task: TrainingScenarioTaskDefinition, row: ScenarioEvidence) {
  if (row.result !== 'accepted' || task.commsMessageIds?.length) {
    return false
  }

  if (task.runtimeOnly) {
    return row.action === task.label
  }

  const text = rowText(row)

  return (task.evidenceKeywords ?? []).some((keyword) => text.includes(keyword.toLowerCase()))
}

function areTaskCallsMade(task: TrainingScenarioTaskDefinition, calls: RunLedger['calls']) {
  return Boolean(task.commsMessageIds?.length && task.commsMessageIds.every((messageId) => calls[messageId] !== undefined))
}

// Steps done by a checklist flag (select, ack, route, dispatch, complete).
function isTaskDoneByFlag(session: OccSessionState, task: TrainingScenarioTaskDefinition) {
  return Boolean(task.mappedTaskId && session.scenarioTasks[task.mappedTaskId])
}

type FoldContext = {
  actor?: { name: string; role: 'trainer' | 'trainee' }
  now: number
  simSeconds: number
}

// Who did a step: observe steps (weight 0, from the simulator) are the
// simulator's; others are the person whose command finished them.
function getStepDoer(task: TrainingScenarioTaskDefinition | undefined, context: FoldContext): Pick<RunLedgerStep, 'actor' | 'by'> {
  if (!context.actor || (task?.procedure && task.weight === 0)) {
    return { by: 'simulator' }
  }

  return { actor: context.actor.name, by: context.actor.role }
}

// Run once at the end of every server change: the rows this change added are
// noted (the refusal texts, for the run's record) and the steps they
// complete are marked; every step marked in this change is stamped with when
// and by whom.
export function foldNewEvidence(before: OccSessionState, after: OccSessionState, context: FoldContext): OccSessionState {
  const beforeLedger = getRunLedger(before)
  const existingIds = new Set(before.evidenceLog.map((row) => row.id))
  const newRows = after.evidenceLog.filter((row) => !existingIds.has(row.id)).reverse()
  const definition = getTrainingScenarioDefinition(after.activeScenario.id)
  const ledger = getRunLedger(after)

  if (newRows.length === 0 && ledger === beforeLedger && definition.tasks.every((task) => !isTaskDoneByFlag(after, task) || ledger.steps[task.id])) {
    return after
  }

  const steps = { ...ledger.steps }
  const calls = { ...ledger.calls }
  const refusals = [...ledger.refusals]

  newRows.forEach((row) => {
    if (isWrongAction(row)) {
      if (refusals.length < RUN_LEDGER_REFUSAL_LIMIT) {
        refusals.push(row.detail)
      }
    }

    const messageId = getCommsMessageId(row)

    if (messageId && calls[messageId] === undefined) {
      calls[messageId] = context.now
    }
  })

  definition.tasks.forEach((task) => {
    if (steps[task.id]) {
      return
    }

    if (isTaskDoneByFlag(after, task) || areTaskCallsMade(task, calls) || newRows.some((row) => isTaskCompletedByRow(task, row))) {
      steps[task.id] = { status: 'DONE' }
    }
  })

  // Stamp the steps this change marked.
  Object.entries(steps).forEach(([taskId, step]) => {
    if (step.at === undefined) {
      const task = definition.tasks.find((item) => item.id === taskId)

      steps[taskId] = { ...step, ...getStepDoer(task, context), at: context.now, simSeconds: context.simSeconds }
    }
  })

  return { ...after, runLedger: { ...ledger, calls, refusals, steps } }
}

// A session saved before the ledger existed: its ledger is built once from its
// evidence log by the old rules, so an upgrade under a loaded run loses nothing.
export function buildRunLedgerFromLog(session: OccSessionState): RunLedger {
  const definition = getTrainingScenarioDefinition(session.activeScenario.id)
  const rows = [...session.evidenceLog].reverse()
  const calls: RunLedger['calls'] = {}

  rows.forEach((row) => {
    const messageId = getCommsMessageId(row)

    if (messageId && calls[messageId] === undefined) {
      calls[messageId] = 0
    }
  })

  const steps: RunLedger['steps'] = {}

  definition.tasks.forEach((task) => {
    if (isTaskDoneByFlag(session, task) || areTaskCallsMade(task, calls) || rows.some((row) => isTaskCompletedByRow(task, row))) {
      steps[task.id] = { status: 'DONE' }
    }
  })

  const wrong = rows.filter(isWrongAction)

  return {
    calls,
    kind: 'SCORED',
    refusals: wrong.slice(0, RUN_LEDGER_REFUSAL_LIMIT).map((row) => row.detail),
    steps,
  }
}
