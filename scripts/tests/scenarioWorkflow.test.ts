import assert from 'node:assert/strict'
import { getUatTemplates, scenarioTemplates } from '../../src/scenarioLibrary'
import { createInitialSession } from '../../src/sessionState'
import {
  completeScenarioTask,
  getScenarioStepBlocker,
  updateScenarioTask,
  upsertTimetableRow,
} from '../../src/scenarioWorkflow'

{
  const rows = upsertTimetableRow([], '317', 'H>')

  assert.equal(rows.length, 1)
  assert.equal(rows[0].train, '317')
  assert.equal(rows[0].state, 'H>')
  assert.equal(upsertTimetableRow(rows, '317', 'R')[0].state, 'R')
}

{
  const tasks = updateScenarioTask(undefined, 'selectTrain')

  assert.equal(tasks.selectTrain, true)
  assert.equal(tasks.ackAlarm, false)
}

{
  const initial = createInitialSession()

  assert.equal(getScenarioStepBlocker(initial, 3), 'Select Train 317 before applying route.')

  const selectedAndAcked = {
    ...initial,
    scenarioTasks: {
      ...initial.scenarioTasks,
      ackAlarm: true,
      selectTrain: true,
    },
  }

  assert.equal(getScenarioStepBlocker(selectedAndAcked, 3), '')
}

{
  const initial = createInitialSession()
  const result = completeScenarioTask(initial, 'dispatchTrain', 'Dispatch accepted.')

  assert.equal(result.allowed, false)
  assert.equal(result.next.scenarioNotice.tone, 'warning')
}

// The trainer's list for UAT: Manual train launch, Train Withdrawal, Train Door Fault (its door fault only).
{
  const shown = getUatTemplates(scenarioTemplates.filter((template) => template.trainingScenarioKind))

  assert.deepEqual(shown.map((template) => template.title), ['Manual train launch', 'Train Withdrawal', 'Train Door Fault'])
  assert.deepEqual(shown[0].incidents, ['AM peak', 'PM peak'])
  assert.deepEqual(shown[2].incidents, ['Door fault'])
}
