import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import type { LessonIdentity } from '../../src/runWindows'
import type { SessionCommandResponse, SettleCommandResponse } from '../../src/session-commands/protocol'
import {
  OUTDATED_CLIENT_REASON,
  RUN_STARTED_SINCE_REASON,
  STALE_LESSON_REASON,
} from '../../src/session-commands/runGuards'
import type { SessionCommand } from '../../src/session-commands/types'
import { SIMULATION_REFUSED } from '../../server/sessionStore'
import { NOT_RECEIVED_REASON } from '../../server/commandLedger'
import { startBackend, stopBackend, testTrainee, testTrainer } from './support/backend'
import type { TestBackend } from './support/backend'

// OCC-06 (R1, R2), R5, R6: an exercise, a loaded lesson and a started run have
// different lifetimes. Every command, train-movement patch and simulation
// claim carries the lesson and run its screen showed and its own id; the
// server checks them, and whether a patch comes from the simulation owner,
// before any change. One command id has one effect. A refused action changes
// no train, route, result, report or ownership state. Through a real server.

const dataDir = await mkdtemp(path.join(tmpdir(), 'occ-command-identity-'))
let server: TestBackend = await startBackend(dataDir)

type Role = 'trainer' | 'trainee'

const post = async <T>(pathName: string, body: unknown, role: Role = 'trainer') => (await (await server.post(pathName, body, role)).json()) as T
const send = (role: Role, command: SessionCommand, options: { commandId?: string; identity?: LessonIdentity; sourceId?: string } = {}) => (
  server.command(role === 'trainer' ? testTrainer : testTrainee, command, undefined, options)
)
const settle = (role: Role, commandId: string) => post<SettleCommandResponse>('/api/session/commands/settle', { commandId }, role)
const state = async () => (await server.snapshot()).session
const train = async (id: string) => (await state()).trains.find((item) => item.id === id)!
const owner = async () => (await state()).sessionMeta.simulationOwner?.sourceId
const reports = async () => JSON.stringify((await server.getJson<{ reports: unknown[] }>('/api/reports')).reports)
const actions = async (type: string) => (await server.getJson<{ actions: Array<{ accepted: number | null; action_type: string | null }> }>('/api/session/actions'))
  .actions.filter((entry) => entry.action_type === type)
const load = async (kind: 'TRAIN_LAUNCH' | 'TRAIN_WITHDRAWAL') => {
  const loaded = await send('trainer', { duration: '15:00', incident: 'AM peak', kind, timetableName: (await state()).timetableName, trainingMode: 'PRACTICE', type: 'LOAD_SCENARIO' })

  assert.equal(loaded.body.accepted, true, `load ${kind}: ${loaded.body.reason}`)
}
const start = async () => assert.equal((await send('trainer', { type: 'START_SCENARIO' })).body.accepted, true)
const lineMap = (sourceId: string, identity: LessonIdentity | null) => ({
  label: 'Monitor 02 - Line Map',
  role: 'LINE_MAP',
  route: '/screen/line-map',
  sourceId,
  wantsSimulation: true,
  ...(identity ?? {}),
})
const refusedUnchanged = (response: SessionCommandResponse, reason: string, error?: string) => {
  assert.equal(response.accepted, false)
  assert.equal(response.reason, reason)
  assert.equal(response.update, null, 'a refusal sends no change')

  if (error) {
    assert.equal(response.error, error)
  }
}

