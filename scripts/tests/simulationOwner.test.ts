import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import type { SessionCommandResponse } from '../../src/session-commands/protocol'
import {
  isTraineeLineMapLost,
  shouldOwnSimulation,
  SIMULATION_OWNER_STALE_MS,
} from '../../src/session-commands/simulationOwner'
import type { SimPatch } from '../../src/session-commands/types'
import { createInitialSession } from '../../src/sessionState'
import type { OccSessionState, SimulationOwner } from '../../src/types'
import { startBackend, stopBackend, testTrainee } from './support/backend'

// One Line Map window per session runs the timetable traffic (design D.5).
// The server chooses: during a run with a trainee, the trainee's own Line Map;
// otherwise a free one, first come. There is no take-over button.

// The owner rule on its own.
{
  const now = Date.UTC(2026, 11, 11, 1, 0)
  const ownerAt = (sourceId: string, lastSeenMs: number, person: Partial<SimulationOwner> = {}): SimulationOwner => ({
    label: 'Monitor 02 - Line Map',
    lastSeenAt: new Date(lastSeenMs).toISOString(),
    since: new Date(lastSeenMs).toISOString(),
    sourceId,
    ...person,
  })
  const withOwner = (session: OccSessionState, owner?: SimulationOwner): OccSessionState => ({
    ...session,
    sessionMeta: { ...session.sessionMeta, simulationOwner: owner },
  })
  const base = createInitialSession()
  const withTrainee: OccSessionState = {
    ...base,
    scenarioMode: 'RUNNING',
    trainees: [{ email: 'alex.tan', joinedAt: '09:00', name: 'Alex Tan' } as OccSessionState['trainees'][number]],
  }
  const trainer = { label: 'Line Map', sourceId: 'trainer-window', userId: 'trainer', userRole: 'trainer' as const }
  const trainee = { label: 'Line Map', sourceId: 'trainee-window', userId: 'alex.tan', userRole: 'trainee' as const }
  const otherTrainee = { label: 'Line Map', sourceId: 'bea-window', userId: 'bea.ong', userRole: 'trainee' as const }

  assert.equal(shouldOwnSimulation(withOwner(base), trainer, now), true, 'a free simulation is taken')
  assert.equal(shouldOwnSimulation(withOwner(base, ownerAt('a', now)), trainer, now), false, 'a fresh owner keeps it')
  assert.equal(shouldOwnSimulation(withOwner(base, ownerAt('a', now - SIMULATION_OWNER_STALE_MS - 1)), trainer, now), true, 'a silent owner loses it')
  assert.equal(shouldOwnSimulation(withOwner(withTrainee, ownerAt('trainer-window', now, { userId: 'trainer', userRole: 'trainer' })), trainee, now), true, 'the exercise\'s trainee wins')
  assert.equal(shouldOwnSimulation(withOwner(withTrainee, ownerAt('trainee-window', now, { userId: 'alex.tan', userRole: 'trainee' })), trainer, now), false)
  assert.equal(shouldOwnSimulation(withOwner(withTrainee, ownerAt('trainer-window', now, { userId: 'trainer', userRole: 'trainer' })), otherTrainee, now), false, 'another exercise\'s trainee does not')

  // "Line Map lost": a run with a trainee and no fresh Line Map of theirs.
  const traineeOwner = ownerAt('trainee-window', now, { userId: 'alex.tan', userRole: 'trainee' })

  assert.equal(isTraineeLineMapLost(withOwner(withTrainee, traineeOwner), now), false)
  assert.equal(isTraineeLineMapLost(withOwner(withTrainee, traineeOwner), now + SIMULATION_OWNER_STALE_MS + 1), true, 'fell silent')
  assert.equal(isTraineeLineMapLost(withOwner(withTrainee), now), true, 'none open')
  assert.equal(isTraineeLineMapLost(withOwner(withTrainee, ownerAt('trainer-window', now, { userRole: 'trainer' })), now), true, 'only the trainer\'s')
  assert.equal(isTraineeLineMapLost(withOwner({ ...withTrainee, scenarioMode: 'READY' }), now), false, 'not before Start')
  assert.equal(isTraineeLineMapLost(withOwner({ ...withTrainee, trainees: [] }), now), false, 'no trainee')
}

