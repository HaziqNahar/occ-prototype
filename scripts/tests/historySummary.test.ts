import assert from 'node:assert/strict'
import { describeAction, describeActionSubject, summarizeProgress, toRunSummary } from '../../src/history'
import type { RunSummary } from '../../src/history'

// Reports from every era read back as runs.
{
  const legacy = toRunSummary({ id: 'legacy-report', notes: '', summary: { result: 'NEEDS REVIEW' } })

  assert.equal(legacy.scenarioTitle, 'Unknown scenario')
  assert.equal(legacy.result, 'STOPPED', 'an old Needs review reads as Stopped')
  assert.equal('score' in legacy, false, 'no score on a run')
  assert.equal(legacy.completed, false)
  assert.deepEqual(legacy.trainees, [])

  const current = toRunSummary({
    id: 'K7M2-x#2026-10-13T01:00:00.000Z',
    notes: 'Good call order.',
    summary: {
      exercise: 2,
      lifecycle: 'COMPLETE',
      result: 'PASS',
      scenarioTitle: 'PSD Obstructed',
      startedAt: '2026-10-13T01:00:00.000Z',
      trainees: [{ id: 'alex.tan', name: 'Alex Tan' }, { bad: true }],
    },
  })

  assert.equal(current.completed, true)
  assert.equal(current.exercise, 2)
  assert.equal(current.notes, 'Good call order.')
  assert.deepEqual(current.trainees, [{ id: 'alex.tan', name: 'Alex Tan' }])
}

// Progress counts completed runs; the latest result per scenario is the newest run.
{
  const run = (overrides: Partial<RunSummary>): RunSummary => ({
    completed: true,
    id: Math.random().toString(16),
    notes: '',
    result: 'PASS',
    scenarioTitle: 'PSD Obstructed',
    trainees: [{ id: 'alex.tan', name: 'Alex Tan' }],
    ...overrides,
  })
  const progress = summarizeProgress({ id: 'alex.tan', name: 'Alex Tan' }, [
    run({ result: 'FAIL', startedAt: '2026-10-10T01:00:00.000Z' }),
    run({ startedAt: '2026-10-12T01:00:00.000Z' }),
    run({ scenarioTitle: 'Train Launch', startedAt: '2026-10-11T01:00:00.000Z' }),
    run({ completed: false, result: 'STOPPED', startedAt: '2026-10-13T01:00:00.000Z' }),
    run({ startedAt: '2026-10-13T02:00:00.000Z', trainees: [{ id: 'bea.ong', name: 'Bea Ong' }] }),
  ])

  assert.deepEqual(progress.totals, { completed: 3, failed: 1, passed: 2, runs: 4 })
  assert.equal(progress.runs[0].result, 'STOPPED', 'newest first, including runs not completed')

  const psd = progress.byScenario.find((scenario) => scenario.scenarioTitle === 'PSD Obstructed')

  assert.deepEqual(
    [psd?.runs, psd?.passes, psd?.fails, psd?.lastResult],
    [2, 1, 1, 'PASS'],
  )
  assert.deepEqual(progress.byScenario.map((scenario) => scenario.scenarioTitle), ['PSD Obstructed', 'Train Launch'])
}

assert.equal(describeAction('ACK_ALARMS'), 'Acknowledged alarms')
assert.equal(describeAction('SOMETHING_NEW'), 'SOMETHING_NEW')

// A logged command's subject: which train, call or state it was about.
assert.equal(describeActionSubject({ trainId: '345', type: 'TRAIN_HOLD' }), 'Train 345')
assert.equal(describeActionSubject({ command: 'DISPATCH', trainId: '345', type: 'SCADA_TRAIN_COMMAND' }), 'Train 345 · DISPATCH')
assert.equal(describeActionSubject({ request: { messageId: 'no-such-call' }, type: 'LOG_CALL' }), 'no-such-call')
assert.equal(describeActionSubject({ state: 'COMPLETE', type: 'SET_SCENARIO_STATE' }), 'complete')
assert.equal(describeActionSubject({ type: 'RESET_SCENARIO' }), undefined)

// A failed timed lesson keeps the Report's Fail line for History's To discuss.
assert.equal(toRunSummary({ id: 'x', notes: '', summary: { failReason: "313 not launched before 316's time." } }).failReason, "313 not launched before 316's time.")
assert.equal(toRunSummary({ id: 'x', notes: '', summary: {} }).failReason, undefined)
