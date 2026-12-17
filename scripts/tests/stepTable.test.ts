import assert from 'node:assert/strict'
import { setLessonStartTrafficForTests } from '../../src/session-commands/trainerCommands'

// Server-only lesson runs: no Line Map moves timetable traffic, so lessons load onto an empty line.
setLessonStartTrafficForTests(false)
import { applySessionCommand } from '../../src/session-commands/applySessionCommand'
import type { SessionActor, SessionCommand } from '../../src/session-commands/types'
import { createInitialSession } from '../../src/sessionState'
import { buildRunStepTable, buildStepTable, getFailedStep, getStepTrainId } from '../../src/stepTable'
import type { StepTable, StepTableTask } from '../../src/stepTable'
import { getTrainingScenarioDefinition, scoreTrainingScenario } from '../../src/trainingScenarios'
import type { OccSessionState } from '../../src/types'
import { hms, startRun, tickTo } from './support/lesson'

// A lesson with several trains shows its steps as one table: a row per SOP
// step, a column per train (Haziq, 17 Dec). Display only.

const trainer: SessionActor = { name: 'Trainer', role: 'trainer' }
const trainee: SessionActor = { id: 'alex.tan@trainee.local', name: 'Alex Tan', role: 'trainee' }

function apply(session: OccSessionState, actor: SessionActor, command: SessionCommand) {
  const result = applySessionCommand(session, command, { actor })

  assert.equal(result.accepted, true, `${command.type}: ${result.reason}`)
  return result.session
}

// The table as marks: ✓ done, ✗ failed, blank not reached, – not for this train.
const marks = { done: '✓', failed: '✗', none: '–', open: ' ' }
const grid = <T extends StepTableTask>(table: StepTable<T>) => table.rows.map((row) => row.cells.map((cell) => marks[cell.state]).join(''))
const definitionTasks = (id: string, done: (task: { id: string; trainId?: string }) => boolean = () => false) => (
  getTrainingScenarioDefinition(id).tasks.map((task) => ({ ...task, complete: done(task) }))
)

// Grouping: Launch AM is 13 rows x 313 | 316 | 319, the labels without the
// train, the Review step below; the rows keep the SOP's order.
{
  const table = buildStepTable(definitionTasks('train-launch'))!

  assert.deepEqual(table.trainIds, ['313', '316', '319'])
  assert.equal(table.rows.length, 13)
  assert.equal(table.rows[0].label, 'Refer to the Train Service information from Train Timetable')
  assert.equal(table.rows[0].key, 'launch-refer-timetable')
  assert.equal(table.rows[8].label, 'Set route from Signal S655 (at RT1) to S617 (at SKG NB)')
  assert.equal(table.rows[8].critical, true)
  assert.equal(table.rows[12].key, 'launch-route-normalised')
  assert.ok(table.rows.every((row) => row.cells.every((cell, index) => cell.task?.trainId === table.trainIds[index])))
  assert.deepEqual(table.others.map((task) => task.id), ['review-launch-outcome'])
  assert.ok(grid(table).every((line) => line === '   '), 'nothing done: all blank')
}

// Train Door Fault and the other single-train scenarios keep their list.
for (const id of ['door-fault', 'train-door-fault', 'psd-fault']) {
  const definition = getTrainingScenarioDefinition(id)

  if (definition.id !== 'idle') {
    assert.equal(buildStepTable(definitionTasks(definition.id)), undefined, id)
  }
}
assert.equal(buildStepTable(definitionTasks('idle')), undefined)

// Haziq's example, as a real run: 313's steps 1-8 done, then 313's line
// passes (313 late: 314 held). The table: ticks for 313 steps 1-8, a cross at
// step 9, every other cell blank.
{
  let session = createInitialSession()

  session = startRun(apply(session, trainer, {
    duration: '06:00',
    incident: 'AM peak',
    kind: 'TRAIN_LAUNCH',
    timetableName: session.timetableName,
    trainingMode: 'PRACTICE',
    type: 'LOAD_SCENARIO',
  }))
  session = tickTo(session, hms(7, 1))

  for (const command of [
    { trainId: '313', type: 'SELECT_TRAIN', view: 'timetable' },
    { page: 'information', trainId: '313', type: 'SELECT_TRAIN', view: 'inspector' },
    { command: 'MAINLINE SERVICE', trainId: '313', type: 'TRAIN_READINESS' },
    { scheduleNumber: '1033', trainId: '313', trainNumber: '313', type: 'PTI_INITIALISATION' },
    { mode: 'OCCM', panelCode: 'SKG', type: 'SET_ROUTE_MODE' },
    { fleet: false, routeLabel: 'Route R613_617', signalLabel: 'S613', type: 'SIGNAL_ROUTE_FLEET' },
    { routeLabel: 'Route R613_617', set: false, signalLabel: 'S613', type: 'SIGNAL_ROUTE' },
  ] as SessionCommand[]) {
    session = apply(session, trainee, command)
  }

  const running = scoreTrainingScenario(session)
  const runningTable = buildRunStepTable(running.taskResults, { result: running.result, scenarioId: session.activeScenario.id })!

  assert.deepEqual(grid(runningTable), [...Array(8).fill('✓  '), ...Array(5).fill('   ')], 'mid-run: no cross')

  session = tickTo(session, hms(7, 3, 30))
  assert.equal(session.scenarioMode, 'COMPLETE')
  assert.equal(session.runLedger.outcome?.text, '313 late: 314 held')

  const score = scoreTrainingScenario(session)
  const table = buildRunStepTable(score.taskResults, { result: score.result, scenarioId: session.activeScenario.id })!

  assert.deepEqual(grid(table), [
    '✓  ', '✓  ', '✓  ', '✓  ', '✓  ', '✓  ', '✓  ', '✓  ',
    '✗  ',
    '   ', '   ', '   ', '   ',
  ])
  assert.equal(table.rows[8].cells[0].task?.id, 'launch-set-r655-313')
  assert.equal(table.others[0].complete, false, 'the Review step, below, not done')
  // A Stopped or Practice run that did not fail has no cross.
  assert.ok(grid(buildRunStepTable(score.taskResults, { result: 'STOPPED', scenarioId: session.activeScenario.id })!).every((line) => !line.includes('✗')))
}

