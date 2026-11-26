import assert from 'node:assert/strict'
import { buildScenarioReport } from '../../src/scenarioReport'
import { createInitialSession } from '../../src/sessionState'
import {
  completeTrainingScenarioDefinitionTask,
  createTrainingScenarioStartSession,
} from '../../src/trainingScenarios'

{
  const session = createTrainingScenarioStartSession(createInitialSession(), 'TRAIN_LAUNCH')
  const report = buildScenarioReport(session)

  assert.equal(report.scenarioKind, 'TRAIN_LAUNCH')
  // The trainer's step, the 13 procedure steps and the trainer's review.
  assert.equal(report.completedTasks.length, 0)
  assert.equal(report.missedTasks.length, 15)
  assert.equal(report.archiveSummary.totalTasks, 15)
  assert.equal(report.archiveSummary.taskMetrics.length, 15)
  assert.equal(report.archiveSummary.taskMetrics.some((task) => task.owner === 'Engineer'), false)
  assert.equal(report.archiveSummary.taskMetrics.filter((task) => task.completionSource === 'Live monitor').length, 14)
  assert.equal(report.archiveSummary.taskMetrics.filter((task) => task.completionSource === 'Instructor review').length, 1)
}

{
  const started = createTrainingScenarioStartSession(createInitialSession(), 'TRAIN_LAUNCH')
  const completed = completeTrainingScenarioDefinitionTask(started, 'launch-refer-timetable', 'Monitor 03 Timetable', { allowRuntimeOnly: true })
  assert.equal(completed.allowed, true)
  const session = completed.next
  const report = buildScenarioReport(session)

  assert.equal(report.completedTasks.length, 1)
  assert.equal(report.missedTasks.length, 14)
  assert.equal(report.archiveSummary.completedTasks, 1)
  assert.equal(report.archiveSummary.missedTasks, 14)
  assert.equal(report.archiveSummary.taskMetrics.find((task) => task.id === 'launch-refer-timetable')?.complete, true)
}
