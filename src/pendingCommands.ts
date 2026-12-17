import { applySessionCommand } from './session-commands/applySessionCommand'
import type { SessionActor, SessionCommand, SessionCommandType } from './session-commands/types'
import { getLessonIdentity, isSameLesson } from './runWindows'
import type { LessonIdentity } from './runWindows'
import type { OccSessionState } from './types'

// A window's own commands the server has not yet confirmed (useOccSession.ts).
// The screen shows the server's state with these applied on top, so it answers
// at once. A command whose answer is late is no longer shown (it may not have
// happened), and one the server refused or never received goes: nothing stays
// on the screen that the server did not keep (design C.3, R5).

export const NOT_SAVED_REASON = 'Not saved: no link to the training server.'

export type PendingCommand = {
  actor: SessionActor
  // Server version that includes this command; set when the server answers.
  ackVersion?: number
  command: SessionCommand
  id: string
  // The lesson and run the screen showed when the operator acted.
  identity: LessonIdentity
  // Shown on the screen before the server answers. Cleared when the answer is
  // late: the screen then shows only what the server confirmed.
  predicted: boolean
  // The server's time when it was sent: the preview is worked out at that
  // instant, so it does not shift each time the screen is drawn again.
  sentAt: number
}

// Random (fault location) or wholesale changes, the run's phase (Start,
// Pause, Resume, Complete, Stop: one server change with the clock), and a
// departure the server checks: wait for the server's result.
const UNPREDICTED_COMMANDS = new Set<SessionCommandType>([
  'LOAD_SCENARIO',
  'RESET_SCENARIO',
  'RESET_SESSION',
  'SET_SCENARIO_STATE',
  'START_SCENARIO',
  'TRAIN_DEPARTURE',
])

export function createPendingCommand(
  command: SessionCommand,
  actor: SessionActor,
  id: string,
  sentAt: number,
  identity: LessonIdentity,
): PendingCommand {
  return { actor, command, id, identity, predicted: !UNPREDICTED_COMMANDS.has(command.type), sentAt }
}

// Drops the commands the server state already includes.
export function prunePendingCommands(pending: readonly PendingCommand[], serverVersion: number) {
  return pending.filter((item) => item.ackVersion === undefined || item.ackVersion > serverVersion)
}

// What the screen shows: the server's state with this window's predicted,
// unconfirmed commands applied on top. A command made for another lesson or
// run than the one it would land on is left out (OCC-06): the server will
// refuse it.
export function getDisplayedSession(serverSession: OccSessionState, pending: readonly PendingCommand[]) {
  return pending
    .filter((item) => item.predicted)
    .reduce((current, item) => (
      isSameLesson(item.identity, getLessonIdentity(current))
        ? applySessionCommand(current, item.command, { actor: item.actor, now: item.sentAt }).session
        : current
    ), serverSession)
}
