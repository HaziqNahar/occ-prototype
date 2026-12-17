import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import type { PublicUser } from '../../src/accounts'
import { hashPassword } from '../../server/auth'
import { startBackend, stopBackend, TEST_PASSWORD, testTrainee, testTrainer } from './support/backend'
import type { TestBackend } from './support/backend'

// Accounts after sign-in (R18): everyone changes their own password, the
// admin edits names, admin-only routes refuse everyone else, the first
// sign-in rule is off by default and never locks out an existing account,
// and an older database keeps its accounts, sign-ins and records.

type Reply = { body: Record<string, unknown>; status: number }

function client(server: TestBackend) {
  return async (pathName: string, options: { body?: unknown; method?: string; token?: string } = {}): Promise<Reply> => {
    const response = await fetch(`${server.baseUrl}${pathName}`, {
      ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) }),
      headers: {
        'content-type': 'application/json',
        ...(options.token ? { authorization: `Bearer ${options.token}` } : {}),
      },
      method: options.method ?? (options.body === undefined ? 'GET' : 'POST'),
    })

    return { body: await response.json() as Record<string, unknown>, status: response.status }
  }
}

const signInWith = (request: ReturnType<typeof client>) => async (username: string, password: string) => {
  const reply = await request('/api/auth/login', { body: { password, username } })

  return { status: reply.status, token: reply.body.token as string | undefined, user: reply.body.user as PublicUser | undefined }
}

