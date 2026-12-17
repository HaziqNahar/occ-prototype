import assert from 'node:assert/strict'
import { setLessonStartTrafficForTests } from '../../src/session-commands/trainerCommands'

// Server-only lesson runs: no Line Map moves timetable traffic, so lessons load onto an empty line.
setLessonStartTrafficForTests(false)
import { toRunSummary, toRunTasks } from '../../src/history'
import type { RunDetail } from '../../src/history'
import { runToCsv } from '../../src/historyExport'
import { discussNotDoneLine, notDoneLine } from '../../src/notDoneLine'
import { buildScenarioReport } from '../../src/scenarioReport'
import { applySessionCommand } from '../../src/session-commands/applySessionCommand'
import type { SessionActor, SessionCommand } from '../../src/session-commands/types'
import { createInitialSession } from '../../src/sessionState'
import { getCoachState } from '../../src/training-scenarios/hints'
import type { OccSessionState } from '../../src/types'
import { hms, startRun, tickTo } from './support/lesson'

// The lesson step table where it is shown (Haziq, 17 Dec): the coach counts
// SOP steps, a saved run keeps each step's train and scenario for History,
// and the run's CSV gives the table.

const trainer: SessionActor = { name: 'Trainer', role: 'trainer' }
const trainee: SessionActor = { id: 'alex.tan@trainee.local', name: 'Alex Tan', role: 'trainee' }

function apply(session: OccSessionState, actor: SessionActor, command: SessionCommand) {
  const result = applySessionCommand(session, command, { actor })

  assert.equal(result.accepted, true, `${command.type}: ${result.reason}`)
  return result.session
}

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

// The coach: 313's step 9 is Step 9 of 13 (a row of the table), not of 40.
{
  const state = getCoachState(session)

  assert.equal(state.kind, 'step')
  assert.equal(state.kind === 'step' && state.hint.taskId, 'launch-set-r655-313')
  assert.equal(state.kind === 'step' && state.stepNumber, 9)
  assert.equal(state.kind === 'step' && state.totalSteps, 13)
}

// 313's line passes: Fail. The saved run keeps the scenario and each step's
// id and train; History reads them back.
session = tickTo(session, hms(7, 3, 30))
assert.equal(session.runLedger.outcome?.result, 'FAIL')

const summary = { ...buildScenarioReport(session).archiveSummary, lifecycle: 'COMPLETE' } as unknown as Record<string, unknown>
const tasks = toRunTasks(summary)

assert.equal(tasks.length, 40)
assert.deepEqual(tasks[8], {
  complete: false,
  critical: true,
  id: 'launch-set-r655-313',
  label: '313 – Set route from Signal S655 (at RT1) to S617 (at SKG NB)',
  monitor: 'Monitor 02 Line Map',
  trainId: '313',
})
assert.equal(toRunSummary({ id: 'run', notes: '', summary }).scenarioId, 'train-launch')

// The run's CSV: the checklist as the table (yes done, no the failed step,
// blank not reached), the Review step below in the old form.
const run: RunDetail = { ...toRunSummary({ id: 'run', notes: '', summary }), actions: [], tasks }
const lines = runToCsv(run).split('\r\n')
const header = lines.indexOf('Checklist,313,316,319,Critical,Where')

assert.ok(header > 0, 'the table header')
assert.deepEqual(lines.slice(header + 1, header + 15), [
  'Refer to the Train Service information from Train Timetable,yes,,,,Monitor 03 Timetable',
  'Train arrived at RT1,yes,,,,Monitor 02 Line Map',
  'Open train inspector panel to check status of train,yes,,,,Monitor 02 Line Map',
  '"Change Train Readiness Mode to ""Mainline service""",yes,,,,Line Map Train Control',
  '"Input Train Service & Schedule number according to Train Timetable via ""PTI Initialisation""",yes,,,,Line Map Train Control',
  '"Set ""Routing"" mode at SKG from ""Auto (OCCA)"" to ""Manual (OCCM)""",yes,,,,Monitor 02 Line Map',
  'UNFLEET route from Signal S613 (before SKG NB) to S617 (at SKG NB),yes,,,,Monitor 02 Line Map',
  'UNSET route from Signal S613 (before SKG NB) to S617 (at SKG NB),yes,,,,Monitor 02 Line Map',
  'Set route from Signal S655 (at RT1) to S617 (at SKG NB),no,,,yes,Monitor 02 Line Map',
  'Issue Arrival & Departure Time,,,,yes,Line Map Train Control',
  '"Check Train information page, ""Action Needed"" from ""YES"" changed to ""NO""",,,,,Monitor 02 Line Map',
  'Train departs from RT1 to SKG NB,,,,,Monitor 02 Line Map',
  'Observe route from S655 to S617 normalised,,,,,Monitor 02 Line Map',
  '',
])
assert.equal(lines[header + 15], 'Checklist,Done,Critical,Where')
assert.match(lines[header + 16], /^Review final launch state,no,,/)

// To discuss: after a Fail no "Missed: N steps" line (the table and the Fail
// reason show where the lesson ended, Haziq 17 Dec); a Pass or a stopped run keeps it.
{
  const missed = notDoneLine('Missed', tasks.filter((task) => !task.complete && task.monitor !== 'IOS'))

  assert.equal(missed, 'Missed: 31 steps (6 critical)')
  assert.equal(discussNotDoneLine('FAIL', missed), '')
  assert.equal(discussNotDoneLine('STOPPED', missed), missed)
  assert.equal(discussNotDoneLine('PASS', 'Missed: Refer to the Train Service information from Train Timetable'), 'Missed: Refer to the Train Service information from Train Timetable')
  assert.equal(discussNotDoneLine('IN PROGRESS', 'Still open: 2 steps'), 'Still open: 2 steps')
}
