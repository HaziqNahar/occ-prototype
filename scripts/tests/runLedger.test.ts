import assert from 'node:assert/strict'
import { appendScenarioEvidence, createScenarioEvidence } from '../../src/scenario'
import { applySessionCommand } from '../../src/session-commands/applySessionCommand'
import type { SessionActor } from '../../src/session-commands/types'
import { createInitialSession, restoreSession } from '../../src/sessionState'
import { RUN_LEDGER_REFUSAL_LIMIT } from '../../src/training-scenarios/runLedger'
import { getTrainingScenarioDefinition, scoreTrainingScenario } from '../../src/trainingScenarios'
import { getStepHint } from '../../src/training-scenarios/hints'
import type { OccSessionState } from '../../src/types'
import { finish, hms, startRun, tickTo } from './support/lesson'

// The run's ledger (design A.5): what a run scored is kept apart from the
// evidence log, which holds only its last 400 rows.

const trainer: SessionActor = { name: 'Trainer', role: 'trainer' }
const trainee: SessionActor = { name: 'Alex Tan', role: 'trainee' }
const lesson = () => startRun(applySessionCommand(createInitialSession(), {
  duration: '15:00',
  incident: 'AM peak',
  kind: 'TRAIN_LAUNCH',
  timetableName: 'NEL_OTES_Weekday_03',
  trainingMode: 'PRACTICE',
  type: 'LOAD_SCENARIO',
}, { actor: trainer }).session)

// A step done, then 500 refusals: the step stays done and the record keeps
// the first 500 refusal texts.
{
  let session = tickTo(lesson(), hms(7, 1))

  session = applySessionCommand(session, { page: 'information', trainId: '313', type: 'SELECT_TRAIN', view: 'inspector' }, { actor: trainee }).session
  assert.equal(session.runLedger.steps['launch-open-inspector-313']?.status, 'DONE')

  // An out-of-order step refused by the scenario workflow.
  const outOfOrder = {
    ...session,
    evidenceLog: appendScenarioEvidence(session.evidenceLog, {
      ...createScenarioEvidence('OCC Workflow', 'Action rejected', 'rejected', 'Out of order.'),
      actorRole: 'trainee' as const,
    }),
  }

  session = finish(session, outOfOrder)

  const scoreBefore = scoreTrainingScenario(session)

  assert.equal(session.runLedger.refusals.length, 1)

  for (let index = 0; index < 499; index += 1) {
    const refused = applySessionCommand(session, { trainId: '316', type: 'TRAIN_DEPARTURE' }, { actor: trainee })

    assert.equal(refused.accepted, false)
    session = refused.session
  }

  const score = scoreTrainingScenario(session)

  assert.equal(session.evidenceLog.length, 400, 'the log keeps its last 400 rows')
  assert.equal(session.runLedger.steps['launch-open-inspector-313']?.status, 'DONE', 'the step stays done')
  assert.equal(score.taskResults.find((task) => task.id === 'launch-open-inspector-313')?.complete, true)
  assert.equal(session.runLedger.refusals.length, RUN_LEDGER_REFUSAL_LIMIT)
  assert.equal(session.runLedger.refusals[0], 'Out of order.', 'oldest first')
  assert.equal(score.completedTasks, scoreBefore.completedTasks)
}

// Only the trainee's refusals are kept: the trainer's own are not,
// in the ledger as in the report.
{
  let session = tickTo(lesson(), hms(7, 1))

  session = applySessionCommand(session, { trainId: '316', type: 'TRAIN_DEPARTURE' }, { actor: trainer }).session
  assert.equal(session.evidenceLog[0].result, 'rejected')
  assert.equal(session.evidenceLog[0].actorRole, 'trainer')
  assert.deepEqual(session.runLedger.refusals, [])

  session = applySessionCommand(session, { trainId: '316', type: 'TRAIN_DEPARTURE' }, { actor: trainee }).session
  assert.equal(session.runLedger.refusals.length, 1)
}

// A Fail stays a Fail whatever the ledger's steps say.
{
  const failed = tickTo(lesson(), hms(7, 7))

  assert.equal(failed.runLedger.outcome?.result, 'FAIL')
  assert.equal(scoreTrainingScenario(failed).result, 'FAIL')
}

// Calls are read from the ledger: a call made stays made for the coach's
// hint and the step, whatever the log still holds.
{
  const fault = startRun(applySessionCommand(createInitialSession(), {
    duration: '15:00',
    incident: 'Single PSD failed to close',
    kind: 'PSD_FAULT',
    timetableName: 'NEL_OTES_Weekday_03',
    trainingMode: 'PRACTICE',
    type: 'LOAD_SCENARIO',
  }, { actor: trainer }).session)
  const callTask = getTrainingScenarioDefinition(fault.activeScenario.id).tasks.find((task) => (task.commsMessageIds?.length ?? 0) > 0)!
  const [firstCall] = callTask.commsMessageIds!
  const called = { ...fault, runLedger: { ...fault.runLedger, calls: { [firstCall]: 1 } } }

  assert.equal(getStepHint(fault, callTask).how.length, callTask.commsMessageIds!.length)
  assert.equal(getStepHint(called, callTask).how.length, callTask.commsMessageIds!.length - 1, 'the call made drops out of the hint')
  assert.equal(called.evidenceLog, fault.evidenceLog, 'with nothing in the log')
}

// A session saved before the ledger existed gets one from its log.
{
  let session = tickTo(lesson(), hms(7, 1))

  session = applySessionCommand(session, { page: 'information', trainId: '313', type: 'SELECT_TRAIN', view: 'inspector' }, { actor: trainee }).session
  session = applySessionCommand(session, { trainId: '316', type: 'TRAIN_DEPARTURE' }, { actor: trainee }).session

  const saved = JSON.parse(JSON.stringify(session)) as Partial<OccSessionState>

  delete saved.runLedger

  const restored = restoreSession(saved)

  assert.equal(restored.runLedger.refusals.length, 1)
  assert.equal(restored.runLedger.steps['launch-open-inspector-313']?.status, 'DONE')
  assert.equal(scoreTrainingScenario(restored).completedTasks, scoreTrainingScenario(session).completedTasks)
}
