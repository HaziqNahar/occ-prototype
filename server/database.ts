import { mkdirSync, readFileSync, renameSync, existsSync } from 'node:fs'
import type { DatabaseSync } from 'node:sqlite'
import { DATABASE_FILE, DATA_DIR, LEGACY_REPORTS_FILE, LEGACY_SESSION_FILE } from './config'
import { getIsoNow } from './http'
import { getSessionId } from '../src/sessionCode'
import type { NotesRevision, SignedNotes } from '../src/reportNotes'
import type { PublicUser, UserRole } from '../src/accounts'
import type { SessionActor } from '../src/session-commands/types'
import type { OccSessionState } from '../src/types'

// One SQLite file holds the sessions, the action log and archived reports.
// node:sqlite ships with Node 24, so the LAN host needs nothing else installed.

export type ActionLogKind =
  | 'account.created'
  | 'account.updated'
  | 'backup.created'
  | 'command'
  | 'report.archived'
  | 'report.notes'
  | 'report.signed'
  | 'screen.joined'
  | 'session.cleared'
  | 'session.created'
  | 'simulation.owner'
  | 'simulation.released'
  // Kinds written before phase 2; kept so older logs still read back.
  | 'scenario.action'
  | 'session.published'
  | 'session.reset'

export type ActionLogEntry = {
  accepted?: boolean
  actionType?: string
  actor?: SessionActor | string
  detail?: string
  kind: ActionLogKind
  payload?: unknown
  sessionId?: string
}

export type ActionLogRow = {
  accepted: number | null
  action_type: string | null
  actor: string | null
  actor_id: string | null
  actor_role: string | null
  at: string
  detail: string | null
  id: number
  kind: ActionLogKind
  payload: string | null
  session_id: string
}

type UserRow = {
  admin: number
  created_at: string
  disabled: number
  id: string
  // Set when an admin set the password while the first sign-in rule was on
  // (config.ts FIRST_SIGN_IN_PASSWORD_CHANGE); 0 for accounts made before it.
  must_change_password: number | null
  name: string
  password_hash: string
  role: UserRole
}

function toPublicUser(row: UserRow): PublicUser {
  return {
    admin: row.admin === 1,
    createdAt: row.created_at,
    disabled: row.disabled === 1,
    id: row.id,
    mustChangePassword: row.must_change_password === 1,
    name: row.name,
    role: row.role,
  }
}

// A sign-off as written before versions were kept (StoredReport.signedOff).
export type ReportSignOff = {
  at: string
  by: string
  byId?: string
}

// One run's record, keyed by its run id (history.ts getRunId: the session and
// the instant the run started), so notes can never land on another run.
export type StoredReport = {
  // Notes written while the run was still going: kept with the run, not in
  // History or its CSV until the run ends (OCC-02).
  draft?: boolean
  id: string
  notes: unknown
  // Who last changed the words, and when.
  notesSavedAt?: string
  notesSavedBy?: string
  // The record's version: every write (words or a sign-off) moves it on. A
  // write names the version it was made over; an older one is refused, so a
  // stale window cannot overwrite newer notes (src/reportNotes.ts).
  notesVersion?: number
  // The last sign-off: the exact version and words a trainer signed, kept
  // when the words change later.
  signed?: SignedNotes
  // Before versions were kept: replaced by signed when the database opens
  // (migrateReportSignatures).
  signedOff?: ReportSignOff
  summary: Record<string, unknown>
}

type RevisionRow = {
  at: string
  by: string | null
  kind: NotesRevision['kind']
  notes: string
  version: number
}

