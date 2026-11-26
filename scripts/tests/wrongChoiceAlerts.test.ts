import assert from 'node:assert/strict'
import { applySessionCommand } from '../../src/session-commands/applySessionCommand'
import type { SessionActor, SessionCommand } from '../../src/session-commands/types'
import { isWrongAction } from '../../src/scenario'
import { getSignalRouteSetLabels } from '../../src/screens/line-map/signalRouteState'
import { createInitialSession } from '../../src/sessionState'
import { getEligibleLaunchScenarioTargetOptions } from '../../src/trainingScenarios'
import type { TrainingScenarioKind } from '../../src/training-scenarios/types'
import {
  formatWrongChoiceReason,
  getWrongChoiceAlert,
  parseWrongChoiceReason,
  setWrongChoiceModeForTests,
  WRONG_CHOICE_CHECKS,
  WRONG_CHOICE_MODE,
} from '../../src/training-scenarios/wrongChoiceAlerts'
import type { OccSessionState } from '../../src/types'

// The procedure's "pop-up window alert if select wrongly" checks (Launch 4, 5,
// 10; Withdrawal 2, 7, 11, 13), in block and allow mode.

const trainer: SessionActor = { name: 'Trainer', role: 'trainer' }
const trainee: SessionActor = { id: 'alex.tan@trainee.local', name: 'Alex Tan', role: 'trainee' }

const READINESS = 'Train readiness request / Wrong selection'
const PTI = 'PTI initialisation / Wrong input'
const ARRIVAL = 'Train arrival time setting / Wrong selection'
const ROUTE = 'Route Set / Wrong selection'

function run(session: OccSessionState, command: SessionCommand, actor = trainee) {
  return applySessionCommand(session, command, { actor })
}

function apply(session: OccSessionState, command: SessionCommand, actor = trainee) {
  const result = run(session, command, actor)

  assert.equal(result.accepted, true, `${command.type}: ${result.reason}`)
  return result.session
}

function load(kind: TrainingScenarioKind, incident: string) {
  const session = createInitialSession()

  return apply(session, {
    duration: '06:00',
    faultLocation: { station: 'SER', track: 'SB', trainId: '345' },
    incident,
    kind,
    timetableName: session.timetableName,
    trainingMode: 'PRACTICE',
    type: 'LOAD_SCENARIO',
  }, trainer)
}

const train = (session: OccSessionState, trainId: string) => session.trains.find((item) => item.id === trainId)!
const wrongRows = (session: OccSessionState) => session.evidenceLog.filter(isWrongAction)

function launch() {
  return apply(load('TRAIN_LAUNCH', 'Train launch'), { trainId: '306', type: 'ASSIGN_LAUNCH_TRAIN' }, trainer)
}

function withdrawal() {
  let session = load('TRAIN_WITHDRAWAL', 'Train withdrawal')

  session = apply(session, { patch: { trains: [{ id: '312', lineMapVisible: true, timetablePlayback: true }] }, type: 'SIM_UPDATE' })
  session = apply(session, { trainId: '312', type: 'SELECT_TRAIN', view: 'timetable' })
  assert.equal(session.activeScenario.targetTrainId, '312')
  return session
}

const launchSchedule = (session: OccSessionState) => (
  getEligibleLaunchScenarioTargetOptions(session).find((option) => option.trainId === '306')!.scheduleNumber
)

type Case = {
  check: (before: OccSessionState, after: OccSessionState) => boolean
  name: string
  reason: string
  right: SessionCommand[]
  setup: () => OccSessionState
  wrong: SessionCommand
}

const arrival = (trainId: string, station: string, platformSiding: string): SessionCommand => ({
  direction: 'left',
  platformSiding,
  station,
  trainId,
  type: 'ARRIVAL_DESTINATION',
})
const arrivalChanged = (trainId: string) => (before: OccSessionState, after: OccSessionState) => (
  after.evidenceLog.filter((row) => row.action === 'Arrival time destination set').length
    > before.evidenceLog.filter((row) => row.action === 'Arrival time destination set').length
  && after.selectedTrainId === trainId
)
const routeSet = (signalLabel: string, routeLabel: string): SessionCommand => ({ routeLabel, set: true, signalLabel, type: 'SIGNAL_ROUTE' })
const routeChanged = (signalLabel: string, routeLabel: string) => (_before: OccSessionState, after: OccSessionState) => (
  getSignalRouteSetLabels(signalLabel, after.lineMap).includes(routeLabel)
)

