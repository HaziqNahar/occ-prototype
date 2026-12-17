import assert from 'node:assert/strict'
import {
  getTrainDeparturePlatform,
  getTrainDepartureTime,
  getTrainPlannedArrivalTime,
  getTrainStationaryPlatform,
} from '../../src/components/train-control/trainInspectorTrip'
import { applySessionCommand } from '../../src/session-commands/applySessionCommand'
import type { SessionActor } from '../../src/session-commands/types'
import { createInitialSession } from '../../src/sessionState'
import type { TrainState } from '../../src/types'
import { hms, startRun, tickTo } from './support/lesson'

// OCC-11: Withdrawal 336 at PGCN showed PGCS, departure 08:38:15 and arrival
// 08:40:18. Location now comes from the occupied rail; times from events.
const trainer: SessionActor = { name: 'Trainer', role: 'trainer' }

function lessonTrain(incident: 'AM peak' | 'PM peak', trainId: string, seconds: number) {
  const session = createInitialSession()
  const loaded = applySessionCommand(session, {
    duration: '15:00',
    incident,
    kind: 'TRAIN_WITHDRAWAL',
    timetableName: session.timetableName,
    trainingMode: 'ASSESSMENT',
    type: 'LOAD_SCENARIO',
  }, { actor: trainer })

  assert.equal(loaded.accepted, true, loaded.reason)
  return tickTo(startRun(loaded.session), seconds).trains.find((train) => train.id === trainId)
}

for (const [incident, trainId, seconds] of [['AM peak', '336', hms(9, 0, 5)], ['PM peak', '350', hms(21, 0, 5)]] as const) {
  const train = lessonTrain(incident, trainId, seconds)

  assert.ok(train?.lineMapVisible, `${trainId} is on the map`)
  assert.equal(train.occupancySegmentId, 'rail-1109', `${trainId} stands at PGCN`)
  assert.equal(getTrainStationaryPlatform(train), 'PGCN', `${trainId}: stationary at PGCN, not PGCS`)
  assert.equal(getTrainDeparturePlatform(train), 'PGCN')
  assert.equal(getTrainDepartureTime(train), '', 'not departed: no departure time')
  assert.equal(getTrainPlannedArrivalTime(undefined), '', 'no Arrival Time issued: no arrival time')
}

const base: TrainState = { direction: 'left', id: '313', status: 'WAIT', service: 'NB', x: 0, y: 0 }

// An uninitialised launch train outside a platform: nothing made up.
assert.equal(getTrainStationaryPlatform({ ...base, occupancySegmentId: 'rail-RT1-655' }), '')
assert.equal(getTrainDeparturePlatform(base), '')
assert.equal(getTrainDepartureTime(base), '')

// Moving: not stationary anywhere; the departure is the move's start.
const moving: TrainState = {
  ...base,
  id: '336',
  isMoving: true,
  movement: { departedAtSeconds: hms(9, 3, 16), kind: 'DEPARTURE', lastStepIndex: 20, nextStepAtSeconds: 0, pathId: 'manual-pgc-nb-to-rt2-depot', routeLabel: '', state: 'MOVING', stepIndex: 3 },
  occupancySegmentId: 'rail-1102',
}

assert.equal(getTrainStationaryPlatform({ ...moving, occupancySegmentId: 'rail-1109' }), '')
assert.equal(getTrainDepartureTime(moving), '09:03:16')
assert.equal(getTrainPlannedArrivalTime({ command: 'NED - 09:08:00' }), '09:08:00')
assert.equal(getTrainDeparturePlatform(moving), 'PGCN', 'the withdrawal path starts at PGCN')
