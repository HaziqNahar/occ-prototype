import type { OccSessionState } from '../types'
import type { SessionDelta } from './sessionDelta'
import type { SessionActor, SessionCommand } from './types'

// Messages between browsers and the server (POST /api/session/commands and the
// /api/session/events stream). Each change bumps the session's version by one.

// serverNow: the server's time when the message was sent (serverTime.ts).
export type SessionSnapshotMessage = {
  serverNow?: number
  session: OccSessionState
  sessionId: string
  type: 'session:snapshot'
  version: number
}

export type SessionUpdateMessage = {
  baseVersion: number
  commandId?: string
  delta: SessionDelta
  serverNow?: number
  sessionId: string
  sourceId?: string
  type: 'session:update'
  version: number
}

export type SessionCommandRequest = {
  actor: SessionActor
  command: SessionCommand
  // Unique per command. The server applies one id once: a repeated delivery
  // gets the first answer back and changes nothing (R6).
  commandId: string
  // The loaded lesson and the run the sender's screen showed when the
  // operator acted (runWindows.ts getLessonIdentity). The server refuses the
  // command before any change when either has moved on (OCC-06). A request
  // without them (a page from an older build) is refused: "Reload the page."
  lessonKey: string
  runId: string
  sessionId?: string
  sourceId: string
}

// Why the server refused a command without looking at it.
// stale_lesson: the lesson or run changed after the operator acted.
// outdated_client: the request lacks the lesson and run (an older page).
// not_received: the command id was settled before the command arrived.
export type CommandRefusalCode = 'not_received' | 'outdated_client' | 'stale_lesson'

export type SessionCommandResponse = {
  accepted: boolean
  commandId?: string
  // The answer was kept from an earlier delivery of the same command id.
  duplicate?: boolean
  error?: CommandRefusalCode
  ok: true
  reason: string | null
  sessionId: string
  // The change this command made, also sent to every screen of the session.
  update: SessionUpdateMessage | null
  // The session version that includes this command's change.
  version: number
}

// POST /api/session/commands/settle: what became of a command whose answer
// did not arrive. The server's own record, or, when it never received the
// command, a refusal it keeps: the command can no longer take effect.
export type SettleCommandRequest = {
  commandId: string
}

export type SettleCommandResponse = SessionCommandResponse & {
  settled: true
}

// 409: the named session ended (it was reset). Carries the current session.
export type StaleSessionResponse = SessionSnapshotMessage & {
  error: 'stale_session'
  message: string
}
