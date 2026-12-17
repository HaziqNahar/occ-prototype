import assert from 'node:assert/strict'
import { LESSON_TIMING_SOURCE } from '../../src/training-scenarios/launchLessonTrains'
import { buildScenarioReport, getFailReason } from '../../src/scenarioReport'
import { createInitialSession } from '../../src/sessionState'
import {
  completeTrainingScenarioDefinitionTask,
  createTrainingScenarioStartSession,
} from '../../src/trainingScenarios'

{
  const session = createTrainingScenarioStartSession(createInitialSession(), 'TRAIN_LAUNCH')
  const report = buildScenarioReport(session)

  assert.equal(report.scenarioKind, 'TRAIN_LAUNCH')
  // 313, 316 and 319 (13 procedure steps each) and the trainer's review.
  assert.equal(report.completedTasks.length, 0)
  assert.equal(report.missedTasks.length, 40)
  assert.equal(report.archiveSummary.totalTasks, 40)
  assert.equal(report.archiveSummary.taskMetrics.length, 40)
  assert.equal(report.archiveSummary.taskMetrics.some((task) => task.owner === 'Engineer'), false)
  assert.equal(report.archiveSummary.taskMetrics.filter((task) => task.completionSource === 'Live monitor').length, 39)
  assert.equal(report.archiveSummary.taskMetrics.filter((task) => task.completionSource === 'Instructor review').length, 1)
}

{
  const started = createTrainingScenarioStartSession(createInitialSession(), 'TRAIN_LAUNCH')
  const completed = completeTrainingScenarioDefinitionTask(started, 'launch-refer-timetable-313', 'Monitor 03 Timetable', { allowRuntimeOnly: true })
  assert.equal(completed.allowed, true)
  const session = completed.next
  const report = buildScenarioReport(session)

  assert.equal(report.completedTasks.length, 1)
  assert.equal(report.missedTasks.length, 39)
  assert.equal(report.archiveSummary.completedTasks, 1)
  assert.equal(report.archiveSummary.missedTasks, 39)
  assert.equal(report.archiveSummary.taskMetrics.find((task) => task.id === 'launch-refer-timetable-313')?.complete, true)
}

{
  // The refusal texts come from the run's ledger, which keeps every one, not
  // from the evidence log (its last 400 rows only).
  const started = createTrainingScenarioStartSession(createInitialSession(), 'TRAIN_LAUNCH')
  const session = {
    ...started,
    evidenceLog: [],
    runLedger: { ...started.runLedger, refusals: ['First refused', 'Second refused'] },
  }
  const report = buildScenarioReport(session)

  assert.deepEqual(report.archiveSummary.refusals, ['First refused', 'Second refused'])
  assert.equal('rejectedActions' in report.archiveSummary, false, 'no count of wrong actions')
  assert.equal('score' in report.archiveSummary, false, 'no score')
}

{
  // A failed timed lesson's reason is saved for History: the Report's own line.
  const started = createTrainingScenarioStartSession(createInitialSession(), 'TRAIN_LAUNCH')
  const evidence = { action: '313 late: 314 held.', id: 'e1', result: 'info', source: LESSON_TIMING_SOURCE, time: '06:00:00' }
  const failed = { ...started, evidenceLog: [evidence], scenarioMode: 'COMPLETE' } as unknown as typeof started

  assert.equal(getFailReason(failed, 'FAIL'), '313 late: 314 held.')
  assert.equal(getFailReason(failed, 'PASS'), undefined)
  assert.equal(getFailReason({ ...failed, scenarioMode: 'RUNNING' }, 'FAIL'), undefined)
}