const cases: Case[] = [
  {
    check: (_before, after) => train(after, '306').readinessMode === 'HV_ISOLATED',
    name: 'Launch 4',
    reason: READINESS,
    right: [{ command: 'MAINLINE SERVICE', trainId: '306', type: 'TRAIN_READINESS' }],
    setup: launch,
    wrong: { command: 'HV ISOLATED', trainId: '306', type: 'TRAIN_READINESS' },
  },
  {
    check: (_before, after) => train(after, '306').trainNumber === '303',
    name: 'Launch 5 (train number)',
    reason: PTI,
    right: [],
    setup: launch,
    wrong: { scheduleNumber: '1199', trainId: '306', trainNumber: '303', type: 'PTI_INITIALISATION' },
  },
  {
    check: (_before, after) => train(after, '306').scheduleNumber === '1000',
    name: 'Launch 5 (schedule number)',
    reason: PTI,
    right: [],
    setup: launch,
    wrong: { scheduleNumber: '1000', trainId: '306', trainNumber: '306', type: 'PTI_INITIALISATION' },
  },
  {
    check: arrivalChanged('306'),
    name: 'Launch 10',
    reason: ARRIVAL,
    right: [arrival('306', 'SKG', 'SKGN')],
    setup: launch,
    wrong: arrival('306', 'SKG', 'SKGS'),
  },
  {
    check: (_before, after) => train(after, '312').readinessMode === 'DEPOT_MOVEMENT',
    name: 'Withdrawal 2',
    reason: READINESS,
    right: [{ command: 'MAINLINE OFF SERVICE', trainId: '312', type: 'TRAIN_READINESS' }],
    setup: withdrawal,
    wrong: { command: 'DEPOT MOVEMENT', trainId: '312', type: 'TRAIN_READINESS' },
  },
  {
    check: routeChanged('S1104', 'Route R1104_706'),
    name: 'Withdrawal 7',
    reason: ROUTE,
    right: [routeSet('S1104', 'Route R1104_704')],
    setup: withdrawal,
    wrong: routeSet('S1104', 'Route R1104_706'),
  },
  {
    check: routeChanged('S608', 'Route R608_602'),
    name: 'Withdrawal 11',
    reason: ROUTE,
    right: [routeSet('S608', 'Route R608_803')],
    setup: withdrawal,
    wrong: routeSet('S608', 'Route R608_602'),
  },
  {
    check: arrivalChanged('312'),
    name: 'Withdrawal 13',
    reason: ARRIVAL,
    // Withdrawal is one run from PGC NB to the depot: NED / RT2D only.
    right: [arrival('312', 'NED', 'RT2D')],
    setup: withdrawal,
    wrong: arrival('312', 'PGC', 'PGCN'),
  },
]

assert.equal(WRONG_CHOICE_MODE, 'block', 'the switch defaults to block')
assert.equal(WRONG_CHOICE_CHECKS.length, 7, 'one row per procedure step')

// Block: refused with the alert's two lines, nothing changes, one wrong action recorded.
for (const item of cases) {
  const before = item.setup()
  const result = run(before, item.wrong)

  assert.equal(result.accepted, false, `${item.name}: refused`)
  assert.equal(result.reason, item.reason, `${item.name}: reason`)
  assert.deepEqual(parseWrongChoiceReason(result.reason), getWrongChoiceAlert(before, item.wrong), `${item.name}: the monitor shows the same alert`)
  assert.equal(item.check(before, result.session), false, `${item.name}: no state change`)
  assert.deepEqual(result.session.trains, before.trains, `${item.name}: trains unchanged`)
  assert.deepEqual(result.session.lineMap, before.lineMap, `${item.name}: routes unchanged`)

  const rows = wrongRows(result.session)
  assert.equal(rows.length, wrongRows(before).length + 1, `${item.name}: one wrong action`)
  assert.equal(rows[0].detail, item.reason)
  assert.equal(rows[0].result, 'rejected')
  assert.equal(rows[0].actorRole, 'trainee')
}

// The right value passes with no alert and no wrong action.
{
  const session = launch()
  const right = { scheduleNumber: launchSchedule(session), trainId: '306', trainNumber: '306', type: 'PTI_INITIALISATION' } as const

  assert.equal(getWrongChoiceAlert(session, right), null)
  const after = apply(session, right)
  assert.equal(train(after, '306').scheduleNumber, launchSchedule(session))
  assert.equal(wrongRows(after).length, 0)
  // Leading zeros as the dialog sends them.
  assert.equal(run(session, { ...right, scheduleNumber: launchSchedule(session).padStart(4, '0'), trainNumber: '306' }).accepted, true)
}

