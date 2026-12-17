import assert from 'node:assert/strict'
import {
  createPendingCommand,
  getDisplayedSession,
  prunePendingCommands,
} from '../../src/pendingCommands'
import { getLessonIdentity } from '../../src/runWindows'
import { applySessionCommand } from '../../src/session-commands/applySessionCommand'
import type { SessionActor } from '../../src/session-commands/types'
import { createInitialSession } from '../../src/sessionState'
import { createTrainingScenarioStartSession } from '../../src/trainingScenarios'

// A window's unconfirmed commands (design C.3, pendingCommands.ts): shown at
// once; one whose answer is late is no longer shown (it may not have
// happened), and one made for another lesson is never shown on this one.

const trainee: SessionActor = { id: 'alex.tan', name: 'Alex Tan', role: 'trainee' }
const now = Date.UTC(2030, 0, 1, 2, 0, 0)
const server = applySessionCommand(
  createTrainingScenarioStartSession(createInitialSession(), 'PSD_FAULT', 'PSD obstructed'),
  { state: 'RESUME', type: 'SET_SCENARIO_STATE' },
  { actor: { name: 'Trainer', role: 'trainer' } },
).session
const identity = getLessonIdentity(server)
const select = createPendingCommand({ page: 'information', trainId: '320', type: 'SELECT_TRAIN', view: 'inspector' }, trainee, 'cmd-1', now, identity)

// Shown at once, worked out at the instant it was sent (the same each redraw).
{
  const shown = getDisplayedSession(server, [select])

  assert.equal(select.predicted, true)
  assert.equal(shown.selectedTrainId, '320')
  assert.notEqual(shown, server)
  const times = (log: typeof shown.evidenceLog) => log.map((row) => [row.action, row.at, row.time])

  assert.deepEqual(times(getDisplayedSession(server, [select]).evidenceLog), times(shown.evidenceLog))
  assert.equal(shown.evidenceLog[0].at, now)
}

// No answer in time: the screen shows only what the server confirmed.
{
  const late = { ...select, predicted: false }

  assert.equal(getDisplayedSession(server, [late]), server)
}

// OCC-06: a command made for an earlier lesson or run is not shown on this one.
{
  const earlier = { ...select, identity: { ...identity, lessonKey: `${identity.lessonKey}-earlier` } }
  const beforeStart = { ...select, identity: { ...identity, runId: identity.runId.replace(/#.*$/, '#not-started') } }

  assert.equal(getDisplayedSession(server, [earlier]), server)
  assert.equal(getDisplayedSession(server, [beforeStart]), server)
}

// Confirmed: once the server's state includes it, it is no longer applied on top.
{
  const acked = { ...select, ackVersion: 7 }

  assert.deepEqual(prunePendingCommands([acked], 6), [acked], 'not yet in the server state')
  assert.deepEqual(prunePendingCommands([acked], 7), [])
  assert.deepEqual(prunePendingCommands([select], 100), [select], 'still waiting for its answer')
}

// The run's phase and a departure wait for the server's answer.
assert.equal(createPendingCommand({ state: 'PAUSE', type: 'SET_SCENARIO_STATE' }, trainee, 'cmd-2', now, identity).predicted, false)
assert.equal(createPendingCommand({ trainId: '320', type: 'TRAIN_DEPARTURE' }, trainee, 'cmd-3', now, identity).predicted, false)
