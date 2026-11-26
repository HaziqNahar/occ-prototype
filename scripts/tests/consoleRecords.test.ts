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
import { getEligibleLaunchScenarioTargetOptions } from '../../src/training-scenarios/targetSelection'
import { findTrainingScenarioDefinition, scoreTrainingScenario } from '../../src/trainingScenarios'
import type { OccSessionState } from '../../src/types'
import { startBackend, stopBackend, TEST_PASSWORD, testTrainee } from './support/backend'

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

function load(session: OccSessionState, kind: 'DOOR_FAULT' | 'TRAIN_LAUNCH', incident: string) {
  return apply(session, trainer, {
    duration: '06:00',
    incident: findTrainingScenarioDefinition(kind, incident).incident,
    kind,
    timetableName: session.timetableName,
    trainingMode: 'PRACTICE',
    type: 'LOAD_SCENARIO',
  })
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
  assert.equal(scoreTrainingScenario(refused.session).rejectedActions, 1)
  session = refused.session

  // The trainer's refused Complete: recorded as theirs, not a wrong action, and
  // no notice left on the trainee's screens.
  const noticeBefore = session.scenarioNotice
  const complete = run(session, trainer, { state: 'COMPLETE', type: 'SET_SCENARIO_STATE' })

  assert.equal(complete.accepted, false)
  assert.match(complete.reason ?? '', /^Cannot complete yet\. Open: /)
  assert.deepEqual(complete.session.scenarioNotice, noticeBefore, 'the warning goes to the console only')
  assert.equal(complete.session.evidenceLog[0].actorRole, 'trainer')
  assert.equal(isWrongAction(complete.session.evidenceLog[0]), false)
  assert.equal(scoreTrainingScenario(complete.session).rejectedActions, 1, 'still one wrong action')

  // The report lists only the trainee's refusal, matching the count.
  const summary = buildScenarioReport(complete.session).archiveSummary

  assert.deepEqual(summary.refusals, ['Route NOWHERE cannot be commanded from S655.'])
  assert.equal(summary.rejectedActions, 1)

  // Nothing is recorded outside a run, or for screen plumbing.
  const idle = withTrainee()

  assert.equal(run(idle, trainee, wrongRoute).session, idle)
  assert.equal(run(session, otherTrainee, { traineeId: 'alex.tan', type: 'TRAINEE_LEAVE' }).session, session)
}

// 2. The trainer's Assign train chooses the launch train and completes only the
// trainer's own (unweighted) step; the trainee's own steps still earn points.
{
  const loaded = load(withTrainee(), 'TRAIN_LAUNCH', 'Train launch')
  const assigned = apply(loaded, trainer, { trainId: '306', type: 'ASSIGN_LAUNCH_TRAIN' })
  const taskDone = (session: OccSessionState, taskId: string) => scoreTrainingScenario(session).taskResults.find((task) => task.id === taskId)!.complete

  assert.equal(assigned.activeScenario.targetTrainId, '306')
  assert.equal(assigned.scenarioTasks.selectTrain, false, 'selectTrain flag')
  assert.equal(taskDone(assigned, 'assign-launch-train'), true, 'the trainer\'s step')
  assert.equal(taskDone(assigned, 'launch-open-inspector'), false, 'no points for the trainee')
  assert.equal(scoreTrainingScenario(assigned).score, scoreTrainingScenario(loaded).score)

  const selected = apply(assigned, trainee, { page: 'information', trainId: '306', type: 'SELECT_TRAIN', view: 'inspector' })

  assert.equal(taskDone(selected, 'launch-open-inspector'), true)
  assert.equal(selected.activeScenario.targetTrainId, '306')

  // A refused assignment (another train once the route is set) leaves the
  // trainee's screens alone: the reason goes back to the console only.
  let routed = apply(selected, trainee, { command: 'MAINLINE SERVICE', trainId: '306', type: 'TRAIN_READINESS' })

  routed = apply(routed, trainee, { routeLabel: 'Route R655_617', set: true, signalLabel: 'S655', type: 'SIGNAL_ROUTE' })

  const otherTrainId = getEligibleLaunchScenarioTargetOptions(routed).find((option) => option.trainId !== '306')!.trainId
  const refused = run(routed, trainer, { trainId: otherTrainId, type: 'ASSIGN_LAUNCH_TRAIN' })

  assert.equal(refused.accepted, false, 'refused assign')
  assert.equal(refused.reason, 'Launch target is already active. Reset the scenario before changing trains.')
  assert.deepEqual(refused.session.scenarioNotice, routed.scenarioNotice)
  assert.equal(refused.session.activeScenario.targetTrainId, '306')
  assert.equal(scoreTrainingScenario(refused.session).rejectedActions, scoreTrainingScenario(routed).rejectedActions, 'not a wrong action')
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

  // A wrong action that changes nothing else is still in the server's session.
  const refused = await server.command({ ...testTrainee }, wrongRoute)

  assert.equal(refused.body.accepted, false)

  const live = await snapshot()

  assert.equal(live.evidenceLog[0].result, 'rejected')
  assert.equal(live.evidenceLog[0].actor, testTrainee.name)
  assert.equal(scoreTrainingScenario(live).rejectedActions, 1)

  // Stop: the run is kept, and its id is the one the console links to.
  const runId = getRunId(getSessionId(live), live.sessionMeta.startedAt)

  assert.equal((await server.command(trainer, { type: 'RESET_SCENARIO' })).body.accepted, true)

  const runs = (await api('/api/history', trainerToken)).body.runs as RunSummary[]

  assert.deepEqual(runs.map((item) => [item.id, item.completed]), [[runId, false]])
  assert.deepEqual(runs[0].refusals, ['Route NOWHERE cannot be commanded from S655.'])
  assert.equal(runs[0].rejectedActions, 1)

  // Trainer notes on the stopped run; trainees cannot write them.
  const notesPath = `/api/history/${encodeURIComponent(runId)}/notes`

  assert.equal((await api(notesPath, trainerToken, { notes: 'Check the route before setting it.' })).status, 200)
  assert.equal((await api(notesPath, alex, { notes: 'x' })).status, 403)
  assert.equal((await api('/api/history/unknown%23run/notes', trainerToken, { notes: 'x' })).status, 404)

  const detail = (await api(`/api/history/${encodeURIComponent(runId)}`, trainerToken)).body.run as RunDetail

  assert.equal(detail.notes, 'Check the route before setting it.')
  assert.equal(detail.score, runs[0].score, 'the score stays the server\'s')
  assert.equal(server.stderr(), '')
} finally {
  await stopBackend(server.backend)
  await rm(dataDir, { force: true, recursive: true })
}