for (const item of cases) {
  let session = item.setup()

  for (const command of item.right) {
    assert.equal(getWrongChoiceAlert(session, command), null, `${item.name}: no alert for the right value`)
    session = apply(session, command)
  }

  assert.equal(wrongRows(session).length, 0, `${item.name}: right value is not a wrong action`)
}

// Allow: applied, but still alerts and records a wrong action.
setWrongChoiceModeForTests('allow')
try {
  for (const item of cases) {
    const before = item.setup()
    const result = run(before, item.wrong)

    assert.equal(result.accepted, true, `${item.name} (allow): applied`)
    assert.equal(getWrongChoiceAlert(before, item.wrong)?.line1, item.reason.split(' / ')[0], `${item.name} (allow): alert`)
    assert.equal(item.check(before, result.session), true, `${item.name} (allow): state changed`)

    const rows = wrongRows(result.session)
    assert.equal(rows.length, wrongRows(before).length + 1, `${item.name} (allow): one wrong action`)
    assert.equal(rows[0].detail, item.reason)
    assert.equal(rows[0].actorRole, 'trainee')
  }

  // A right value in allow mode is still not a wrong action.
  assert.equal(wrongRows(apply(launch(), { command: 'MAINLINE SERVICE', trainId: '306', type: 'TRAIN_READINESS' })).length, 0)
} finally {
  setWrongChoiceModeForTests(null)
}

// Not checked: other scenarios, other trains, other signals, unset, departures, no run.
{
  const doorFault = load('DOOR_FAULT', 'Door fault')
  const faultTrainId = doorFault.activeScenario.targetTrainId!
  assert.equal(run(doorFault, { command: 'HV ISOLATED', trainId: faultTrainId, type: 'TRAIN_READINESS' }).accepted, true, 'Door fault readiness')
  assert.equal(getWrongChoiceAlert(doorFault, routeSet('S608', 'Route R608_602')), null, 'Door fault route')

  const unscheduled = load('UNSCHEDULED_WITHDRAWAL', 'Unscheduled withdrawal at station')
  const unscheduledTrainId = unscheduled.activeScenario.targetTrainId!
  assert.equal(getWrongChoiceAlert(unscheduled, { command: 'ASLEEP', trainId: unscheduledTrainId, type: 'TRAIN_READINESS' }), null)
  assert.equal(getWrongChoiceAlert(unscheduled, arrival(unscheduledTrainId, 'PGC', 'PGCN')), null)

  const launchRun = launch()
  assert.equal(run(launchRun, { command: 'HV ISOLATED', trainId: '317', type: 'TRAIN_READINESS' }).accepted, true, 'another train')
  assert.equal(run(launchRun, { scheduleNumber: '1', trainId: '317', trainNumber: '1', type: 'PTI_INITIALISATION' }).accepted, true, 'another train PTI')
  assert.equal(getWrongChoiceAlert(launchRun, routeSet('S1104', 'Route R1104_706')), null, 'Launch: S1104 is not checked')
  assert.equal(getWrongChoiceAlert(launchRun, { direction: 'left', fromDeparture: true, platformSiding: 'PGCN', station: 'PGC', trainId: '306', type: 'ARRIVAL_DESTINATION' }), null, 'a departure destination')

  const withdrawalRun = withdrawal()
  assert.equal(getWrongChoiceAlert(withdrawalRun, routeSet('S613', 'Route R613_617')), null, 'another signal')
  assert.equal(getWrongChoiceAlert(withdrawalRun, { routeLabel: 'Route R608_600', set: false, signalLabel: 'S608', type: 'SIGNAL_ROUTE' }), null, 'unset')
  assert.equal(getWrongChoiceAlert(withdrawalRun, { command: 'HV ISOLATED', trainId: '317', type: 'TRAIN_READINESS' }), null, 'another train')

  // Outside a run nothing is checked.
  const stopped = apply(withdrawalRun, { type: 'RESET_SCENARIO' }, trainer)
  assert.equal(getWrongChoiceAlert(stopped, routeSet('S1104', 'Route R1104_706')), null)
}

// The reason round-trips to the alert lines; other reasons do not.
assert.deepEqual(parseWrongChoiceReason(formatWrongChoiceReason({ line1: 'Route Set', line2: 'Wrong selection' })), { line1: 'Route Set', line2: 'Wrong selection' })
assert.equal(parseWrongChoiceReason('Unknown train 999.'), null)
assert.equal(parseWrongChoiceReason(null), null)