// 1. Rule off (the default).
{
  const dataDir = await mkdtemp(path.join(tmpdir(), 'occ-accounts-'))
  const server = await startBackend(dataDir)
  const request = client(server)
  const signIn = signInWith(request)
  const admin = server.tokens.trainer

  try {
    const listed = await request('/api/users', { token: admin })

    assert.equal(listed.body.firstSignInChange, false, 'the first sign-in rule is off by default')

    // A new account can work at once: no forced change while the rule is off.
    assert.equal((await request('/api/users', { body: { name: 'Ben Ong', password: TEST_PASSWORD, role: 'trainee', username: 'ben' }, token: admin })).status, 201)

    const ben = await signIn('ben', TEST_PASSWORD)

    assert.equal(ben.user?.mustChangePassword, false)
    assert.equal((await request('/api/session', { token: ben.token })).status, 200)

    // Self-service password change, for a trainee too.
    const benElsewhere = (await signIn('ben', TEST_PASSWORD)).token
    const change = (token: string | undefined, currentPassword: string, newPassword: string) => (
      request('/api/auth/password', { body: { currentPassword, newPassword }, token })
    )

    assert.equal((await change(undefined, TEST_PASSWORD, 'new-pass-word-1')).status, 401, 'needs a sign-in')
    assert.equal((await change(ben.token, 'not-the-password', 'new-pass-word-1')).body.message, 'The current password is wrong.')
    assert.equal((await change(ben.token, TEST_PASSWORD, 'short')).status, 400)
    assert.equal((await change(ben.token, TEST_PASSWORD, TEST_PASSWORD)).status, 400, 'a new password must differ')

    const changed = await change(ben.token, TEST_PASSWORD, 'new-pass-word-1')

    assert.equal(changed.status, 200)
    assert.equal((await request('/api/auth/me', { token: ben.token })).status, 200, 'this browser stays signed in')
    assert.equal((await request('/api/auth/me', { token: benElsewhere })).status, 401, 'every other sign-in ends')
    assert.equal((await signIn('ben', TEST_PASSWORD)).status, 401, 'the old password no longer works')
    assert.equal((await signIn('ben', 'new-pass-word-1')).status, 200)

    // A trainer who is not an admin changes their own password too.
    await request('/api/users', { body: { name: 'Jason Lim', password: TEST_PASSWORD, role: 'trainer', username: 'jason' }, token: admin })

    const jason = (await signIn('jason', TEST_PASSWORD)).token

    assert.equal((await change(jason, TEST_PASSWORD, 'jason-pass-2')).status, 200)

    // Admin-only routes refuse a trainer who is not an admin, and a trainee.
    for (const token of [jason, server.tokens.trainee]) {
      assert.equal((await request('/api/users', { token })).status, 403)
      assert.equal((await request('/api/users', { body: { name: 'X', password: TEST_PASSWORD, role: 'trainee', username: 'xx' }, token })).status, 403)
      assert.equal((await request('/api/users/ben', { body: { name: 'Renamed' }, method: 'PATCH', token })).status, 403)
      assert.equal((await request('/api/users/ben', { body: { password: 'taken-over-1' }, method: 'PATCH', token })).status, 403)
      assert.equal((await request('/api/admin/backups', { token })).status, 403)
      assert.equal((await request('/api/admin/backups', { body: {}, token })).status, 403)
    }

    // There is no way to delete an account: past runs keep their names.
    assert.equal((await request('/api/users/ben', { method: 'DELETE', token: admin })).status, 404)

    // The admin edits a name; the username stays.
    const renamed = await request('/api/users/ben', { body: { name: '  Ben Ong Wei  ' }, method: 'PATCH', token: admin })

    assert.equal((renamed.body.user as PublicUser).name, 'Ben Ong Wei')
    assert.equal((renamed.body.user as PublicUser).id, 'ben')
    assert.equal((await request('/api/users/ben', { body: { name: ' ' }, method: 'PATCH', token: admin })).status, 400)
    assert.equal(((await request('/api/auth/me', { token: ben.token })).body.user as PublicUser).name, 'Ben Ong Wei', 'a rename keeps the sign-in')

    // An admin reset while the rule is off asks for no change.
    await request('/api/users/ben', { body: { password: 'reset-by-admin-1' }, method: 'PATCH', token: admin })
    assert.equal((await signIn('ben', 'reset-by-admin-1')).user?.mustChangePassword, false)
    assert.equal(server.stderr(), '')
  } finally {
    await stopBackend(server.backend)
  }

  // 2. The same host with the rule on: the accounts made before are not touched.
  const ruled = await startBackend(dataDir, { OCC_FIRST_SIGN_IN_PASSWORD_CHANGE: 'on' })
  const ruledRequest = client(ruled)
  const ruledSignIn = signInWith(ruledRequest)
  const ruledAdmin = ruled.tokens.trainer

  try {
    assert.equal((await ruledRequest('/api/users', { token: ruledAdmin })).body.firstSignInChange, true)

    for (const [username, password] of [['ben', 'reset-by-admin-1'], ['jason', 'jason-pass-2'], [testTrainee.id!, TEST_PASSWORD], [testTrainer.id!, TEST_PASSWORD]]) {
      const before = await ruledSignIn(username, password)

      assert.equal(before.user?.mustChangePassword, false, `${username} was made before the rule: never locked out`)
      assert.equal((await ruledRequest('/api/session', { token: before.token })).status, 200)
    }

    // A new account must choose its own password at the first sign-in.
    await ruledRequest('/api/users', { body: { name: 'Nur Aini', password: TEST_PASSWORD, role: 'trainee', username: 'nur' }, token: ruledAdmin })

    const nur = await ruledSignIn('nur', TEST_PASSWORD)

    assert.equal(nur.status, 200, 'the admin-set password still signs in')
    assert.equal(nur.user?.mustChangePassword, true)
    assert.equal((await ruledRequest('/api/session', { token: nur.token })).status, 403, 'nothing else until the password is changed')
    assert.equal((await ruledRequest('/api/history', { token: nur.token })).status, 403)
    assert.equal((await ruledRequest('/api/auth/me', { token: nur.token })).status, 200)

    const chosen = await ruledRequest('/api/auth/password', { body: { currentPassword: TEST_PASSWORD, newPassword: 'nur-own-pass-1' }, token: nur.token })

    assert.equal((chosen.body.user as PublicUser).mustChangePassword, false)
    assert.equal((await ruledRequest('/api/session', { token: nur.token })).status, 200)

    // An admin reset marks the account; the admin's own password does not.
    await ruledRequest('/api/users/jason', { body: { password: 'reset-by-admin-2' }, method: 'PATCH', token: ruledAdmin })
    assert.equal((await ruledSignIn('jason', 'reset-by-admin-2')).user?.mustChangePassword, true)
    await ruledRequest(`/api/users/${testTrainer.id}`, { body: { password: 'admin-own-pass-2' }, method: 'PATCH', token: ruledAdmin })

    const adminAgain = await ruledSignIn(testTrainer.id!, 'admin-own-pass-2')

    assert.equal(adminAgain.user?.mustChangePassword, false)
    // Put the test password back for the helper's next start.
    await ruledRequest('/api/auth/password', { body: { currentPassword: 'admin-own-pass-2', newPassword: TEST_PASSWORD }, token: adminAgain.token })
    assert.equal(ruled.stderr(), '')
  } finally {
    await stopBackend(ruled.backend)
  }

  // 3. Rule off again: the mark is ignored, so nobody stays held.
  const unruled = await startBackend(dataDir)
  const unruledSignIn = signInWith(client(unruled))

  try {
    const jason = await unruledSignIn('jason', 'reset-by-admin-2')

    assert.equal(jason.user?.mustChangePassword, false)
    assert.equal((await client(unruled)('/api/session', { token: jason.token })).status, 200)
  } finally {
    await stopBackend(unruled.backend)
    await rm(dataDir, { force: true, recursive: true })
  }
}