try {
  assert.equal((await send('trainee', { code: (await state()).sessionMeta.code, type: 'TRAINEE_JOIN' })).body.accepted, true)

  // R1. Start pressed for Withdrawal, held; Launch loaded; the old Start
  // arrives. Both lessons are "not started", but they are different loads:
  // refused, and Launch stays Ready.
  {
    await load('TRAIN_WITHDRAWAL')

    const withdrawal = await server.identityFor('trainer')

    await load('TRAIN_LAUNCH')

    const launch = await server.identityFor('trainer')
    const before = await server.snapshot()

    assert.equal(withdrawal.runId, launch.runId, 'the run id alone cannot tell them apart')
    assert.notEqual(withdrawal.lessonKey, launch.lessonKey)

    const stale = await send('trainer', { type: 'START_SCENARIO' }, { identity: withdrawal })

    refusedUnchanged(stale.body, STALE_LESSON_REASON, 'stale_lesson')

    const after = await server.snapshot()

    assert.equal(after.session.scenarioMode, 'READY')
    assert.equal(after.session.activeScenario.title, before.session.activeScenario.title)
    assert.equal(after.session.sessionMeta.startedAt, undefined)
    assert.equal(after.version, before.version, 'nothing changed')
  }

  // A trainee's action made before Start reaches the server after it: refused.
  {
    const beforeStart = await server.identityFor('trainee')

    await start()

    const late = await send('trainee', { trainId: '313', type: 'SELECT_TRAIN', view: 'menu' }, { identity: beforeStart })

    refusedUnchanged(late.body, RUN_STARTED_SINCE_REASON, 'stale_lesson')
  }

  // Requests from an older page (no lesson and run, or no id) are refused,
  // logged, and change nothing.
  {
    const before = await server.snapshot()
    const bare = await server.post('/api/session/commands', { command: { state: 'PAUSE', type: 'SET_SCENARIO_STATE' }, commandId: 'legacy-1', sourceId: 'old-page' })
    const bareBody = await bare.json() as SessionCommandResponse

    assert.equal(bare.status, 200)
    refusedUnchanged(bareBody, OUTDATED_CLIENT_REASON, 'outdated_client')

    const noId = await post<SessionCommandResponse>('/api/session/commands', { command: { state: 'PAUSE', type: 'SET_SCENARIO_STATE' }, ...(await server.identityFor('trainer')), sourceId: 'old-page' })

    refusedUnchanged(noId, OUTDATED_CLIENT_REASON, 'outdated_client')
    assert.equal((await state()).scenarioMode, 'RUNNING')
    assert.equal((await state()).sessionMeta.startedAt, before.session.sessionMeta.startedAt)
    assert.deepEqual((await actions('SET_SCENARIO_STATE')).map((entry) => entry.accepted), [0, 0])
  }

  // R2. The trainee's Line Map runs the traffic. A movement patch made during
  // Withdrawal is held while Launch is loaded and started; it then arrives.
  {
    await send('trainer', { type: 'RESET_SCENARIO' })
    await load('TRAIN_WITHDRAWAL')
    await start()
    await server.post('/api/session/screens', lineMap('trainee-map', await server.identityFor('trainee')), 'trainee')
    assert.equal(await owner(), 'trainee-map')

    const withdrawalRun = await server.identityFor('trainee')
    const target = (await state()).trains.find((item) => !item.movement)!
    const patch = { trains: [{ id: target.id, x: target.x + 77 }] }
    const reportsBefore = await reports()

    await load('TRAIN_LAUNCH')
    await start()

    const xBefore = (await train(target.id)).x
    const late = await send('trainee', { patch, type: 'SIM_UPDATE' }, { identity: withdrawalRun, sourceId: 'trainee-map' })

    refusedUnchanged(late.body, STALE_LESSON_REASON, 'stale_lesson')
    assert.notEqual((await train(target.id)).x, target.x + 77, 'the old patch moved nothing')
    assert.equal((await train(target.id)).x === xBefore || (await train(target.id)).movement !== undefined, true)
    assert.equal(await owner(), 'trainee-map', 'ownership unchanged')

    // Launch's own patch from the owner is taken.
    const current = await send('trainee', { patch: { trains: [{ id: target.id, x: xBefore + 5 }] }, type: 'SIM_UPDATE' }, { sourceId: 'trainee-map' })

    assert.equal(current.body.accepted, true, String(current.body.reason))

    // Another window's patch for the current lesson: refused, owner kept.
    const other = await send('trainer', { patch: { trains: [{ id: target.id, x: 1 }] }, type: 'SIM_UPDATE' }, { sourceId: 'trainer-map' })

    refusedUnchanged(other.body, SIMULATION_REFUSED)
    assert.equal(await owner(), 'trainee-map')
    // The reload of Withdrawal kept its run (stopped by the new Load); the
    // refusals added nothing to History.
    assert.notEqual(await reports(), reportsBefore, 'the Withdrawal run went to History when Launch was loaded')

    const reportsNow = await reports()

    await send('trainee', { patch, type: 'SIM_UPDATE' }, { identity: withdrawalRun, sourceId: 'trainee-map' })
    assert.equal(await reports(), reportsNow)
  }

  // A refused patch does not take the traffic over: while paused (clock held)
  // a free simulation is not taken by a patch the server refuses.
  {
    assert.equal((await send('trainer', { state: 'PAUSE', type: 'SET_SCENARIO_STATE' })).body.accepted, true)
    await server.post('/api/session/screens/closed', { sourceId: 'trainee-map' }, 'trainee')
    assert.equal(await owner(), undefined)

    const held = await send('trainer', { patch: { trains: [{ id: '317', x: 5 }] }, type: 'SIM_UPDATE' }, { sourceId: 'trainer-map' })

    refusedUnchanged(held.body, 'The clock is held.')
    assert.equal(await owner(), undefined, 'a refused patch took nothing')
    // The trainee's Line Map is closed: Resume waits for it (R9), see below.
    const early = await send('trainer', { state: 'RESUME', type: 'SET_SCENARIO_STATE' })

    assert.equal(early.body.accepted, false)
    assert.equal(early.body.reason, 'The Line Map is still closed. Ask the trainee to click Open my monitors.')
  }

  // Simulation claims name the lesson too. A window behind, or an older page,
  // does not take the traffic; reporting in without a lesson claims nothing.
  {
    const stale = { ...(await server.identityFor('trainer')), lessonKey: 'earlier' }
    const behind = await post<{ error?: string; owner: boolean }>('/api/session/simulation', { label: 'Monitor 02 - Line Map', sourceId: 'trainer-map', ...stale })
    const bare = await post<{ error?: string; owner: boolean }>('/api/session/simulation', { label: 'Monitor 02 - Line Map', sourceId: 'trainer-map' })

    assert.deepEqual([behind.owner, behind.error], [false, 'stale_lesson'])
    assert.deepEqual([bare.owner, bare.error], [false, 'outdated_client'])
    await server.post('/api/session/screens', lineMap('trainer-map', null))
    await server.post('/api/session/screens', lineMap('trainer-map-2', stale))
    assert.equal(await owner(), undefined)
    await server.post('/api/session/screens', lineMap('trainee-map-2', await server.identityFor('trainee')), 'trainee')
    assert.equal(await owner(), 'trainee-map-2')
    // Resume needs the trainee's Line Map open (R9): it is now.
    assert.equal((await send('trainer', { state: 'RESUME', type: 'SET_SCENARIO_STATE' })).body.accepted, true)
  }

  // R6. One command id, one effect: a repeated delivery gets the first answer
  // back, and the change is made once, also when both copies arrive together.
  const heldId = 'hold-once'
  const holdable = (await state()).trains.filter((item) => item.status !== 'HOLD' && item.lineMapVisible !== false).map((item) => item.id)

  assert.ok(holdable.length >= 4, 'trains to hold')
  {
    const hold: SessionCommand = { detail: 'Train hold request', trainId: holdable[0], type: 'TRAIN_HOLD' }
    const first = await send('trainee', hold, { commandId: heldId })

    assert.equal(first.body.accepted, true, String(first.body.reason))
    assert.equal((await train(holdable[0])).status, 'HOLD')

    const again = await send('trainee', hold, { commandId: heldId })

    assert.equal(again.body.accepted, true)
    assert.equal(again.body.duplicate, true)
    assert.equal(again.body.version, first.body.version, 'the first answer, unchanged')
    assert.equal(again.body.update, null)
    assert.equal((await actions('TRAIN_HOLD')).length, 1, 'applied once')

    const together = await Promise.all([1, 2, 3].map(() => send('trainee', { ...hold, trainId: holdable[1] }, { commandId: 'hold-together' })))

    assert.equal(together.filter((reply) => !reply.body.duplicate).length, 1)
    assert.ok(together.every((reply) => reply.body.accepted))
    assert.equal((await actions('TRAIN_HOLD')).length, 2, 'three copies, one effect')

    // A repeated delivery after the lesson moved on still gets its own answer.
    assert.equal((await send('trainee', hold, { commandId: heldId, identity: { lessonKey: 'old', runId: 'old' } })).body.accepted, true)
    assert.equal((await actions('TRAIN_HOLD')).length, 2)
  }

  // R6. Different commands in quick succession each take effect.
  {
    const [a, b] = await Promise.all([
      send('trainee', { detail: 'Train hold request', trainId: holdable[2], type: 'TRAIN_HOLD' }),
      send('trainee', { trainId: holdable[2], type: 'SELECT_TRAIN', view: 'menu' }),
    ])

    assert.equal(a.body.accepted, true)
    assert.equal(b.body.accepted, true)
    assert.equal((await train(holdable[2])).status, 'HOLD')
  }

  // R5. A window with no answer asks what became of its command.
  {
    // Late acceptance: the server applied it; the answer was lost.
    const accepted = await settle('trainee', heldId)

    assert.deepEqual([accepted.accepted, accepted.settled, accepted.error], [true, true, undefined])

    // Late refusal: the server refused it; the answer was lost.
    const refusedId = 'stale-start'

    await send('trainer', { type: 'START_SCENARIO' }, { commandId: refusedId })

    const refused = await settle('trainer', refusedId)

    assert.equal(refused.accepted, false)
    assert.equal(refused.reason, 'The run has already started.')

    // Never received: settled as such; the copy that turns up later is refused
    // and changes nothing.
    const lostId = 'hold-lost'
    const lost = await settle('trainee', lostId)

    assert.deepEqual([lost.accepted, lost.error, lost.reason], [false, 'not_received', NOT_RECEIVED_REASON])

    const lateCopy = await send('trainee', { detail: 'Train hold request', trainId: holdable[3], type: 'TRAIN_HOLD' }, { commandId: lostId })

    assert.deepEqual([lateCopy.body.accepted, lateCopy.body.duplicate, lateCopy.body.error], [false, true, 'not_received'])
    assert.notEqual((await train(holdable[3])).status, 'HOLD', 'the late copy changed nothing')
    assert.equal((await actions('TRAIN_HOLD')).length, 3)

    // Ids are per account: the trainer's settle does not touch the trainee's.
    assert.equal((await settle('trainer', heldId)).error, 'not_received')
    assert.equal((await settle('trainee', heldId)).accepted, true)
  }

  // Two windows of one trainer: window B still shows the last lesson when
  // window A loads a new one. B's Pause and Start are refused and change
  // nothing; B asks what became of them and gets the same refusal.
  {
    const windowB = await server.identityFor('trainer')

    await send('trainer', { type: 'RESET_SCENARIO' }, { sourceId: 'window-a' })
    await load('TRAIN_WITHDRAWAL')

    const before = await server.snapshot()
    const reportsBefore = await reports()
    const pause = await send('trainer', { state: 'PAUSE', type: 'SET_SCENARIO_STATE' }, { commandId: 'b-pause', identity: windowB, sourceId: 'window-b' })
    const startB = await send('trainer', { type: 'START_SCENARIO' }, { commandId: 'b-start', identity: windowB, sourceId: 'window-b' })

    refusedUnchanged(pause.body, STALE_LESSON_REASON, 'stale_lesson')
    refusedUnchanged(startB.body, STALE_LESSON_REASON, 'stale_lesson')

    const after = await server.snapshot()

    assert.equal(after.version, before.version)
    assert.equal(after.session.scenarioMode, 'READY')
    assert.equal(await reports(), reportsBefore)
    assert.equal((await settle('trainer', 'b-start')).reason, STALE_LESSON_REASON)
  }

  // A window offline while the lesson changes, then back: the command it
  // could not send is settled as never received; its late copy and anything
  // it sends for the old lesson change nothing.
  {
    await start()

    const offline = await server.identityFor('trainee')
    const target = holdable[3]

    await send('trainer', { type: 'RESET_SCENARIO' })
    await load('TRAIN_LAUNCH')
    await start()

    const before = await server.snapshot()
    const ownerBefore = await owner()
    const reportsBefore = await reports()
    const lost = await settle('trainee', 'offline-hold')

    assert.equal(lost.error, 'not_received')

    const lateCopy = await send('trainee', { detail: 'Train hold request', trainId: target, type: 'TRAIN_HOLD' }, { commandId: 'offline-hold', identity: offline })
    const fresh = await send('trainee', { detail: 'Train hold request', trainId: target, type: 'TRAIN_HOLD' }, { identity: offline })

    assert.equal(lateCopy.body.accepted, false)
    refusedUnchanged(fresh.body, STALE_LESSON_REASON, 'stale_lesson')
    assert.notEqual((await train(target)).status, 'HOLD')
    assert.equal(await owner(), ownerBefore)
    assert.equal(await reports(), reportsBefore)
    assert.equal((await state()).sessionMeta.startedAt, before.session.sessionMeta.startedAt)
  }

  // The answers outlive a server restart: a window that asks afterwards gets
  // the same answer, and a late copy is still refused.
  {
    await stopBackend(server.backend)
    server = await startBackend(dataDir)

    assert.equal((await settle('trainee', heldId)).accepted, true)
    assert.equal((await settle('trainee', 'hold-lost')).error, 'not_received')
    assert.equal((await send('trainee', { detail: 'Train hold request', trainId: holdable[0], type: 'TRAIN_HOLD' }, { commandId: heldId })).body.duplicate, true)
  }

  assert.equal(server.stderr(), '')
} finally {
  await stopBackend(server.backend)
  await rm(dataDir, { force: true, recursive: true })
}
