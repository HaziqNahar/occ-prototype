import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import type { RunSummary } from '../../src/history'
import type { RunNotesRecord } from '../../src/reportNotes'
import { runsToCsv } from '../../src/historyExport'
import { startBackend, stopBackend } from './support/backend'

// R3 migration: reports written before notes kept versions open with nothing
// lost. An old sign-off becomes the signed version when no notes write was
// logged after it; when one was (History changed the words), the signer and
// time stay, the signed words are marked as not kept, and the notes read as
// changed after sign-off. Each record's words become its first revision.
// Opening the database again changes nothing more.
const dataDir = await mkdtemp(path.join(tmpdir(), 'occ-notes-migration-'))
// node:sqlite warns that it is experimental; the server silences that, so does this.
const emitWarning = process.emitWarning

process.emitWarning = (() => undefined) as typeof process.emitWarning

const { DatabaseSync } = process.getBuiltinModule('node:sqlite')

process.emitWarning = emitWarning
const legacy = new DatabaseSync(path.join(dataDir, 'occ-training.sqlite'))
const at = (seconds: number) => new Date(Date.UTC(2026, 11, 10, 1, 0, seconds)).toISOString()
const summary = (title: string) => ({ lifecycle: 'COMPLETE', result: 'PASS', scenarioTitle: title, sessionId: 'S1', startedAt: at(0), trainees: [{ id: 'alex.tan', name: 'Alex Tan' }] })

// The tables as the released server made them (before report_revisions).
legacy.exec(`
  create table reports (id text primary key, session_id text, created_at text not null, report text not null, updated_at text);
  create table action_log (id integer primary key autoincrement, session_id text, at text not null, kind text not null, actor text,
    action_type text, accepted integer, detail text, payload text, actor_role text, actor_id text);
  create table settings (key text primary key, value text not null);
`)

const insertReport = legacy.prepare('insert into reports (id, session_id, created_at, report, updated_at) values (?, ?, ?, ?, ?)')
const logNotes = legacy.prepare("insert into action_log (session_id, at, kind, detail) values ('S1', ?, 'report.notes', ?)")

// Signed on the Report, never changed after.
insertReport.run('S1#a', 'S1', at(0), JSON.stringify({ id: 'S1#a', notes: 'Signed words', notesVersion: 2, signedOff: { at: at(100), by: 'Old Trainer', byId: 'old' }, summary: summary('Run A') }), at(100))
logNotes.run(at(10), 'S1#a')
logNotes.run(at(100), 'S1#a')
// Signed, then changed in History a minute later (the wave 8 defect).
insertReport.run('S1#b', 'S1', at(0), JSON.stringify({ id: 'S1#b', notes: 'Changed in History', notesVersion: 3, signedOff: { at: at(100), by: 'Old Trainer' }, summary: summary('Run B') }), at(160))
logNotes.run(at(100), 'S1#b')
logNotes.run(at(160), 'S1#b')
// Never signed.
insertReport.run('S1#c', 'S1', at(0), JSON.stringify({ id: 'S1#c', notes: 'Draft words', notesVersion: 1, summary: summary('Run C') }), at(50))
// No notes at all.
insertReport.run('S1#d', 'S1', at(0), JSON.stringify({ id: 'S1#d', notes: '', summary: summary('Run D') }), at(60))
legacy.close()

const server = await startBackend(dataDir)

try {
  const api = async (pathName: string, body?: unknown) => {
    const response = await fetch(`${server.baseUrl}${pathName}`, {
      ...(body === undefined ? {} : { body: JSON.stringify(body), method: 'POST' }),
      headers: { authorization: `Bearer ${server.tokens.trainer}`, 'content-type': 'application/json' },
    })

    return { body: await response.json() as Record<string, unknown>, status: response.status }
  }
  const notesOf = async (id: string) => (await api(`/api/reports/notes?run=${encodeURIComponent(id)}`)).body as unknown as RunNotesRecord
  const a = await notesOf('S1#a')
  const b = await notesOf('S1#b')
  const c = await notesOf('S1#c')
  const d = await notesOf('S1#d')

  assert.equal(a.status, 'signed')
  assert.deepEqual(a.signed, { at: at(100), by: 'Old Trainer', byId: 'old', notes: 'Signed words', version: 2 })
  assert.equal(a.notes, 'Signed words')
  assert.equal(b.status, 'amended')
  assert.deepEqual(b.signed, { at: at(100), by: 'Old Trainer', notes: null, version: null })
  assert.equal(b.notes, 'Changed in History')
  assert.equal(c.status, 'unsigned')
  assert.equal(c.notes, 'Draft words')
  assert.equal(d.status, 'unsigned')
  assert.deepEqual([a, b, c, d].map((record) => record.revisions.map((revision) => [revision.kind, revision.version, revision.notes])), [
    [['imported', 2, 'Signed words']],
    [['imported', 3, 'Changed in History']],
    [['imported', 1, 'Draft words']],
    [],
  ])

  // History and its CSV read the signed words and signer.
  const runs = (await api('/api/history')).body.runs as RunSummary[]
  const csv = runsToCsv(runs)

  assert.equal(runs.length, 4)
  assert.match(csv, /,Signed,Signed words,Old Trainer,\d{4}-\d{2}-\d{2} \d{2}:\d{2},,S1#a\r\n/)
  assert.match(csv, /,Changed after sign-off,\(signed words not kept\),Old Trainer,\d{4}-\d{2}-\d{2} \d{2}:\d{2},Changed in History,S1#b\r\n/)
  assert.match(csv, /,Not signed,,,,Draft words,S1#c\r\n/)

  // The old versions carry on: a write over version 3 renews B's sign-off.
  const renewed = await api('/api/history/S1%23b/notes', { notes: 'Changed in History', signOff: true, version: 3 })

  assert.equal(renewed.status, 200)
  assert.equal((renewed.body.record as RunNotesRecord).status, 'signed')
  assert.equal((renewed.body.record as RunNotesRecord).signed?.version, 4)
} finally {
  await stopBackend(server.backend)
}

// Opened again: nothing imported twice, nothing changed.
const again = await startBackend(dataDir)

try {
  const response = await fetch(`${again.baseUrl}/api/reports/notes?run=${encodeURIComponent('S1#a')}`, { headers: { authorization: `Bearer ${again.tokens.trainer}` } })
  const a = await response.json() as RunNotesRecord

  assert.equal(a.revisions.length, 1)
  assert.equal(a.status, 'signed')
  assert.equal(again.stderr(), '')
} finally {
  await stopBackend(again.backend)
  await rm(dataDir, { force: true, recursive: true })
}

console.log('reportNotesMigration tests passed')
