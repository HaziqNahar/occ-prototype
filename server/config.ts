import path from 'node:path'

// Backend settings, read once at start-up from environment variables.
export const PORT = Number(process.env.OCC_BACKEND_PORT ?? process.env.PORT ?? 8787)
export const HOST = process.env.OCC_BACKEND_HOST ?? '127.0.0.1'
export const MAX_BODY_BYTES = 1024 * 1024

// Runtime data (database, migrated legacy files) defaults to server/data next to
// the source tree; the bundled LAN build is started from the project folder too.
export const DATA_DIR = process.env.OCC_BACKEND_DATA_DIR
  ? path.resolve(process.env.OCC_BACKEND_DATA_DIR)
  : path.resolve(process.cwd(), 'server', 'data')

export const DATABASE_FILE = path.join(DATA_DIR, 'occ-training.sqlite')
export const LEGACY_SESSION_FILE = path.join(DATA_DIR, 'session.json')
export const LEGACY_REPORTS_FILE = path.join(DATA_DIR, 'reports.ndjson')

// The built app (npm run build). The LAN host serves it on the same port as the
// API, so the PCs need one address and the firewall one port.
export const STATIC_DIR = process.env.OCC_STATIC_DIR
  ? path.resolve(process.env.OCC_STATIC_DIR)
  : path.resolve(process.cwd(), 'dist')

// Daily copies of the database; the newest BACKUP_KEEP are kept.
export const BACKUP_DIR = process.env.OCC_BACKUP_DIR
  ? path.resolve(process.env.OCC_BACKUP_DIR)
  : path.join(DATA_DIR, 'backups')
export const BACKUP_KEEP = Math.max(1, Number(process.env.OCC_BACKUP_KEEP ?? 14) || 14)
export const BACKUP_INTERVAL_MS = 24 * 60 * 60 * 1000

export const MAX_TRANSPORT_EVENTS = 80
// A window that hears nothing for 12 s (two missed beats) shows the link as lost.
export const SSE_HEARTBEAT_MS = 5_000

// First sign-in rule: when on, a password an admin sets (a new account or a
// reset) must be changed by its owner at their next sign-in. Off by default:
// the initial-password policy is not decided yet. Only passwords an admin
// sets while the rule is on are marked, so turning it on never locks out an
// existing account, and turning it off lifts the rule from everyone.
//   OCC_FIRST_SIGN_IN_PASSWORD_CHANGE=on
export const FIRST_SIGN_IN_PASSWORD_CHANGE = /^(1|on|true|yes)$/i.test(process.env.OCC_FIRST_SIGN_IN_PASSWORD_CHANGE ?? '')
