import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { formatDateTime, formatDuration, getRunId, toClockTime, toRunSummary } from '../../src/history'
import type { RunDetail, RunSummary } from '../../src/history'
import { isWrongAction } from '../../src/scenario'
import { buildScenarioReport } from '../../src/scenarioReport'
import { applySessionCommand } from '../../src/session-commands/applySessionCommand'
import type { SessionSnapshotMessage } from '../../src/session-commands/protocol'
import type { SessionActor, SessionCommand } from '../../src/session-commands/types'
import { getSessionId } from '../../src/sessionCode'
import { createInitialSession } from '../../src/sessionState'
import { checkRunGuard, NOT_STARTED_TRAINEE_REASON } from '../../src/session-commands/runGuards'
import { findTrainingScenarioDefinition, scoreTrainingScenario } from '../../src/trainingScenarios'
import type { OccSessionState } from '../../src/types'
import { startBackend, stopBackend, TEST_PASSWORD, testTrainee } from './support/backend'
import { hms, startRun, tickTo } from './support/lesson'
import { setLineMapLostChecksForTests } from '../../src/session-commands/lineMapLost'
import { setWrongCommandChecksForTests } from '../../src/training-scenarios/wrongCommand'

// This test runs a lesson's commands in any order: the wrong-command rule is off.
setWrongCommandChecksForTests(false)
setLineMapLostChecksForTests(false)

// The trainer console and the run records (UAT fixes, wave 1): wrong actions,
// the launch train, one trainee per exercise, the refused Complete, and notes
// on a stopped run.

const trainer: SessionActor = { name: 'Trainer', role: 'trainer' }
const trainee: SessionActor = { id: 'alex.tan', name: 'Alex Tan', role: 'trainee' }
const otherTrainee: SessionActor = { id: 'bea.ong', name: 'Bea Ong', role: 'trainee' }

function run(session: OccSessionState, actor: SessionActor, command: SessionCommand) {
  return applySessionCommand(session, command, { actor })
}

function apply(session: OccSessionState, actor: SessionActor, command: SessionCommand) {
  const result = run(session, actor, command)

  assert.equal(result.accepted, true, `${command.type}: ${result.reason}`)
  return result.session
}

function loadOnly(session: OccSessionState, kind: 'DOOR_FAULT' | 'TRAIN_LAUNCH', incident: string) {
  return apply(session, trainer, {
    duration: '06:00',
    incident: findTrainingScenarioDefinition(kind, incident).incident,
    kind,
    timetableName: session.timetableName,
    trainingMode: 'PRACTICE',
    type: 'LOAD_SCENARIO',
  })
}

// Load, then the trainer's Start.
function load(session: OccSessionState, kind: 'DOOR_FAULT' | 'TRAIN_LAUNCH', incident: string) {
  return startRun(loadOnly(session, kind, incident))
}

function withTrainee(session = createInitialSession()) {
  return apply(session, trainee, { code: session.sessionMeta.code, type: 'TRAINEE_JOIN' })
}

const wrongRoute: SessionCommand = { routeLabel: 'Route NOWHERE', set: true, signalLabel: 'S655', type: 'SIGNAL_ROUTE' }

