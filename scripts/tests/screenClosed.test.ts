import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { startBackend, stopBackend, TEST_PASSWORD, testTrainee } from './support/backend'

// A window that closes or leaves its monitor page says so (OCC-08): since the
// windows of one browser share an event stream (OCC-20), its own stream
// closing no longer tells the server. It shows as closed at once and frees
// the trains if it ran them. A shared stream closing for good (the browser
// closed or crashed) closes the windows that named it, and no others.

const dataDir = await mkdtemp(path.join(tmpdir(), 'occ-screen-closed-'))
const server = await startBackend(dataDir)

try {
  const snapshot = async () => (await server.snapshot()).session
  // A Line Map names the lesson and run it shows (runWindows.ts).
  const lineMap = async (sourceId: string) => ({ label: 'Monitor 02 - Line Map', role: 'LINE_MAP', route: '/screen/line-map', sourceId, wantsSimulation: true, ...(await server.identityFor('trainee')) })

  assert.equal((await server.command(testTrainee, { code: (await snapshot()).sessionMeta.code, type: 'TRAINEE_JOIN' })).body.accepted, true)
  await server.post('/api/session/screens', await lineMap('trainee-window'), 'trainee')
  await server.post('/api/session/screens', { label: 'Monitor 01 - Alarms', role: 'ALARM', route: '/screen/alarms', sourceId: 'trainee-alarms' }, 'trainee')
  assert.equal((await snapshot()).sessionMeta.simulationOwner?.sourceId, 'trainee-window')
  assert.equal((await snapshot()).sessionMeta.screens.LINE_MAP?.status, 'ONLINE')

  // A shared stream opening and closing changes no window.
  const controller = new AbortController()
  const stream = await fetch(`${server.baseUrl}/api/session/events?sourceId=shared-stream&token=${server.tokens.trainee}`, { signal: controller.signal })

  await stream.body!.getReader().read()
  controller.abort()
  await new Promise((resolve) => setTimeout(resolve, 200))
  assert.equal((await snapshot()).sessionMeta.simulationOwner?.sourceId, 'trainee-window')
  assert.equal((await snapshot()).sessionMeta.screens.LINE_MAP?.status, 'ONLINE')

  // The Line Map closes: closed at once, trains freed; Alarms stays open.
  const closed = await server.post('/api/session/screens/closed', { sourceId: 'trainee-window' }, 'trainee')

  assert.equal(closed.status, 200)

  const after = await snapshot()

  assert.equal(after.sessionMeta.screens.LINE_MAP?.status, 'OFFLINE')
  assert.equal(after.sessionMeta.screens.ALARM?.status, 'ONLINE')
  assert.equal(after.sessionMeta.simulationOwner, undefined)

  // A request still on its way from the closed window does not take the trains back.
  const late = await server.post('/api/session/commands', {
    command: { patch: { trains: [{ id: '317', x: 123 }] }, type: 'SIM_UPDATE' },
    commandId: 'late-sim-update',
    ...(await server.identityFor('trainee')),
    sourceId: 'trainee-window',
  }, 'trainee')

  assert.equal((await late.json() as { accepted: boolean }).accepted, false)
  assert.equal((await (await server.post('/api/session/simulation', { label: 'Monitor 02 - Line Map', sourceId: 'trainee-window', ...(await server.identityFor('trainee')) }, 'trainee')).json() as { owner: boolean }).owner, false)
  assert.equal((await snapshot()).sessionMeta.simulationOwner, undefined)

  // Back again: the next heartbeat shows it open and it runs the trains.
  await server.post('/api/session/screens', await lineMap('trainee-window-2'), 'trainee')
  assert.equal((await snapshot()).sessionMeta.screens.LINE_MAP?.status, 'ONLINE')
  assert.equal((await snapshot()).sessionMeta.simulationOwner?.sourceId, 'trainee-window-2')

  // The whole browser closes: its shared stream's windows close with it.
  const openStream = async (streamId: string) => {
    const streamController = new AbortController()
    const response = await fetch(`${server.baseUrl}/api/session/events?sourceId=${streamId}&token=${server.tokens.trainee}`, { signal: streamController.signal })

    await response.body!.getReader().read()

    return streamController
  }
  const first = await openStream('shared-browser-1')
  const second = await openStream('shared-browser-1')

  await server.post('/api/session/screens', { ...(await lineMap('trainee-window-2')), streamId: 'shared-browser-1' }, 'trainee')
  await server.post('/api/session/screens', { label: 'Monitor 01 - Alarms', role: 'ALARM', route: '/screen/alarms', sourceId: 'trainee-alarms', streamId: 'shared-browser-1' }, 'trainee')

  // One of two connections of the stream closes (a reconnect): nothing closes.
  first.abort()
  await new Promise((resolve) => setTimeout(resolve, 200))
  assert.equal((await snapshot()).sessionMeta.screens.LINE_MAP?.status, 'ONLINE')

  second.abort()

  for (let attempt = 0; attempt < 100 && (await snapshot()).sessionMeta.screens.LINE_MAP?.status !== 'OFFLINE'; attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, 20))
  }

  assert.equal((await snapshot()).sessionMeta.screens.LINE_MAP?.status, 'OFFLINE')
  assert.equal((await snapshot()).sessionMeta.screens.ALARM?.status, 'OFFLINE')
  assert.equal((await snapshot()).sessionMeta.simulationOwner, undefined)
  await server.post('/api/session/screens', await lineMap('trainee-window-2'), 'trainee')

  // Only the account a window reported in as may close it: another trainee
  // or another trainer cannot pause someone's lesson by closing their window.
  const otherAccount = async (username: string, name: string, role: 'trainee' | 'trainer') => {
    assert.equal((await server.post('/api/users', { name, password: TEST_PASSWORD, role, username })).status, 201)

    const login = await fetch(`${server.baseUrl}/api/auth/login`, { body: JSON.stringify({ password: TEST_PASSWORD, username }), headers: { 'content-type': 'application/json' }, method: 'POST' })

    return ((await login.json()) as { token: string }).token
  }
  const closeAs = (token: string, sourceId: string) => fetch(`${server.baseUrl}/api/session/screens/closed`, {
    body: JSON.stringify({ sourceId }),
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    method: 'POST',
  })
  const otherTrainee = await otherAccount('ben.lim', 'Ben Lim', 'trainee')
  const otherTrainer = await otherAccount('sam.koh', 'Sam Koh', 'trainer')

  for (const token of [otherTrainee, otherTrainer, server.tokens.trainer]) {
    const refused = await closeAs(token, 'trainee-window-2')

    assert.equal(refused.status, 403)
    assert.equal(((await refused.json()) as { error: string }).error, 'not_your_window')
    assert.equal((await snapshot()).sessionMeta.screens.LINE_MAP?.status, 'ONLINE')
    assert.equal((await snapshot()).sessionMeta.simulationOwner?.sourceId, 'trainee-window-2')
  }

  // A trainer's own window: the same rule.
  await server.post('/api/session/screens', { label: 'Trainer console', role: 'IOS', route: '/ios/modules', sourceId: 'trainer-console' })
  assert.equal((await closeAs(otherTrainer, 'trainer-console')).status, 403)
  assert.equal(((await (await closeAs(server.tokens.trainer, 'trainer-console')).json()) as { closed: boolean }).closed, true)

  // The owner closes it; a window nobody reported in as closes nothing.
  const own = await closeAs(server.tokens.trainee, 'trainee-window-2')

  assert.equal(own.status, 200)
  assert.equal(((await own.json()) as { closed: boolean }).closed, true)
  assert.equal((await snapshot()).sessionMeta.screens.LINE_MAP?.status, 'OFFLINE')
  assert.equal((await snapshot()).sessionMeta.simulationOwner, undefined)
  assert.equal(((await (await closeAs(otherTrainee, 'no-such-window')).json()) as { closed: boolean }).closed, false)
  await server.post('/api/session/screens', await lineMap('trainee-window-2'), 'trainee')

  // Signed-in only; a missing id changes nothing.
  assert.equal((await fetch(`${server.baseUrl}/api/session/screens/closed`, { body: '{"sourceId":"trainee-window-2"}', headers: { 'content-type': 'application/json' }, method: 'POST' })).status, 401)
  assert.equal((await server.post('/api/session/screens/closed', {}, 'trainee')).status, 200)
  assert.equal((await snapshot()).sessionMeta.simulationOwner?.sourceId, 'trainee-window-2')
  assert.equal(server.stderr(), '')
} finally {
  await stopBackend(server.backend)
  await rm(dataDir, { force: true, recursive: true })
}