const SCHEMA = `
  create table if not exists sessions (
    id text primary key,
    code text not null,
    created_at text not null,
    updated_at integer not null,
    snapshot text not null
  );
  create table if not exists action_log (
    id integer primary key autoincrement,
    session_id text,
    at text not null,
    kind text not null,
    actor text,
    action_type text,
    accepted integer,
    detail text,
    payload text
  );
  create index if not exists action_log_session on action_log (session_id, id);
  create table if not exists reports (
    id text primary key,
    session_id text,
    created_at text not null,
    report text not null
  );
  create table if not exists settings (
    key text primary key,
    value text not null
  );
  create table if not exists users (
    id text primary key,
    name text not null,
    role text not null,
    admin integer not null default 0,
    disabled integer not null default 0,
    password_hash text not null,
    created_at text not null,
    updated_at text not null
  );
  create table if not exists auth_tokens (
    token_hash text primary key,
    user_id text not null,
    created_at text not null,
    expires_at text not null
  );
  create index if not exists auth_tokens_user on auth_tokens (user_id);
  create table if not exists command_outcomes (
    key text primary key,
    at integer not null,
    outcome text not null
  );
  create index if not exists command_outcomes_at on command_outcomes (at);
  create table if not exists report_revisions (
    id integer primary key autoincrement,
    report_id text not null,
    version integer not null,
    at text not null,
    kind text not null,
    notes text not null,
    by text,
    by_id text
  );
  create index if not exists report_revisions_report on report_revisions (report_id, id);
`

// Columns added after the database was first released.
const ADDED_COLUMNS: Array<{ column: string; definition: string; table: string }> = [
  { column: 'actor_role', definition: 'text', table: 'action_log' },
  { column: 'actor_id', definition: 'text', table: 'action_log' },
  { column: 'updated_at', definition: 'text', table: 'reports' },
  // Existing accounts get 0: the first sign-in rule never applies to them.
  { column: 'must_change_password', definition: 'integer not null default 0', table: 'users' },
]

// Loading node:sqlite prints an "experimental" warning; silence only that one.
function loadSqlite() {
  const originalEmitWarning = process.emitWarning

  process.emitWarning = ((warning: string | Error, ...rest: unknown[]) => {
    if (String(warning).includes('SQLite')) {
      return
    }

    return (originalEmitWarning as (...args: unknown[]) => void).call(process, warning, ...rest)
  }) as typeof process.emitWarning

  try {
    return process.getBuiltinModule('node:sqlite')
  } finally {
    process.emitWarning = originalEmitWarning
  }
}

export class OccDatabase {
  private readonly db: DatabaseSync

  constructor(file: string = DATABASE_FILE) {
    const { DatabaseSync: Database } = loadSqlite()

    if (file !== ':memory:') {
      mkdirSync(DATA_DIR, { recursive: true })
    }

    this.db = new Database(file)
    this.db.exec('pragma journal_mode = wal; pragma synchronous = normal;')
    this.db.exec(SCHEMA)
    this.addMissingColumns()
    this.migrateReportSignatures()
  }

  loadCurrentSession(): OccSessionState | null {
    const id = this.getSetting('current_session_id')
    const row = id
      ? this.db.prepare('select snapshot from sessions where id = ?').get(id) as { snapshot: string } | undefined
      : undefined

    return row ? JSON.parse(row.snapshot) as OccSessionState : null
  }

  saveSession(session: OccSessionState) {
    this.db.prepare(`
      insert into sessions (id, code, created_at, updated_at, snapshot) values (?, ?, ?, ?, ?)
      on conflict (id) do update set updated_at = excluded.updated_at, snapshot = excluded.snapshot
    `).run(getSessionId(session), session.sessionMeta.code, session.sessionMeta.createdAt, session.updatedAt, JSON.stringify(session))
  }

  // The session new screens open on (phase 5 runs two at once).
  setCurrentSession(session: OccSessionState) {
    this.saveSession(session)
    this.setSetting('current_session_id', getSessionId(session))
  }

  loadSession(id: string | undefined): OccSessionState | null {
    const row = id
      ? this.db.prepare('select snapshot from sessions where id = ?').get(id) as { snapshot: string } | undefined
      : undefined

    return row ? JSON.parse(row.snapshot) as OccSessionState : null
  }

  // Exercise 2, if the trainer has one open (phase 5).
  getSecondSessionId() {
    return this.getSetting('second_session_id')
  }

  setSecondSession(session: OccSessionState | null) {
    if (session) {
      this.saveSession(session)
      this.setSetting('second_session_id', getSessionId(session))
    } else {
      this.db.prepare('delete from settings where key = ?').run('second_session_id')
    }
  }

  clearCurrentSession() {
    this.db.prepare('delete from settings where key = ?').run('current_session_id')
  }