// 1. A refused command, even one that changes nothing else, is a wrong action
// with who did it and why; the trainer's own refusals are kept apart.
{
  let session = load(withTrainee(), 'DOOR_FAULT', 'Door fault')
  const refused = run(session, trainee, wrongRoute)

  assert.equal(refused.accepted, false, 'refused')
  assert.notEqual(refused.session, session, 'the refusal is recorded')

  const row = refused.session.evidenceLog[0]

  assert.equal(row.result, 'rejected')
  assert.equal(row.actor, 'Alex Tan')
  assert.equal(row.actorRole, 'trainee')
  assert.equal(row.detail, 'Route NOWHERE cannot be commanded from S655.')
  assert.deepEqual(refused.session.runLedger.refusals, ['Route NOWHERE cannot be commanded from S655.'])
  session = refused.session

  // The trainer's Complete with steps still open: the run ends, the open
  // steps are Not done and the result is Stopped. It is
  // the trainer's, on the Live feed, and not a wrong action.
  const complete = run(session, trainer, { state: 'COMPLETE', type: 'SET_SCENARIO_STATE' })

  assert.equal(complete.accepted, true)
  assert.equal(complete.session.scenarioMode, 'COMPLETE')
  assert.equal(complete.session.runLedger.outcome?.result, 'STOPPED')
  assert.ok((complete.session.runLedger.outcome?.openStepIds.length ?? 0) > 0, 'open steps recorded')
  assert.equal(complete.session.evidenceLog[0].kind, 'run-control')
  assert.equal(scoreTrainingScenario(complete.session).result, 'STOPPED')
  assert.equal(complete.session.evidenceLog[0].actorRole, 'trainer')
  assert.equal(isWrongAction(complete.session.evidenceLog[0]), false)
  assert.equal(complete.session.runLedger.refusals.length, 1, 'still one refusal in the record')

  // The report lists only the trainee's refusal, matching the count.
  const summary = buildScenarioReport(complete.session).archiveSummary

  assert.deepEqual(summary.refusals, ['Route NOWHERE cannot be commanded from S655.'])

  // Nothing is recorded outside a run, or for screen plumbing.
  const idle = withTrainee()

  assert.equal(run(idle, trainee, wrongRoute).session, idle)
  assert.equal(run(session, otherTrainee, { traineeId: 'alex.tan', type: 'TRAINEE_LEAVE' }).session, session)
}

// 2. The launch lesson: before Start the trainee's commands wait for the
// trainer; once 313 is at RT1 the trainee's own steps count.
{
  const loaded = loadOnly(withTrainee(), 'TRAIN_LAUNCH', 'AM peak')
  const openInspector: SessionCommand = { page: 'information', trainId: '313', type: 'SELECT_TRAIN', view: 'inspector' }
  const taskDone = (session: OccSessionState, taskId: string) => scoreTrainingScenario(session).taskResults.find((task) => task.id === taskId)!.complete
  assert.equal(checkRunGuard(loaded, openInspector, trainee), NOT_STARTED_TRAINEE_REASON, 'not started')

  const atRt1 = tickTo(startRun(loaded), hms(7, 1))
  const selected = apply(atRt1, trainee, openInspector)

  assert.equal(taskDone(atRt1, 'launch-open-inspector-313'), false)
  assert.equal(taskDone(selected, 'launch-open-inspector-313'), true)
  assert.equal(selected.activeScenario.targetTrainId, '313')
}

// 3. One trainee per exercise; the one in it can join again.
{
  const session = withTrainee()
  const second = run(session, otherTrainee, { code: session.sessionMeta.code, type: 'TRAINEE_JOIN' })

  assert.equal(second.accepted, false)
  assert.equal(second.reason, 'Exercise 1 already has a trainee (Alex Tan). Remove them first.')
  assert.equal(second.session, session)
  assert.equal(run(session, trainer, { name: 'Bea Ong', traineeId: 'bea.ong', type: 'ASSIGN_TRAINEE' }).accepted, false)
  assert.deepEqual(apply(session, trainee, { code: session.sessionMeta.code, type: 'TRAINEE_JOIN' }).trainees.map((item) => item.email), ['alex.tan'])
}

// Formats: DD/MM/YYYY HH:MM, HH:MM and mm:ss everywhere.
{
  assert.equal(formatDateTime(new Date(2026, 10, 30, 9, 5).toISOString()), '30/11/2026 09:05')
  assert.equal(formatDateTime(undefined), '—')
  assert.equal(toClockTime('14:03:27'), '14:03')
  assert.equal(toClockTime('02:03:27 PM'), '14:03')
  assert.equal(toClockTime('12:10:00 am'), '00:10')
  assert.equal(formatDuration(185), '03:05')
  assert.equal(formatDuration(3725), '1:02:05')
  assert.equal(toRunSummary({ id: 'x', notes: '', summary: { durationLabel: '3m 05s', durationSeconds: 185 } }).durationLabel, '03:05')
}