// A full pass: every cell ticked, no cross, the Review step done.
{
  const tasks = definitionTasks('train-launch', () => true)
  const table = buildRunStepTable(tasks, { result: 'PASS', scenarioId: 'train-launch' })!

  assert.ok(grid(table).every((line) => line === '✓✓✓'))
  assert.equal(table.others[0].complete, true)
}

// Withdrawal AM: 15 rows x 336 | 338 | 341 | 343. Steps 6, 8, 9 and 10 are
// the first train's only: "–" for the others. 336 withdrawn, 338 stopped at
// step 11 (its line passed): the cross is on 338's step 11, nothing on 336's
// or the later trains'.
{
  const done = new Set([
    'withdrawal-arrived-pgc-338', 'withdrawal-readiness-off-service-338', 'withdrawal-doors-closed-338',
    'withdrawal-remove-itama-338', 'withdrawal-cso-train-clear-338', 'withdrawal-set-r1104-338',
  ])
  const tasks = definitionTasks('train-withdrawal', (task) => task.trainId === '336' || done.has(task.id))
  const table = buildRunStepTable(tasks, { result: 'FAIL', scenarioId: 'train-withdrawal' })!

  assert.deepEqual(table.trainIds, ['336', '338', '341', '343'])
  assert.equal(table.rows.length, 15)
  assert.deepEqual(grid(table), [
    '✓✓  ', // 1 arrived at PGC NB
    '✓✓  ', // 2 Mainline Off Service
    '✓✓  ', // 3 doors closed
    '✓✓  ', // 4 remove ITAMA
    '✓✓  ', // 5 CSO train clear
    '✓–––', // 6 routing at PGC: first train only
    '✓✓  ', // 7 route S1104 to S704
    '✓–––', // 8 routing at SKG
    '✓–––', // 9 UNFLEET R608_600
    '✓–––', // 10 UNSET R608_600
    '✓✗  ', // 11 route S608 to S803: where 338 stopped
    '✓   ', // 12 grant ITAMA
    '✓   ', // 13 issue times
    '✓   ', // 14 Action Needed NO
    '✓   ', // 15 departs PGC NB
  ])
  assert.equal(table.rows[5].label, 'Set "Routing" mode at PGC from "Auto (OCCA)" to "Manual (OCCM)"')
  assert.equal(table.rows[10].cells[1].task?.id, 'withdrawal-set-r608-803-338')
}

// The failed step is the first open step of the train the trainee was on (the
// first train whose deadline step is not done), not an older train's
// observe step still open: 313 is on its way to SKG NB when 316's line passes.
{
  const tasks = definitionTasks('train-launch', (task) => (
    (task.trainId === '313' && task.id !== 'launch-route-normalised-313')
    || ['launch-refer-timetable-316', 'launch-arrived-rt1-316'].includes(task.id)
  ))

  assert.equal(getFailedStep(tasks, 'launch-departs-rt1')?.id, 'launch-open-inspector-316')
  // Without the deadline step (a run of an unknown scenario): the first train with a step open.
  assert.equal(getFailedStep(tasks)?.id, 'launch-route-normalised-313')
}

// Old saved runs. Runs saved before the train was kept per step carry it in
// the step's id and label: the same table.
{
  const tasks = definitionTasks('train-launch', (task) => task.trainId === '313')
  const saved = tasks.map((task) => ({ complete: task.complete, critical: task.critical, id: task.id, label: task.label, monitor: task.monitor }))

  assert.equal(getStepTrainId(saved[0]), '313')
  assert.deepEqual(grid(buildRunStepTable(saved, { result: 'PASS' })!), grid(buildRunStepTable(tasks, { result: 'PASS' })!))
  // Without step ids (the oldest reports) or from before the steps were per
  // train (one train, no "313 – "): the list as before.
  assert.equal(buildRunStepTable(saved.map((task) => ({ ...task, id: undefined })), { result: 'FAIL' }), undefined)
  assert.equal(buildRunStepTable([
    { complete: true, id: 'launch-refer-timetable', label: 'Refer to the Train Service information from Train Timetable' },
    { complete: false, id: 'launch-pti', label: 'Input Train Service & Schedule number' },
  ], { result: 'FAIL' }), undefined)
}
