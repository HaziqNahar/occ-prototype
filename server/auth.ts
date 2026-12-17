import { createHash, randomBytes, scrypt as scryptCallback, timingSafeEqual } from 'node:crypto'
import { FIRST_SIGN_IN_PASSWORD_CHANGE } from './config'
import type { OccDatabase } from './database'
import { RequestError } from './http'
import {
  getDisplayNameProblem,
  getPasswordProblem,
  getUsernameProblem,
  isUserRole,
  normalizeUsername,
} from '../src/accounts'
import type { PublicUser, UserRole } from '../src/accounts'

// Accounts and sign-in. Passwords are stored as scrypt hashes; a sign-in gives
// the browser a random token, of which only a SHA-256 hash is stored.

const TOKEN_LIFETIME_MS = 7 * 24 * 60 * 60 * 1000
const MAX_FAILED_SIGN_INS = 5
const LOCKOUT_MS = 30_000
const SCRYPT_KEY_LENGTH = 64

function scrypt(password: string, salt: Buffer) {
  return new Promise<Buffer>((resolve, reject) => {
    scryptCallback(password, salt, SCRYPT_KEY_LENGTH, (error, key) => (error ? reject(error) : resolve(key)))
  })
}

export async function hashPassword(password: string) {
  const salt = randomBytes(16)

  return `scrypt$${salt.toString('base64')}$${(await scrypt(password, salt)).toString('base64')}`
}

export async function verifyPassword(password: string, stored: string) {
  const [scheme, salt, hash] = stored.split('$')

  if (scheme !== 'scrypt' || !salt || !hash) {
    return false
  }

  const expected = Buffer.from(hash, 'base64')
  const actual = await scrypt(password, Buffer.from(salt, 'base64'))

  return actual.length === expected.length && timingSafeEqual(actual, expected)
}

function hashToken(token: string) {
  return createHash('sha256').update(token).digest('hex')
}

function check(problem: string | null) {
  if (problem) {
    throw new RequestError(problem)
  }
}

export type NewAccount = {
  admin?: boolean
  id: string
  name: string
  password: string
  role: UserRole
}

export class AuthService {
  private readonly db: OccDatabase
  private readonly failures = new Map<string, { count: number; lockedUntil: number }>()
  // The first sign-in rule (config.ts); tests turn it on here.
  readonly firstSignInChange: boolean

  constructor(db: OccDatabase, { firstSignInChange = FIRST_SIGN_IN_PASSWORD_CHANGE }: { firstSignInChange?: boolean } = {}) {
    this.db = db
    this.firstSignInChange = firstSignInChange
    db.deleteExpiredTokens()
  }

  // An account as the pages see it: the stored first sign-in mark counts
  // only while the rule is on, so turning it off frees every account.
  private present(user: PublicUser): PublicUser {
    return { ...user, mustChangePassword: this.firstSignInChange && user.mustChangePassword === true }
  }

  needsSetup() {
    return this.db.countUsers() === 0
  }

  // The first account: an admin trainer. Only possible while there are no accounts.
  async setup(account: Omit<NewAccount, 'admin' | 'role'>) {
    if (!this.needsSetup()) {
      throw new RequestError('The first trainer has already been set up. Sign in instead.', 409)
    }

    // The admin chose this password: no first sign-in change.
    const user = await this.createAccount({ ...account, admin: true, role: 'trainer' }, { setByAdmin: false })

    return { token: this.issueToken(user.id), user: this.present(user) }
  }

  async signIn(username: string, password: string) {
    const id = normalizeUsername(username)
    const failure = this.failures.get(id)

    if (failure && failure.lockedUntil > Date.now()) {
      throw new RequestError('Too many wrong passwords. Wait 30 seconds and try again.', 429)
    }

    const stored = this.db.getUser(id)
    const valid = stored ? await verifyPassword(password, stored.passwordHash) : false

    if (!stored || !valid || stored.user.disabled) {
      const count = (failure?.count ?? 0) + 1

      this.failures.set(id, { count, lockedUntil: count >= MAX_FAILED_SIGN_INS ? Date.now() + LOCKOUT_MS : 0 })
      throw new RequestError(
        stored?.user.disabled && valid ? 'This account is switched off. Ask an admin trainer.' : 'Wrong username or password.',
        401,
      )
    }

    this.failures.delete(id)

    return { token: this.issueToken(id), user: this.present(stored.user) }
  }

