import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { LINE_MAP_LAYOUT_VERSION } from '../../src/screens/line-map/lineMapRuntimeState'
import type { SessionSnapshotMessage, SessionUpdateMessage } from '../../src/session-commands/protocol'
import { applySessionDelta } from '../../src/session-commands/sessionDelta'
import { NO_TRAINEE_REASON } from '../../src/session-commands/runGuards'
import { getAlarmRowKey } from '../../src/session-commands/types'
import { getRunId } from '../../src/history'
import { startBackend, stopBackend, testTrainee, testTrainer } from './support/backend'

// The server is the only writer: screens send commands, the server validates,
// scores, logs and streams the result. See docs/production-plan.md, phase 2.
const dataDir = await mkdtemp(path.join(tmpdir(), 'occ-server-commands-'))
const server = await startBackend(dataDir)

try {
  const events = await server.openEvents()
  const [opening] = await events.waitFor(1)

  assert.equal(opening.type, 'session:snapshot', 'a stream starts with the whole session')

  const first = opening as SessionSnapshotMessage

  assert.equal(first.session.activeScenario.id, 'idle', 'the server creates the session itself')

  // Browsers can no longer publish whole sessions.
  const publish = await fetch(`${server.baseUrl}/api/session`, {
    body: JSON.stringify({ session: first.session }),
    headers: { authorization: `Bearer ${server.tokens.trainer}`, 'content-type': 'application/json' },
    method: 'PUT',
  })

  assert.equal(publish.status, 410)

  // Loading a scenario is the trainer's job.
  const load = {
    duration: '06:00',
    faultLocation: { station: 'SER', track: 'SB' as const, trainId: '345' },
    incident: 'PSD obstructed',
    kind: 'PSD_FAULT' as const,
    timetableName: first.session.timetableName,
    trainingMode: 'ASSESSMENT' as const,
    type: 'LOAD_SCENARIO' as const,
  }
  const refused = await server.command(testTrainee, load)

  assert.equal(refused.body.accepted, false)
  assert.equal(refused.body.update, null)

  // A run needs its trainee (runGuards.ts).
  const empty = await server.command(testTrainer, load, first.sessionId)

  assert.equal(empty.body.accepted, false)
  assert.equal(empty.body.reason, NO_TRAINEE_REASON)
  assert.equal((await server.command(testTrainee, { code: first.session.sessionMeta.code, type: 'TRAINEE_JOIN' })).body.accepted, true)

  const loaded = await server.command(testTrainer, load, first.sessionId)

  assert.equal(loaded.body.accepted, true)
  assert.equal(loaded.body.version, first.version + 2)

  // Every screen gets the change as a delta on top of the version it has.
  const [, joinUpdate, update] = await events.waitFor(3) as [SessionSnapshotMessage, SessionUpdateMessage, SessionUpdateMessage]

  assert.equal(update.type, 'session:update')
  assert.equal(update.baseVersion, first.version + 1)
  assert.deepEqual(update, loaded.body.update)

  const rebuilt = applySessionDelta(applySessionDelta(first.session, joinUpdate.delta), update.delta)
  const current = await server.snapshot()

  assert.deepEqual(rebuilt, current.session, 'a screen rebuilds exactly the server session from the delta')
  assert.equal(current.session.activeScenario.id, 'psd-fault-obstructed')
  assert.equal(current.session.scenarioMode, 'READY')
  assert.equal((await server.command(testTrainer, { type: 'START_SCENARIO' })).body.accepted, true)

  // Scored trainee actions.
  // The incident happens at Start, not at Load.
  assert.equal(current.session.alarmSummaryRows.some((row) => row.scenarioAlarm), false, 'no incident alarm before Start')
  const incidentAlarm = (await server.snapshot()).session.alarmSummaryRows.find((row) => row.scenarioAlarm)!

  await server.command(testTrainee, { trainId: '345', type: 'SELECT_TRAIN', view: 'menu' })

  const ack = await server.command(testTrainee, { rowKeys: [getAlarmRowKey(incidentAlarm)], type: 'ACK_ALARMS' })

  assert.equal(ack.body.accepted, true)
  assert.equal((await server.snapshot()).session.scenarioTasks.ackAlarm, true)

  // Train simulation may move a timetable train but cannot change its door
  // state or the checklist, and cannot move the fault train (the server's).
  const before345 = (await server.snapshot()).session.trains.find((train) => train.id === '345')!

  await server.command(testTrainee, {
    patch: {
      platformDoorStates: { set: { 'SER-SB': { platformCode: 'SER', status: 'CYCLING', track: 'SB', trainId: '345', updatedAt: 1 } } },
      trains: [{ doorFailureState: 'DOOR_ISOLATED', id: '317', x: 4321 } as never, { id: '345', x: 4321 }],
    },
    type: 'SIM_UPDATE',
  })

  const afterSim = (await server.snapshot()).session
  const simTrain = afterSim.trains.find((train) => train.id === '317')

  assert.equal(afterSim.trains.find((train) => train.id === '345')?.x, before345.x, 'the fault train stays where the server has it')

  assert.equal(simTrain?.x, 4321)
  assert.equal(simTrain?.doorFailureState, undefined)
  assert.equal(afterSim.lineMap.layoutVersion, LINE_MAP_LAYOUT_VERSION, 'the line map comes back in the layout the client keeps')
  assert.equal(afterSim.lineMap.platformDoorStates['SER-SB']?.status, 'CYCLING')

  // A window still on an ended session is told, and given the current one.
  const stale = await server.command(testTrainee, { trainId: '345', type: 'ITAMA_ACK' }, 'OLD1-2020-01-01T00:00:00.000Z')

  assert.equal(stale.status, 409)
  assert.equal((stale.body as unknown as SessionSnapshotMessage).sessionId, current.sessionId)

  // The action log records who did what; train movement is not an action.
  const log = await server.getJson<{ actions: Array<{ accepted: number; action_type: string; actor: string; actor_role: string; kind: string }> }>('/api/session/actions')
  const commands = log.actions.filter((entry) => entry.kind === 'command')

  assert.deepEqual(commands.map((entry) => entry.action_type), ['LOAD_SCENARIO', 'LOAD_SCENARIO', 'TRAINEE_JOIN', 'LOAD_SCENARIO', 'START_SCENARIO', 'SELECT_TRAIN', 'ACK_ALARMS'])
  assert.deepEqual(commands.map((entry) => entry.accepted), [0, 0, 1, 1, 1, 1, 1])
  assert.deepEqual(commands.map((entry) => entry.actor_role), ['trainee', 'trainer', 'trainee', 'trainer', 'trainer', 'trainee', 'trainee'])
  assert.equal(commands[6].actor, 'Alex Tan')

  // Reports are scored by the server; a browser can only add notes.
  const going = await server.snapshot()
  const archived = await server.post('/api/reports', { notes: 'Good alarm handling.', runId: getRunId(going.sessionId, going.session.sessionMeta.startedAt), summary: { result: 'PASS', score: 100 }, version: 0 })
  const report = (await archived.json()) as { record: { notes: string }; run: { completed: boolean; notes: string; result: string } }

  assert.equal(archived.status, 201)
  assert.equal(report.record.notes, 'Good alarm handling.')
  assert.equal(report.run.notes, 'Good alarm handling.')
  // The summary is the server's: a run still going (not completed), not the PASS sent.
  assert.equal(report.run.result, 'STOPPED')
  assert.equal(report.run.completed, false)

  // A reset starts a new session with a new code; open screens move to it.
  const reset = await server.command(testTrainer, { timetableName: first.session.timetableName, trainingMode: 'PRACTICE', type: 'RESET_SESSION' })
  const fresh = await server.snapshot()
  const isMove = (message: SessionSnapshotMessage | SessionUpdateMessage) => message.type === 'session:snapshot' && message.sessionId === fresh.sessionId

  for (let attempt = 0; attempt < 200 && !events.messages.some(isMove); attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, 10))
  }

  assert.equal(reset.body.accepted, true)
  assert.notEqual(fresh.sessionId, current.sessionId)
  assert.ok(events.messages.some(isMove), 'open screens are sent the new session')
  assert.equal(fresh.session.activeScenario.id, 'idle')

  events.close()
  assert.equal(server.stderr(), '')
} finally {
  await stopBackend(server.backend)
  await rm(dataDir, { force: true, recursive: true })
}