// Through the server.
const dataDir = await mkdtemp(path.join(tmpdir(), 'occ-simulation-owner-'))
const server = await startBackend(dataDir)

try {
  const move = async (sourceId: string, x: number, role: 'trainer' | 'trainee' = 'trainer') => {
    const patch: SimPatch = { trains: [{ id: '317', x }] }
    const response = await server.post('/api/session/commands', {
      command: { patch, type: 'SIM_UPDATE' },
      commandId: `${sourceId}-${x}`,
      ...(await server.identityFor(role)),
      sourceId,
    }, role)

    return await response.json() as SessionCommandResponse
  }
  const trainX = async () => (await server.snapshot()).session.trains.find((train) => train.id === '317')?.x
  const owner = async () => (await server.snapshot()).session.sessionMeta.simulationOwner?.sourceId
  // A Line Map names the lesson and run it shows (runWindows.ts).
  const lineMap = async (sourceId: string, role: 'trainer' | 'trainee' = 'trainer') => ({
    label: 'Monitor 02 - Line Map',
    role: 'LINE_MAP',
    route: '/screen/line-map',
    sourceId,
    wantsSimulation: true,
    ...(await server.identityFor(role)),
  })
  const claim = async (sourceId: string, role: 'trainer' | 'trainee' = 'trainer') => (
    await (await server.post('/api/session/simulation', { label: 'Monitor 02 - Line Map', sourceId, ...(await server.identityFor(role)) }, role)).json()
  ) as { owner: boolean }

  // The first Line Map to report in takes it.
  await server.post('/api/session/screens', await lineMap('window-a'))
  await server.post('/api/session/screens', await lineMap('window-b'))
  assert.equal(await owner(), 'window-a')

  // The other window's train movement is refused and changes nothing.
  const refused = await move('window-b', 111)

  assert.equal(refused.accepted, false)
  assert.equal(refused.update, null)
  assert.notEqual(await trainX(), 111)

  assert.equal((await move('window-a', 222)).accepted, true)
  assert.equal(await trainX(), 222)

  // No take-over: a claim while the owner is active fails, whatever it asks.
  assert.equal((await claim('window-b')).owner, false)
  assert.equal((await (await server.post('/api/session/simulation', { label: 'x', sourceId: 'window-b', takeover: true, ...(await server.identityFor('trainer')) })).json() as { owner: boolean }).owner, false)
  assert.equal(await owner(), 'window-a')

  // The exercise's trainee joins: their own Line Map runs the traffic.
  assert.equal((await server.command(testTrainee, { code: (await server.snapshot()).session.sessionMeta.code, type: 'TRAINEE_JOIN' })).body.accepted, true)
  await server.post('/api/session/screens', await lineMap('trainee-window', 'trainee'), 'trainee')
  assert.equal(await owner(), 'trainee-window')
  assert.equal((await claim('window-a')).owner, false, 'the trainer\'s window cannot take it back')
  assert.equal((await move('window-a', 333)).accepted, false)

  // Closing the owner's live stream frees it at once.
  const controller = new AbortController()
  const stream = await fetch(`${server.baseUrl}/api/session/events?sourceId=trainee-window&token=${server.tokens.trainee}`, { signal: controller.signal })

  await stream.body!.getReader().read()
  controller.abort()

  for (let attempt = 0; attempt < 100 && await owner(); attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, 20))
  }

  assert.equal(await owner(), undefined)
  assert.equal((await move('window-a', 444)).accepted, true, 'a window takes a free simulation by moving trains')
  assert.equal(await owner(), 'window-a')

  const log = await server.getJson<{ actions: Array<{ kind: string }> }>('/api/session/actions')

  assert.deepEqual(
    log.actions.map((entry) => entry.kind).filter((kind) => kind.startsWith('simulation.')),
    ['simulation.owner', 'simulation.owner', 'simulation.released', 'simulation.owner'],
  )
  assert.equal(server.stderr(), '')
} finally {
  await stopBackend(server.backend)
  await rm(dataDir, { force: true, recursive: true })
}
