import assert from 'node:assert/strict'
import { applySessionCommand } from '../../src/session-commands/applySessionCommand'
import type { SessionActor, SessionCommand } from '../../src/session-commands/types'
import { createInitialSession } from '../../src/sessionState'
import { getServerControlledTrainIds } from '../../src/training-scenarios/trainMovement'
import type { OccSessionState } from '../../src/types'
import { hms, startRun, tickTo } from './support/lesson'
import { setWrongCommandChecksForTests } from '../../src/training-scenarios/wrongCommand'

// This test runs a lesson's commands in any order: the wrong-command rule is off.
setWrongCommandChecksForTests(false)

// The Line Map keeps no second copy (design G): routing modes and a train's
// destination live in the session, set by commands, kept across reloads,
// cleared at Stop and Load.

const trainer: SessionActor = { name: 'Trainer', role: 'trainer' }
const trainee: SessionActor = { name: 'Alex Tan', role: 'trainee' }
const apply = (session: OccSessionState, actor: SessionActor, command: SessionCommand) => {
  const result = applySessionCommand(session, command, { actor })

  assert.equal(result.accepted, true, `${command.type}: ${result.reason}`)
  return result.session
}
const load = (session: OccSessionState) => apply(session, trainer, {
  duration: '15:00',
  incident: 'AM peak',
  kind: 'TRAIN_LAUNCH',
  timetableName: 'NEL_OTES_Weekday_03',
  trainingMode: 'PRACTICE',
  type: 'LOAD_SCENARIO',
})

let session = tickTo(startRun(load(createInitialSession())), hms(7, 1))

session = apply(session, trainee, { mode: 'OCCM', panelCode: 'SKG', type: 'SET_ROUTE_MODE' })
session = apply(session, trainee, { direction: 'right', platformSiding: 'SKGN', station: 'SKG', trainId: '313', type: 'ARRIVAL_DESTINATION' })

// Set in the session: what a reloaded Line Map reads.
assert.equal(session.routeControlModes?.SKG, 'OCCM')
assert.ok(session.trains.find((train) => train.id === '313')?.arrivalDestination)

const reloaded = JSON.parse(JSON.stringify(session)) as OccSessionState

assert.equal(reloaded.routeControlModes?.SKG, 'OCCM', 'kept across a reload')
assert.deepEqual(reloaded.trains.find((train) => train.id === '313')?.arrivalDestination, session.trains.find((train) => train.id === '313')?.arrivalDestination)

// The lesson's trains are the server's until handed over: the timetable
// traffic leaves them alone.
assert.ok(getServerControlledTrainIds(session).has('313'))

// Cleared at Stop, and at Load.
const stopped = apply(session, trainer, { type: 'RESET_SCENARIO' })

assert.deepEqual(stopped.routeControlModes ?? {}, {})
assert.equal(stopped.trains.some((train) => train.arrivalDestination || train.movement), false)
assert.equal(getServerControlledTrainIds(stopped).size, 0)

const reloadedLesson = load(session)

assert.deepEqual(reloadedLesson.routeControlModes ?? {}, {})
assert.equal(reloadedLesson.trains.some((train) => train.arrivalDestination || train.movement), false)

setWrongCommandChecksForTests(true)
