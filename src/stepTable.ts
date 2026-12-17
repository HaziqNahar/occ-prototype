// A lesson with several trains (Train Launch, Train Withdrawal) repeats the
// SOP's steps for each lesson train. Its steps show as one table: a row per
// SOP step, a column per train (Haziq, 17 Dec). Display only: the steps, their
// order and how they are done are unchanged (definitions.ts lessonTasks).
// The console, the Report and History all read the steps through here.

import { getLessonPlan } from './training-scenarios/lessons'

// done: ticked. failed: the step the lesson failed on (at most one: a Fail
// ends the lesson at once). open: not reached. none: the step is not done for
// this train (a Withdrawal step done for the first train only).
export type StepCellState = 'done' | 'failed' | 'open' | 'none'

export type StepTableTask = {
  complete: boolean
  critical?: boolean
  id?: string
  label: string
  monitor?: string
  trainId?: string
}

export type StepTableCell<T extends StepTableTask> = {
  state: StepCellState
  task?: T
}

export type StepTableRow<T extends StepTableTask> = {
  cells: StepTableCell<T>[]
  critical: boolean
  key: string
  label: string
  monitor?: string
}

export type StepTable<T extends StepTableTask> = {
  // Steps not for one train (the trainer's Review step), shown below the table.
  others: T[]
  rows: StepTableRow<T>[]
  trainIds: string[]
}

// A lesson step's train. Runs saved before the train was kept with each step
// still carry it in the step's id ("launch-pti-313") and label ("313 – ...").
export function getStepTrainId(task: StepTableTask) {
  if (task.trainId) {
    return task.trainId
  }

  const prefix = /^(\w+) – /.exec(task.label)?.[1]

  return prefix && task.id?.endsWith(`-${prefix}`) ? prefix : undefined
}

function stripTrain(text: string, trainId: string, kind: 'id' | 'label') {
  if (kind === 'id') {
    return text.endsWith(`-${trainId}`) ? text.slice(0, -(trainId.length + 1)) : text
  }

  return text.startsWith(`${trainId} – `) ? text.slice(trainId.length + 3) : text
}

// The SOP step a lesson step is (its id without the train).
export function getStepKey(task: StepTableTask, trainId = getStepTrainId(task)) {
  return trainId ? stripTrain(task.id ?? task.label, trainId, task.id ? 'id' : 'label') : task.id ?? task.label
}

// The step a failed lesson ended on: the first open step of the train the
// trainee was on, the first train whose deadline step was not done (the
// console's Now step at that moment). Without the deadline step's id, the
// first train with a step open.
export function getFailedStep<T extends StepTableTask>(tasks: readonly T[], deadlineStepId?: string): T | undefined {
  const trainSteps = tasks.filter((task) => getStepTrainId(task))
  const open = trainSteps.filter((task) => !task.complete)
  const trainIds = [...new Set(trainSteps.map((task) => getStepTrainId(task)!))]
  const currentTrainId = deadlineStepId
    ? trainIds.find((trainId) => !trainSteps.some((task) => (
        task.complete && getStepTrainId(task) === trainId && getStepKey(task, trainId) === deadlineStepId
      )))
    : trainIds.find((trainId) => open.some((task) => getStepTrainId(task) === trainId))

  return open.find((task) => getStepTrainId(task) === currentTrainId) ?? open[0]
}

// The table, or undefined for steps that are not repeated per train (Train
// Door Fault and the other single-train scenarios keep their list).
export function buildStepTable<T extends StepTableTask>(
  tasks: readonly T[],
  { failed }: { failed?: T } = {},
): StepTable<T> | undefined {
  const trainIds: string[] = []
  const rows = new Map<string, StepTableRow<T> & { byTrain: Map<string, T> }>()
  const others: T[] = []

  tasks.forEach((task) => {
    const trainId = getStepTrainId(task)

    if (!trainId) {
      others.push(task)
      return
    }

    if (!trainIds.includes(trainId)) {
      trainIds.push(trainId)
    }

    const key = getStepKey(task, trainId)
    const row = rows.get(key) ?? {
      byTrain: new Map<string, T>(),
      cells: [],
      critical: false,
      key,
      label: stripTrain(task.label, trainId, 'label'),
      monitor: task.monitor,
    }

    row.byTrain.set(trainId, task)
    row.critical ||= Boolean(task.critical)
    rows.set(key, row)
  })

  if (trainIds.length < 2) {
    return undefined
  }

  return {
    others,
    rows: [...rows.values()].map(({ byTrain, ...row }) => ({
      ...row,
      cells: trainIds.map((trainId) => {
        const task = byTrain.get(trainId)
        const state: StepCellState = !task ? 'none' : task.complete ? 'done' : task === failed ? 'failed' : 'open'

        return task ? { state, task } : { state }
      }),
    })),
    trainIds,
  }
}

// A run's steps as the table, a Fail marking the step it ended on; undefined
// for a scenario whose steps are not repeated per train.
export function buildRunStepTable<T extends StepTableTask>(
  tasks: readonly T[],
  { result, scenarioId }: { result: string; scenarioId?: string },
): StepTable<T> | undefined {
  const failed = result === 'FAIL'
    ? getFailedStep(tasks, scenarioId ? getLessonPlan(scenarioId)?.deadlineStepId : undefined)
    : undefined

  return buildStepTable(tasks, { failed })
}