  logAction(entry: ActionLogEntry) {
    const actor: Partial<SessionActor> | undefined = typeof entry.actor === 'string' ? { name: entry.actor } : entry.actor

    this.db.prepare(`
      insert into action_log (session_id, at, kind, actor, actor_role, actor_id, action_type, accepted, detail, payload)
      values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      entry.sessionId ?? null,
      getIsoNow(),
      entry.kind,
      actor?.name ?? null,
      actor?.role ?? null,
      actor?.id ?? null,
      entry.actionType ?? null,
      entry.accepted === undefined ? null : Number(entry.accepted),
      entry.detail ?? null,
      entry.payload === undefined ? null : JSON.stringify(entry.payload),
    )
  }

  listActions(sessionId: string) {
    return this.db.prepare('select * from action_log where session_id = ? order by id').all(sessionId) as ActionLogRow[]
  }

  // The run's summary, built by the server from its own session; a browser
  // never sends one. The notes, their version and the sign-off stay as they
  // are. draft: the run is still going.
  saveReportSummary(report: { draft?: boolean; id: string; summary: Record<string, unknown> }, sessionId: string) {
    const existing = this.getReport(report.id)
    const kept: StoredReport = { ...(existing ?? { id: report.id, notes: '', notesVersion: 0, summary: {} }) }

    delete kept.draft
    const stored: StoredReport = {
      ...kept,
      ...(report.draft ? { draft: true } : {}),
      id: report.id,
      notes: typeof kept.notes === 'string' ? kept.notes : '',
      notesVersion: kept.notesVersion ?? 0,
      summary: report.summary,
    }

    this.putReport(stored, sessionId)

    return stored
  }

  // Writes one version of a run's notes: the record and its revision line
  // together. The caller has checked the version (sessionStore.writeRunNotes).
  writeReportNotes(stored: StoredReport, sessionId: string, revision: Omit<NotesRevision, 'version'> & { byId?: string }) {
    this.db.exec('begin immediate')

    try {
      this.putReport(stored, sessionId)
      this.addRevision(stored.id, { ...revision, version: stored.notesVersion ?? 0 })
      this.db.exec('commit')
    } catch (error) {
      this.db.exec('rollback')
      throw error
    }

    return stored
  }

  // Every version of a run's notes, oldest first.
  listRevisions(reportId: string): NotesRevision[] {
    return (this.db.prepare('select at, by, kind, notes, version from report_revisions where report_id = ? order by id').all(reportId) as RevisionRow[])
      .map((row) => ({ at: row.at, by: row.by, kind: row.kind, notes: row.notes, version: row.version }))
  }

  private addRevision(reportId: string, revision: NotesRevision & { byId?: string }) {
    this.db.prepare('insert into report_revisions (report_id, version, at, kind, notes, by, by_id) values (?, ?, ?, ?, ?, ?, ?)')
      .run(reportId, revision.version, revision.at, revision.kind, revision.notes, revision.by, revision.byId ?? null)
  }

  private putReport(stored: StoredReport, sessionId: string | null) {
    const now = getIsoNow()

    this.db.prepare(`
      insert into reports (id, session_id, created_at, updated_at, report) values (?, ?, ?, ?, ?)
      on conflict (id) do update set updated_at = excluded.updated_at, report = excluded.report
    `).run(stored.id, sessionId, now, now, JSON.stringify(stored))
  }

  getReport(id: string) {
    const row = this.db.prepare('select report from reports where id = ?').get(id) as { report: string } | undefined

    return row ? JSON.parse(row.report) as StoredReport : null
  }

  // Every run's record. A run still going (notes saved as a draft) is left
  // out unless asked for: it is not in History until it ends.
  listReports({ drafts = false }: { drafts?: boolean } = {}) {
    return (this.db.prepare('select report from reports order by created_at').all() as Array<{ report: string }>)
      .map((row) => JSON.parse(row.report) as StoredReport)
      .filter((report) => drafts || !report.draft)
  }

  // Imports session.json and reports.ndjson written by the old JavaScript backend,
  // then renames them so they are not imported twice.
  migrateLegacyFiles() {
    if (existsSync(LEGACY_SESSION_FILE)) {
      try {
        const session = JSON.parse(readFileSync(LEGACY_SESSION_FILE, 'utf8')) as OccSessionState

        if (!this.loadCurrentSession() && session?.sessionMeta?.code && session.sessionMeta.createdAt) {
          this.setCurrentSession(session)
        }
      } catch {
        // An unreadable legacy session is skipped; the server starts a fresh one.
      }

      renameSync(LEGACY_SESSION_FILE, `${LEGACY_SESSION_FILE}.migrated`)
    }

    if (existsSync(LEGACY_REPORTS_FILE)) {
      readFileSync(LEGACY_REPORTS_FILE, 'utf8').split('\n').filter(Boolean).forEach((line) => {
        try {
          const report = JSON.parse(line) as StoredReport

          this.db.prepare('insert or ignore into reports (id, session_id, created_at, report) values (?, ?, ?, ?)')
            .run(report.id, null, getIsoNow(), line)
        } catch {
          // Skip a damaged line rather than losing the rest of the archive.
        }
      })
      renameSync(LEGACY_REPORTS_FILE, `${LEGACY_REPORTS_FILE}.migrated`)
      this.migrateReportSignatures({ again: true })
    }
  }

  countUsers() {
    return (this.db.prepare('select count(*) as count from users').get() as { count: number }).count
  }

  listUsers() {
    return (this.db.prepare('select * from users order by role desc, name').all() as UserRow[]).map(toPublicUser)
  }

  getUser(id: string) {
    const row = this.db.prepare('select * from users where id = ?').get(id) as UserRow | undefined

    return row ? { passwordHash: row.password_hash, user: toPublicUser(row) } : null
  }

  insertUser(user: Omit<PublicUser, 'createdAt' | 'disabled' | 'mustChangePassword'>, passwordHash: string, mustChangePassword = false) {
    const now = getIsoNow()

    this.db.prepare(`
      insert into users (id, name, role, admin, disabled, password_hash, must_change_password, created_at, updated_at)
      values (?, ?, ?, ?, 0, ?, ?, ?, ?)
    `).run(user.id, user.name, user.role, Number(user.admin), passwordHash, Number(mustChangePassword), now, now)
  }

  updateUser(id: string, changes: { admin?: boolean; disabled?: boolean; mustChangePassword?: boolean; name?: string; passwordHash?: string }) {
    const current = this.db.prepare('select * from users where id = ?').get(id) as UserRow | undefined

    if (!current) {
      return
    }

    this.db.prepare(`
      update users set name = ?, admin = ?, disabled = ?, password_hash = ?, must_change_password = ?, updated_at = ? where id = ?
    `).run(
      changes.name ?? current.name,
      changes.admin === undefined ? current.admin : Number(changes.admin),
      changes.disabled === undefined ? current.disabled : Number(changes.disabled),
      changes.passwordHash ?? current.password_hash,
      changes.mustChangePassword === undefined ? current.must_change_password ?? 0 : Number(changes.mustChangePassword),
      getIsoNow(),
      id,
    )
  }

  insertToken(tokenHash: string, userId: string, expiresAt: string) {
    this.db.prepare('insert into auth_tokens (token_hash, user_id, created_at, expires_at) values (?, ?, ?, ?)')
      .run(tokenHash, userId, getIsoNow(), expiresAt)
  }

  // The account behind a sign-in token, if the token is current and the account active.
  findTokenUser(tokenHash: string) {
    const row = this.db.prepare(`
      select users.* from auth_tokens join users on users.id = auth_tokens.user_id
      where auth_tokens.token_hash = ? and auth_tokens.expires_at > ? and users.disabled = 0
    `).get(tokenHash, getIsoNow()) as UserRow | undefined

    return row ? toPublicUser(row) : null
  }

  deleteToken(tokenHash: string) {
    this.db.prepare('delete from auth_tokens where token_hash = ?').run(tokenHash)
  }

  deleteUserTokens(userId: string) {
    this.db.prepare('delete from auth_tokens where user_id = ?').run(userId)
  }

  // Signs an account out everywhere but the one sign-in given (its token hash).
  deleteOtherUserTokens(userId: string, keepTokenHash: string) {
    this.db.prepare('delete from auth_tokens where user_id = ? and token_hash <> ?').run(userId, keepTokenHash)
  }

  deleteExpiredTokens() {
    this.db.prepare('delete from auth_tokens where expires_at <= ?').run(getIsoNow())
  }

  // The server's answer to each command id (commandLedger.ts), so a repeated
  // delivery or a settle after a restart gets the same answer.
  getCommandOutcome(key: string) {
    const row = this.db.prepare('select outcome from command_outcomes where key = ?').get(key) as { outcome: string } | undefined

    return row ? JSON.parse(row.outcome) as unknown : null
  }

  saveCommandOutcome(key: string, outcome: unknown, at: number) {
    this.db.prepare('insert into command_outcomes (key, at, outcome) values (?, ?, ?) on conflict (key) do nothing')
      .run(key, Math.round(at), JSON.stringify(outcome))
  }

  deleteCommandOutcomesBefore(at: number) {
    this.db.prepare('delete from command_outcomes where at < ?').run(Math.round(at))
  }

  // A consistent copy of the whole database, safe while the server is running.
  backupTo(file: string) {
    this.db.exec(`vacuum into '${file.replace(/'/g, "''")}'`)
  }

  close() {
    this.db.close()
  }

  private addMissingColumns() {
    ADDED_COLUMNS.forEach(({ column, definition, table }) => {
      const columns = this.db.prepare(`pragma table_info(${table})`).all() as Array<{ name: string }>

      if (!columns.some((item) => item.name === column)) {
        this.db.exec(`alter table ${table} add column ${column} ${definition}`)
      }
    })
  }

  // Records written before notes kept versions (wave 9, R3) are brought over
  // once, nothing dropped. The old sign-off becomes the signed version when
  // no notes write was logged after it. Otherwise its signer and time are
  // kept, marked as signing words that were not kept, and the notes read as
  // changed after sign-off. Each record's words as found become its first
  // revision line ("imported").
  private migrateReportSignatures({ again = false } = {}) {
    if (!again && this.getSetting('report_notes_schema') === '2') {
      return
    }

    // The old Report save logged its notes line just after it signed; a
    // later edit (History) came well after.
    const SIGN_SLACK_MS = 2000
    const rows = this.db.prepare('select id, updated_at, created_at, report from reports').all() as Array<{
      created_at: string
      id: string
      report: string
      updated_at: string | null
    }>
    const lastNotesWrite = this.db.prepare("select max(at) as at from action_log where kind = 'report.notes' and detail = ?")
    const revisionCount = this.db.prepare('select count(*) as count from report_revisions where report_id = ?')

    this.db.exec('begin immediate')

    try {
      rows.forEach((row) => {
        let stored: StoredReport

        try {
          stored = JSON.parse(row.report) as StoredReport
        } catch {
          // A damaged record stays as it is; it never read back anyway.
          return
        }

        const notes = typeof stored.notes === 'string' ? stored.notes : ''
        const version = stored.notesVersion ?? 0

        if (stored.signedOff && !stored.signed) {
          const old = stored.signedOff
          const lastWrite = (lastNotesWrite.get(row.id) as { at: string | null } | undefined)?.at
          const covered = !lastWrite || Date.parse(lastWrite) <= Date.parse(old.at) + SIGN_SLACK_MS
          stored = {
            ...stored,
            signed: { at: old.at, by: old.by, ...(old.byId ? { byId: old.byId } : {}), notes: covered ? notes : null, version: covered ? version : null },
          }
          delete stored.signedOff
          this.db.prepare('update reports set report = ? where id = ?').run(JSON.stringify(stored), row.id)
        }

        if ((revisionCount.get(row.id) as { count: number }).count === 0 && (notes || stored.signed)) {
          this.addRevision(row.id, { at: row.updated_at ?? row.created_at, by: stored.notesSavedBy ?? null, kind: 'imported', notes, version })
        }
      })
      this.setSetting('report_notes_schema', '2')
      this.db.exec('commit')
    } catch (error) {
      this.db.exec('rollback')
      throw error
    }
  }

  // The server's last "alive at" (server time, ms), written once a second.
  getAliveAt() {
    const value = Number(this.getSetting('alive_at'))

    return Number.isFinite(value) && value > 0 ? value : undefined
  }

  setAliveAt(ms: number) {
    this.setSetting('alive_at', String(Math.round(ms)))
  }

  private getSetting(key: string) {
    const row = this.db.prepare('select value from settings where key = ?').get(key) as { value: string } | undefined

    return row?.value
  }

  private setSetting(key: string, value: string) {
    this.db.prepare('insert into settings (key, value) values (?, ?) on conflict (key) do update set value = excluded.value')
      .run(key, value)
  }
}