  signOut(token: string) {
    this.db.deleteToken(hashToken(token))
  }

  authenticate(token: string | null | undefined): PublicUser | null {
    const user = token ? this.db.findTokenUser(hashToken(token)) : null

    return user ? this.present(user) : null
  }

  listUsers() {
    return this.db.listUsers().map((user) => this.present(user))
  }

  // Anyone signed in changes their own password, giving the current one. This
  // sign-in (shared by the windows of this browser) stays; every other ends.
  async changeOwnPassword(user: PublicUser, token: string, currentPassword: string, newPassword: string) {
    const stored = this.db.getUser(user.id)

    if (!stored || !(await verifyPassword(currentPassword, stored.passwordHash))) {
      throw new RequestError('The current password is wrong.', 400)
    }

    check(getPasswordProblem(newPassword))

    if (newPassword === currentPassword) {
      throw new RequestError('Choose a password different from the current one.')
    }

    this.db.updateUser(user.id, { mustChangePassword: false, passwordHash: await hashPassword(newPassword) })
    this.db.deleteOtherUserTokens(user.id, hashToken(token))

    return this.present(this.db.getUser(user.id)!.user)
  }

  async createAccount(account: NewAccount, { setByAdmin = true }: { setByAdmin?: boolean } = {}) {
    const id = normalizeUsername(account.id)

    check(getUsernameProblem(id))
    check(getDisplayNameProblem(account.name))
    check(getPasswordProblem(account.password))

    if (!isUserRole(account.role)) {
      throw new RequestError('Role must be trainer or trainee.')
    }

    if (this.db.getUser(id)) {
      throw new RequestError(`The username ${id} is already taken.`, 409)
    }

    this.db.insertUser(
      { admin: account.role === 'trainer' && account.admin === true, id, name: account.name.trim(), role: account.role },
      await hashPassword(account.password),
      setByAdmin && this.firstSignInChange,
    )

    return this.present(this.db.getUser(id)!.user)
  }

  // Admin changes to an account. A new password or switching an account off
  // signs it out everywhere. Admins cannot lock themselves out.
  async updateAccount(admin: PublicUser, id: string, changes: { admin?: boolean; disabled?: boolean; name?: string; password?: string }) {
    const stored = this.db.getUser(normalizeUsername(id))

    if (!stored) {
      throw new RequestError('No such account.', 404)
    }

    const user = stored.user

    if (changes.name !== undefined) {
      check(getDisplayNameProblem(changes.name))
    }

    if (changes.password !== undefined) {
      check(getPasswordProblem(changes.password))
    }

    if (user.id === admin.id && (changes.disabled === true || changes.admin === false)) {
      throw new RequestError('You cannot switch off your own account or your own admin rights.')
    }

    if (changes.admin === true && user.role !== 'trainer') {
      throw new RequestError('Only trainers can be admins.')
    }

    this.db.updateUser(user.id, {
      admin: changes.admin,
      disabled: changes.disabled,
      // A password the admin sets for someone else is theirs to change at
      // the next sign-in, while the rule is on.
      mustChangePassword: changes.password === undefined ? undefined : this.firstSignInChange && user.id !== admin.id,
      name: changes.name?.trim(),
      passwordHash: changes.password === undefined ? undefined : await hashPassword(changes.password),
    })

    if (changes.password !== undefined || changes.disabled === true) {
      this.db.deleteUserTokens(user.id)
    }

    return this.present(this.db.getUser(user.id)!.user)
  }

  private issueToken(userId: string) {
    const token = randomBytes(32).toString('base64url')

    this.db.insertToken(hashToken(token), userId, new Date(Date.now() + TOKEN_LIFETIME_MS).toISOString())

    return token
  }
}