// 4. A database from before this change: its accounts, sign-ins, runs and log
// stay, and an expired sign-in is refused.
{
  const dataDir = await mkdtemp(path.join(tmpdir(), 'occ-accounts-old-'))
  // Loaded quietly, as server/database.ts does ("SQLite is experimental").
  const emitWarning = process.emitWarning

  process.emitWarning = (() => undefined) as typeof process.emitWarning

  const { DatabaseSync: Database } = process.getBuiltinModule('node:sqlite') as { DatabaseSync: new (file: string) => DatabaseSync }

  process.emitWarning = emitWarning
  const old = new Database(path.join(dataDir, 'occ-training.sqlite'))
  const now = new Date().toISOString()
  const hash = (token: string) => createHash('sha256').update(token).digest('hex')

  old.exec(`
    create table users (id text primary key, name text not null, role text not null, admin integer not null default 0,
      disabled integer not null default 0, password_hash text not null, created_at text not null, updated_at text not null);
    create table auth_tokens (token_hash text primary key, user_id text not null, created_at text not null, expires_at text not null);
    create table reports (id text primary key, session_id text, created_at text not null, report text not null);
    create table action_log (id integer primary key autoincrement, session_id text, at text not null, kind text not null,
      actor text, action_type text, accepted integer, detail text, payload text);
  `)

  const insertUser = old.prepare('insert into users values (?, ?, ?, ?, 0, ?, ?, ?)')

  insertUser.run(testTrainer.id!, testTrainer.name, 'trainer', 1, await hashPassword(TEST_PASSWORD), now, now)
  insertUser.run(testTrainee.id!, testTrainee.name, 'trainee', 0, await hashPassword(TEST_PASSWORD), now, now)
  old.prepare('insert into auth_tokens values (?, ?, ?, ?)').run(hash('kept-sign-in'), testTrainee.id!, now, new Date(Date.now() + 86_400_000).toISOString())
  old.prepare('insert into auth_tokens values (?, ?, ?, ?)').run(hash('expired-sign-in'), testTrainee.id!, now, new Date(Date.now() - 1000).toISOString())
  old.prepare('insert into reports values (?, ?, ?, ?)').run('old-run', 'old-session', now, JSON.stringify({ id: 'old-run', notes: 'kept', summary: { trainees: [{ id: testTrainee.id, name: testTrainee.name }] } }))
  old.prepare('insert into action_log (session_id, at, kind, actor) values (?, ?, ?, ?)').run('old-session', now, 'command', testTrainee.name)
  old.close()

  const server = await startBackend(dataDir, { OCC_FIRST_SIGN_IN_PASSWORD_CHANGE: 'on' }, { createSession: false })
  const request = client(server)

  try {
    const users = (await request('/api/users', { token: server.tokens.trainer })).body.users as PublicUser[]

    assert.deepEqual(users.map((user) => user.id).sort(), [testTrainee.id, testTrainer.id].sort(), 'both accounts kept')
    assert.equal(users.every((user) => user.mustChangePassword === false), true, 'the rule does not reach older accounts')
    assert.equal((await request('/api/auth/me', { token: 'kept-sign-in' })).status, 200, 'a current sign-in survives the upgrade')

    const expired = await request('/api/auth/me', { token: 'expired-sign-in' })

    assert.equal(expired.status, 401, 'an expired sign-in is refused')
    assert.equal(expired.body.error, 'signed_out')
    assert.equal((await request('/api/reports', { token: server.tokens.trainer })).body.reports instanceof Array, true)
    assert.equal(((await request('/api/reports', { token: server.tokens.trainer })).body.reports as Array<{ id: string; notes: string }>)[0]?.notes, 'kept')
    assert.equal(server.stderr(), '')
  } finally {
    await stopBackend(server.backend)
  }

  const reopened = new Database(path.join(dataDir, 'occ-training.sqlite'))

  assert.equal((reopened.prepare('select count(*) as count from action_log where actor = ?').get(testTrainee.name) as { count: number }).count, 1, 'the old log is kept')
  reopened.close()
  await rm(dataDir, { force: true, recursive: true })
}
