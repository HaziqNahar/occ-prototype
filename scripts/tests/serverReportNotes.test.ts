import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { getRunId } from '../../src/history'
import type { RunDetail, RunSummary } from '../../src/history'
import type { RunNotesRecord } from '../../src/reportNotes'
import type { SessionSnapshotMessage } from '../../src/session-commands/protocol'
import type { SessionCommand } from '../../src/session-commands/types'
import { getSessionId } from '../../src/sessionCode'
import type { OccSessionState } from '../../src/types'
import { commandTags, startBackend, stopBackend, TEST_PASSWORD } from './support/backend'

// R3 / OCC-02 / OCC-06: one rule for every write of a run's notes, from the
// Report (POST /api/reports) and History (POST /api/history/:run/notes)
// alike. A write names the run and the version it was made over: missing, it
// is refused (428); stale, it is refused (409) with the record as it stands
// and nothing written. Sign-off is its own request, only on an ended run, and
// signs that exact version; an edit after it leaves the signed words and the
// signer on record, and a new sign-off is needed. Notes on a run still going
// are a draft (not in History). A command sent for an ended run is refused.
const dataDir = await mkdtemp(path.join(tmpdir(), 'occ-report-notes-'))
const server = await startBackend(dataDir)

try {
  const trainer = server.tokens.trainer
  const alex = server.tokens.trainee
  const api = async (pathName: string, token: string, body?: unknown) => {
    const response = await fetch(`${server.baseUrl}${pathName}`, {
      ...(body === undefined ? {} : { body: JSON.stringify(body), method: 'POST' }),
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    })

    return { body: await response.json() as Record<string, unknown>, status: response.status }
  }
  const snapshot = async () => ((await api('/api/session', trainer)).body as unknown as SessionSnapshotMessage).session
  // A window's command, tagged with the lesson and run it shows (or the run named).
  const send = async (token: string, command: SessionCommand, runId?: string) => api('/api/session/commands', token, { command, ...(await commandTags(server.baseUrl, token)), ...(runId ? { runId } : {}), sourceId: 'notes-test' })
  const command = async (token: string, sessionCommand: SessionCommand) => {
    const result = await send(token, sessionCommand)

    assert.equal(result.body.accepted, true, `${sessionCommand.type}: ${String(result.body.reason)}`)
  }
  const runIdOf = (session: OccSessionState) => getRunId(getSessionId(session), session.sessionMeta.startedAt)
  const notesOf = async (runId: string, token = trainer) => (await api(`/api/reports/notes?run=${encodeURIComponent(runId)}`, token)).body as unknown as RunNotesRecord
  // The Report's write path and History's.
  const save = (runId: string, notes: string, version: number, { signOff = false, token = trainer } = {}) => api('/api/reports', token, { notes, runId, signOff, version })
  const saveInHistory = (runId: string, notes: string, version: number | undefined, { signOff = false, token = trainer } = {}) => (
    api(`/api/history/${encodeURIComponent(runId)}/notes`, token, { notes, signOff, ...(version === undefined ? {} : { version }) })
  )
  const recordOf = (result: { body: Record<string, unknown> }) => result.body.record as RunNotesRecord
  const history = async () => (await api('/api/history', trainer)).body.runs as RunSummary[]
  const load = async (kind: 'TRAIN_WITHDRAWAL' | 'TRAIN_LAUNCH') => {
    await command(trainer, {
      duration: '06:00',
      incident: 'AM peak',
      kind,
      timetableName: 'NEL_OTES_Weekday_03',
      trainingMode: 'PRACTICE',
      type: 'LOAD_SCENARIO',
    })
  }

  // A second trainer, to sign as someone else.
  assert.equal((await api('/api/users', trainer, { name: 'Second Trainer', password: TEST_PASSWORD, role: 'trainer', username: 'trainer.two' })).status, 201)

  const second = ((await api('/api/auth/login', '', { password: TEST_PASSWORD, username: 'trainer.two' })).body as { token: string }).token

  assert.equal((await api('/api/class/join', alex, { code: (await snapshot()).sessionMeta.code })).body.accepted, true)

  // Loaded, not started: no run to write notes on yet (R4: the editor waits).
  await load('TRAIN_WITHDRAWAL')

  const ready = await snapshot()
  const notStarted = await save(runIdOf(ready), 'Too early', 0)

  assert.equal(notStarted.status, 409)
  assert.equal(notStarted.body.error, 'no_run')

  // Run 1 (Withdrawal) started.
  await command(trainer, { type: 'START_SCENARIO' })

  const run1 = runIdOf(await snapshot())

  assert.ok(!run1.endsWith('#not-started'))
  assert.deepEqual(await notesOf(run1), { draft: true, exists: false, notes: '', revisions: [], runId: run1, signed: null, status: 'unsigned', version: 0 })

  // Every write names its run and version: one without is refused, nothing written.
  assert.equal((await api('/api/reports', trainer, { notes: 'No version', runId: run1 })).status, 428)
  assert.equal((await api('/api/reports', trainer, { notes: 'No run', version: 0 })).status, 428)
  assert.equal((await notesOf(run1)).exists, false)

  // A draft while it runs: kept with the run, not in History, not signed.
  const draft = await save(run1, 'Watch 336 at PGC', 0)

  assert.equal(draft.status, 201)
  assert.equal(recordOf(draft).version, 1)
  assert.equal(recordOf(draft).draft, true)
  assert.equal(recordOf(draft).status, 'unsigned')
  assert.equal(recordOf(draft).savedBy, 'Trainer')
  assert.equal((await history()).length, 0, 'no premature STOPPED record in History')

  // Sign-off waits for the end of the run.
  const early = await save(run1, 'Watch 336 at PGC', 1, { signOff: true })

  assert.equal(early.status, 409)
  assert.equal(early.body.error, 'not_ended')
  assert.equal((await notesOf(run1)).version, 1)

  await command(trainer, { state: 'COMPLETE', type: 'SET_SCENARIO_STATE' })

  // Ended: in History once, with the draft notes, not signed. Saving is not signing.
  const ended = await history()

  assert.equal(ended.length, 1)
  assert.equal(ended[0].id, run1)
  assert.equal(ended[0].notes, 'Watch 336 at PGC')
  assert.equal(ended[0].notesStatus, 'unsigned')
  assert.equal((await notesOf(run1)).draft, false)

  const saved = await save(run1, 'Review 336 first run only', 1)

  assert.equal(saved.status, 201)
  assert.equal(recordOf(saved).version, 2)
  assert.equal(recordOf(saved).signed, null, 'Save does not sign off')

  // The same words again are no write.
  assert.equal(recordOf(await save(run1, 'Review 336 first run only', 2)).version, 2)

  // A History panel opened now holds version 2.
  const historyVersion = (await notesOf(run1)).version

  // Sign off: its own request, signing exactly these words at version 3, by the signed-in trainer.
  const signed = await save(run1, 'Review 336 first run only', 2, { signOff: true })
  const signedRecord = recordOf(signed)

  assert.equal(signed.status, 201)
  assert.equal(signedRecord.version, 3)
  assert.equal(signedRecord.status, 'signed')
  assert.deepEqual({ ...signedRecord.signed, at: undefined }, { at: undefined, by: 'Trainer', byId: 'trainer', notes: 'Review 336 first run only', version: 3 })

  // Signing again with nothing changed is no write.
  assert.equal(recordOf(await save(run1, 'Review 336 first run only', 3, { signOff: true })).version, 3)

  // The stale History panel (wave8-check history): refused with 409 and the
  // record as it stands; nothing written, the signature untouched.
  const stale = await saveInHistory(run1, 'stale from history', historyVersion)
  const staleCurrent = stale.body.current as RunNotesRecord

  assert.equal(stale.status, 409)
  assert.equal(stale.body.error, 'stale_version')
  assert.equal(staleCurrent.version, 3)
  assert.equal(staleCurrent.notes, 'Review 336 first run only')
  assert.equal((await notesOf(run1)).notes, 'Review 336 first run only')
  assert.equal((await notesOf(run1)).status, 'signed')

  // History's path needs the version too.
  assert.equal((await saveInHistory(run1, 'No version', undefined)).status, 428)

  // An edit after sign-off (in History, at the current version): the record
  // reads "changed after sign-off"; the signed words and signer stay on record.
  const amended = await saveInHistory(run1, 'Review 336 first run only. Brief again.', 3)

  assert.equal(amended.status, 200)
  assert.equal(recordOf(amended).version, 4)
  assert.equal(recordOf(amended).status, 'amended')
  assert.equal(recordOf(amended).signed?.notes, 'Review 336 first run only')
  assert.equal(recordOf(amended).signed?.version, 3)
  assert.equal((amended.body.run as RunSummary).notesStatus, 'amended')

  // Another trainer renews the sign-off, from History, on the amended words.
  const renewed = await saveInHistory(run1, 'Review 336 first run only. Brief again.', 4, { signOff: true, token: second })

  assert.equal(recordOf(renewed).status, 'signed')
  assert.equal(recordOf(renewed).signed?.by, 'Second Trainer')
  assert.equal(recordOf(renewed).signed?.version, 5)
  // Every version is on record, with who wrote or signed it.
  assert.deepEqual(recordOf(renewed).revisions.map((revision) => [revision.version, revision.kind, revision.by, revision.notes]), [
    [1, 'saved', 'Trainer', 'Watch 336 at PGC'],
    [2, 'saved', 'Trainer', 'Review 336 first run only'],
    [3, 'signed', 'Trainer', 'Review 336 first run only'],
    [4, 'saved', 'Trainer', 'Review 336 first run only. Brief again.'],
    [5, 'signed', 'Second Trainer', 'Review 336 first run only. Brief again.'],
  ])

  // Trainees cannot write or sign; their own run shows the signed notes and signer.
  assert.equal((await saveInHistory(run1, 'x', 5, { token: alex })).status, 403)
  assert.equal((await save(run1, 'x', 5, { token: alex })).status, 403)

  const traineeView = (await api(`/api/history/${encodeURIComponent(run1)}`, alex)).body.run as RunDetail

  assert.equal(traineeView.notesStatus, 'signed')
  assert.equal(traineeView.signed?.by, 'Second Trainer')
  assert.equal(traineeView.signed?.notes, 'Review 336 first run only. Brief again.')

  // Run 2 (Launch) in the same exercise: its own empty notes.
  await load('TRAIN_LAUNCH')
  await command(trainer, { type: 'START_SCENARIO' })

  const run2 = runIdOf(await snapshot())

  assert.notEqual(run2, run1)
  assert.equal((await notesOf(run2)).version, 0, 'nothing copied or inherited')
  assert.equal((await notesOf(run2)).notes, '')

  // A Report left open on run 1 at an old version: refused, nothing written.
  const staleReport = await save(run1, '', 3)

  assert.equal(staleReport.status, 409)
  assert.equal((await notesOf(run1)).notes, 'Review 336 first run only. Brief again.', 'no blank overwrite')

  // A write for run 1 at its current version goes to run 1, never run 2.
  assert.equal((await save(run1, 'Run 1 only', 5)).status, 201)
  assert.equal((await notesOf(run1)).notes, 'Run 1 only')
  assert.equal((await notesOf(run1)).status, 'amended')
  assert.equal((await notesOf(run2)).notes, '')
  assert.equal((await history()).length, 1, 'run 2 is not in History while it runs')

  // A run id with no record is refused (History: not found).
  const unknownRun = `${getSessionId(await snapshot())}#2026-01-01T00:00:00.000Z`
  const unknown = await save(unknownRun, 'Lost', 0)

  assert.equal(unknown.status, 409)
  assert.equal(unknown.body.error, 'stale_run')
  assert.equal((await saveInHistory(unknownRun, 'Lost', 0)).status, 404)

  // Two Report tabs on run 2: the second write over the same version is refused.
  assert.equal((await save(run2, 'Tab A', 0)).status, 201)

  const tabB = await save(run2, 'Tab B', 0)

  assert.equal(tabB.status, 409)
  assert.equal((tabB.body.current as RunNotesRecord).notes, 'Tab A')
  assert.equal((await notesOf(run2)).notes, 'Tab A')

  // Commands: one sent for run 1 is refused; run 2's own and an untagged one are taken.
  const oldCommand = await send(alex, { trainId: '313', type: 'SELECT_TRAIN', view: 'timetable' }, run1)

  assert.equal(oldCommand.body.accepted, false)
  assert.equal(oldCommand.body.reason, 'That run has ended. Nothing was changed.')
  assert.equal(oldCommand.body.update, null)
  assert.equal((await send(alex, { trainId: '313', type: 'SELECT_TRAIN', view: 'timetable' }, run2)).body.accepted, true)
  assert.equal((await send(alex, { trainId: '313', type: 'SELECT_TRAIN', view: 'timetable' })).body.accepted, true)
  // A request without the lesson and run (an older page) is refused.
  assert.equal((await api('/api/session/commands', alex, { command: { runId: run1, trainId: '313', type: 'SELECT_TRAIN', view: 'timetable' }, sourceId: 'notes-test' })).body.accepted, false)

  // Run 2 ends: in History with its own notes; run 1 keeps its own.
  await command(trainer, { state: 'COMPLETE', type: 'SET_SCENARIO_STATE' })

  const both = await history()

  assert.equal(both.length, 2)
  assert.deepEqual(both.map((run) => [run.id, run.notes, run.notesStatus]).sort(), [
    [run1, 'Run 1 only', 'amended'],
    [run2, 'Tab A', 'unsigned'],
  ].sort())
  assert.equal(server.stderr(), '')
} finally {
  await stopBackend(server.backend)
  await rm(dataDir, { force: true, recursive: true })
}

console.log('serverReportNotes tests passed')