// Server: the refusal reaches every screen, and a stopped run takes notes in History.
const dataDir = await mkdtemp(path.join(tmpdir(), 'occ-console-records-'))
const server = await startBackend(dataDir)

try {
  const api = async (pathName: string, token: string, body?: unknown) => {
    const response = await fetch(`${server.baseUrl}${pathName}`, {
      ...(body === undefined ? {} : { body: JSON.stringify(body), method: 'POST' }),
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    })

    return { body: await response.json() as Record<string, unknown>, status: response.status }
  }
  const trainerToken = server.tokens.trainer
  const alex = server.tokens.trainee
  const snapshot = async () => ((await api('/api/session', trainerToken)).body as unknown as SessionSnapshotMessage).session

  await api('/api/users', trainerToken, { name: 'Bea Ong', password: TEST_PASSWORD, role: 'trainee', username: 'bea.ong' })
  assert.equal((await api('/api/class/join', alex, { code: (await snapshot()).sessionMeta.code })).body.accepted, true)
  assert.equal((await server.command(trainer, {
    duration: '06:00',
    incident: 'Door fault',
    kind: 'DOOR_FAULT',
    timetableName: (await snapshot()).timetableName,
    trainingMode: 'PRACTICE',
    type: 'LOAD_SCENARIO',
  })).body.accepted, true)
  assert.equal((await server.command(trainer, { type: 'START_SCENARIO' })).body.accepted, true)

  // A wrong action that changes nothing else is still in the server's session.
  const refused = await server.command({ ...testTrainee }, wrongRoute)

  assert.equal(refused.body.accepted, false)

  const live = await snapshot()

  assert.equal(live.evidenceLog[0].result, 'rejected')
  assert.equal(live.evidenceLog[0].actor, testTrainee.name)
  assert.deepEqual(live.runLedger.refusals, ['Route NOWHERE cannot be commanded from S655.'])

  // Stop: the run is kept, and its id is the one the console links to.
  const runId = getRunId(getSessionId(live), live.sessionMeta.startedAt)

  assert.equal((await server.command(trainer, { type: 'RESET_SCENARIO' })).body.accepted, true)

  const runs = (await api('/api/history', trainerToken)).body.runs as RunSummary[]

  assert.deepEqual(runs.map((item) => [item.id, item.completed]), [[runId, false]])
  assert.deepEqual(runs[0].refusals, ['Route NOWHERE cannot be commanded from S655.'])
  assert.equal(runs[0].result, 'STOPPED')

  // Trainer notes on the stopped run; trainees cannot write them.
  const notesPath = `/api/history/${encodeURIComponent(runId)}/notes`

  assert.equal((await api(notesPath, trainerToken, { notes: 'Check the route before setting it.', version: runs[0].notesVersion })).status, 200)
  assert.equal((await api(notesPath, alex, { notes: 'x', version: 1 })).status, 403)
  assert.equal((await api('/api/history/unknown%23run/notes', trainerToken, { notes: 'x', version: 0 })).status, 404)

  const detail = (await api(`/api/history/${encodeURIComponent(runId)}`, trainerToken)).body.run as RunDetail

  assert.equal(detail.notes, 'Check the route before setting it.')
  assert.equal(detail.result, runs[0].result, 'the result stays the server\'s')
  assert.equal(server.stderr(), '')
} finally {
  await stopBackend(server.backend)
  await rm(dataDir, { force: true, recursive: true })
}

setWrongCommandChecksForTests(true)
setLineMapLostChecksForTests(true)
