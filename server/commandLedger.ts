import type { OccDatabase } from './database'
import type { CommandRefusalCode } from '../src/session-commands/protocol'

// The server's answer to every command id (R5, R6): one command, one effect.
// A command delivered twice (a browser or proxy repeating a request, a late
// copy after a lost reply) gets the first answer back and changes nothing. A
// window that got no answer asks what became of its command (settle): the
// server gives its record, or, if the command never arrived, records that it
// can no longer take effect, so a late copy is refused. Operator commands are
// kept in the database, so the answer survives a server restart; train
// movement patches (several a second) only in memory.

export type CommandRecord = {
  accepted: boolean
  error?: CommandRefusalCode
  reason: string | null
  sessionId: string
  // The command's type; empty when settled before it arrived.
  type: string
  // The session version that includes the command's change.
  version: number
}

export const NOT_RECEIVED_REASON = 'No answer in time. Nothing was changed.'

// Records older than a day are dropped: no window waits that long.
const KEEP_MS = 24 * 60 * 60 * 1000
const MEMORY_LIMIT = 5000
const PRUNE_EVERY = 500

// Ids are per account, so two people cannot collide.
export function getCommandKey(userId: string, commandId: string) {
  return `${userId}|${commandId}`
}

export class CommandLedger {
  private readonly db: OccDatabase
  private readonly memory = new Map<string, CommandRecord>()
  private writes = 0

  constructor(db: OccDatabase) {
    this.db = db
    db.deleteCommandOutcomesBefore(Date.now() - KEEP_MS)
  }

  get(key: string): CommandRecord | null {
    const remembered = this.memory.get(key)

    if (remembered) {
      return remembered
    }

    const stored = this.db.getCommandOutcome(key) as CommandRecord | null

    if (stored) {
      this.remember(key, stored)
    }

    return stored
  }

  // The first answer stays: a record is never replaced.
  record(key: string, record: CommandRecord, persist: boolean) {
    if (this.memory.has(key)) {
      return
    }

    this.remember(key, record)

    if (persist) {
      this.db.saveCommandOutcome(key, record, Date.now())
      this.writes += 1

      if (this.writes % PRUNE_EVERY === 0) {
        this.db.deleteCommandOutcomesBefore(Date.now() - KEEP_MS)
      }
    }
  }

  // What became of a command: its record, or (never received) a refusal kept
  // from now on.
  settle(key: string, current: { sessionId: string; version: number }): CommandRecord {
    const known = this.get(key)

    if (known) {
      return known
    }

    const notReceived: CommandRecord = {
      accepted: false,
      error: 'not_received',
      reason: NOT_RECEIVED_REASON,
      sessionId: current.sessionId,
      type: '',
      version: current.version,
    }

    this.record(key, notReceived, true)

    return notReceived
  }

  private remember(key: string, record: CommandRecord) {
    this.memory.set(key, record)

    if (this.memory.size > MEMORY_LIMIT) {
      this.memory.delete(this.memory.keys().next().value!)
    }
  }
}
