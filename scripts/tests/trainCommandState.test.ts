import assert from 'node:assert/strict'
import {
  getAllowedTrainDoorCommands,
  getTrainDoorCommandFromRequest,
  getTrainDoorCommandRejectionMessage,
  getTrainDoorCommandStatusMessage,
  getTrainDoorCommandValue,
  getTrainDoorFailureState,
  getTrainDoorFaultDisplayValue,
  getTrainDoorIsolationStatus,
  getTrainDoorStateAfterCommand,
  getTrainDoorSummaryStatus,
  getTrainReadinessModeFromCommand,
  getTrainReadinessRequestValue,
  isTrainDoorFaultKeepingDoorsOpen,
} from '../../src/components/train-control/trainCommandState'
import { areTrainDoorsStandingOpen } from '../../src/components/train-control/scenarioTrainDisplay'

{
  assert.equal(getTrainReadinessRequestValue({}), 'Mainline service')
  assert.equal(getTrainReadinessRequestValue({ readinessMode: 'MAINLINE_OFF_SERVICE' }), 'Mainline off service')
  assert.equal(getTrainReadinessModeFromCommand('MAINLINE OFF SERVICE'), 'MAINLINE_OFF_SERVICE')
  assert.equal(getTrainReadinessModeFromCommand('UNKNOWN'), 'MAINLINE_SERVICE')
}

{
  assert.equal(getTrainDoorFailureState({}), 'NORMAL')
  assert.equal(getTrainDoorFaultDisplayValue('NORMAL'), 'NO')
  assert.equal(getTrainDoorFaultDisplayValue('FAULT_ALARM'), 'YES')
  assert.equal(getTrainDoorSummaryStatus('AUTHORIZED_TO_MOVE'), 'AUTHORISED TO MOVE')
  assert.equal(getTrainDoorIsolationStatus('DOOR_ISOLATED'), 'ISOLATED')
  assert.equal(getTrainDoorIsolationStatus('FAULT_ALARM'), 'NOT ISOLATED')
}

{
  assert.deepEqual(getAllowedTrainDoorCommands('FAULT_ALARM'), ['cycle-door'])
  assert.deepEqual(getAllowedTrainDoorCommands('CYCLE_DOOR_REQUESTED'), [
    'confirm-closed-locked',
    'authorize-door-isolation',
  ])
  assert.deepEqual(getAllowedTrainDoorCommands('DOOR_ISOLATED'), ['authorize-move', 'withdraw-service'])
  assert.deepEqual(getAllowedTrainDoorCommands('NORMAL'), [])
}

{
  assert.equal(getTrainDoorCommandFromRequest('Cycle Door'), 'cycle-door')
  assert.equal(getTrainDoorCommandFromRequest('Authorize movement'), 'authorize-move')
  assert.equal(getTrainDoorCommandFromRequest('not a command'), null)
  assert.equal(getTrainDoorCommandValue('authorize-door-isolation'), 'AUTHORIZE ISOLATION')
  assert.equal(getTrainDoorStateAfterCommand('withdraw-service'), 'WITHDRAW_FROM_SERVICE')
  assert.equal(getTrainDoorCommandStatusMessage('cycle-door'), 'Cycle Door request\nCommand successful')
  assert.equal(
    getTrainDoorCommandRejectionMessage('NORMAL', 'cycle-door'),
    'Cycle Door rejected\nNo active train door failure',
  )
}

// The platform door bar shows open while a door fault keeps the doors from
// closing (SBST dry run, 4 Dec), and while scenario doors stand open.
for (const state of ['FAULT_ALARM', 'CYCLE_DOOR_REQUESTED', 'ISOLATION_REQUIRED'] as const) {
  assert.equal(isTrainDoorFaultKeepingDoorsOpen(state), true, state)
  assert.equal(areTrainDoorsStandingOpen({ doorFailureState: state, isMoving: false }, 0), true, state)
  assert.equal(areTrainDoorsStandingOpen({ doorFailureState: state, isMoving: true }, 0), false, state)
}

for (const state of ['NORMAL', 'CLOSED_LOCKED_CONFIRMED', 'DOOR_ISOLATED', 'AUTHORIZED_TO_MOVE', 'WITHDRAW_FROM_SERVICE'] as const) {
  assert.equal(isTrainDoorFaultKeepingDoorsOpen(state), false, state)
  assert.equal(areTrainDoorsStandingOpen({ doorFailureState: state, isMoving: false }, 0), false, state)
}

assert.equal(areTrainDoorsStandingOpen({ isMoving: false, occupancySegmentId: 'rail-618', saloonDoorsOpenAt: 'rail-618' }, 100), true)
assert.equal(areTrainDoorsStandingOpen({ isMoving: false, occupancySegmentId: 'rail-618', saloonDoorsCloseAt: 103, saloonDoorsOpenAt: 'rail-618' }, 102), true)
assert.equal(areTrainDoorsStandingOpen({ isMoving: false, occupancySegmentId: 'rail-618', saloonDoorsCloseAt: 103, saloonDoorsOpenAt: 'rail-618' }, 103), false)
assert.equal(areTrainDoorsStandingOpen({ isMoving: false, occupancySegmentId: 'rail-620', saloonDoorsOpenAt: 'rail-618' }, 100), false)
