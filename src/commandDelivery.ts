import { COMMAND_NOT_RECEIVED_REASON, COMMAND_TIMEOUT_MS } from './commandResult'
import type { CommandOutcome } from './commandResult'
import { createPendingCommand } from './pendingCommands'
import type { PendingCommand } from './pendingCommands'
import { getLessonIdentity, isSameLesson } from './runWindows'
import type { SessionSnapshotMessage, SessionUpdateMessage } from './session-commands/protocol'
import { STALE_LESSON_REASON } from './session-commands/runGuards'
import type { SessionActor, SessionCommand } from './session-commands/types'
import type { CommandSendResult, OccSessionClient } from './sessionClient'
import type { OccSessionState } from './types'

// How one window delivers its commands (useOccSession.ts), apart from React so
// it can be tested on its own (scripts/tests/commandDelivery.test.ts).
//
// - Each command carries its own id and the lesson and run the screen showed
//   when the operator acted (runWindows.ts). The server refuses one meant for
//   an earlier lesson or run before any change (OCC-06), and applies one id
//   once (R6).
// - Commands go one at a time, in the order they were made. The next waits
//   until every one before it is settled.
// - The same command for the same lesson while the first is still open (a
//   double click, a dialog reopened) gets the first's answer; it is not sent.
// - No answer in time (the link or the server failed, or the answer is late):
//   the command may or may not have taken effect, so it is never called
//   refused and never sent again. The screen stops showing it, and the window
//   asks the server what became of it, by its id, until the server answers:
//   accepted, refused, or never received (then it can never take effect).
// - A command whose turn does not come in time was never sent: nothing changed.

export type DeliveryClient = Pick<OccSessionClient, 'fetchSnapshot' | 'sendCommand' | 'settleCommand'>

export type DeliveryHost = {
  // The window's current link to the server; null once it closed.
  getClient: () => DeliveryClient | null
  // What the screen shows now (the server's state and this window's own
  // predicted commands).
  getDisplay: () => OccSessionState
  // The server session the window shows, and its version.
  getServer: () => { sessionId: string | null; version: number }
  // This window's not-yet-confirmed commands.
  addPending: (pending: PendingCommand) => void
  removePending: (pending: PendingCommand) => void
  // A pending command changed (predicted cleared, acknowledged): redraw.
  refresh: () => void
  applySnapshot: (message: SessionSnapshotMessage) => void
  applyUpdate: (message: SessionUpdateMessage) => void
  onSignedOut: () => void
  now: () => number
}

export type DeliveryTiming = {
  // How long a command waits for its turn, or for the server's answer,
  // before the window asks what became of it.
  answerMs: number
  // How often it asks again while the link is down.
  settleRetryMs: number
}

export const DEFAULT_DELIVERY_TIMING: DeliveryTiming = { answerMs: COMMAND_TIMEOUT_MS, settleRetryMs: 2000 }

export const SIGNED_OUT_REASON = 'You have been signed out. Sign in again.'

function createCommandId() {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID()
  }

  return `${Date.now()}-${Math.random().toString(16).slice(2)}-${Math.random().toString(16).slice(2)}`
}

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

// The promise's value, or null once `ms` has passed.
async function within<T>(promise: Promise<T>, ms: number): Promise<T | null> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), ms)
  })

  try {
    return await Promise.race([promise, timeout])
  } finally {
    clearTimeout(timer)
  }
}

const never = new Promise<never>(() => undefined)

export type CommandDelivery = ReturnType<typeof createCommandDelivery>

export function createCommandDelivery(host: DeliveryHost, timing: DeliveryTiming = DEFAULT_DELIVERY_TIMING) {
  let queue: Promise<unknown> = Promise.resolve()
  const open = new Map<string, Promise<CommandOutcome>>()

  // The server's answer to one command: its reply, or what a settle found.
  const takeAnswer = (client: DeliveryClient, pending: PendingCommand, result: CommandSendResult): CommandOutcome => {
    if (result.signedOut) {
      host.removePending(pending)
      host.onSignedOut()

      return { accepted: false, reason: SIGNED_OUT_REASON }
    }

    if (result.stale) {
      host.removePending(pending)
      host.applySnapshot(result.snapshot)

      return { accepted: false, reason: result.snapshot.message }
    }

    if (result.refused) {
      host.removePending(pending)

      return { accepted: false, reason: result.reason }
    }

    const { response } = result

    if (response.update) {
      host.applyUpdate(response.update)
    }

    if (response.error === 'not_received') {
      host.removePending(pending)

      return { accepted: false, notReceived: true, reason: response.reason ?? COMMAND_NOT_RECEIVED_REASON }
    }

    // Made for an earlier lesson or run: this window is behind. It catches up
    // with the server's whole session (OCC-06).
    if (response.error === 'stale_lesson') {
      void client.fetchSnapshot().catch(() => undefined)
    }

    if (response.sessionId === host.getServer().sessionId && response.accepted) {
      pending.ackVersion = response.version
      host.refresh()
    } else {
      host.removePending(pending)
    }

    return { accepted: response.accepted, reason: response.reason }
  }

  // Asks the server what became of a command until it answers; null if the
  // window closed first.
  const settle = async (client: DeliveryClient, commandId: string): Promise<CommandSendResult | null> => {
    for (;;) {
      if (host.getClient() !== client) {
        return null
      }

      try {
        const answer = await client.settleCommand(commandId)

        return answer.signedOut ? { signedOut: true } : { response: answer.response }
      } catch {
        await wait(timing.settleRetryMs)
      }
    }
  }

  const deliver = async (client: DeliveryClient, pending: PendingCommand, sessionId: string | undefined, turn: Promise<unknown>): Promise<CommandOutcome> => {
    // Its turn did not come in time (a command before it is not settled; the
    // link is down): it was never sent, so nothing changed.
    if (await within(turn.then(() => true), timing.answerMs) === null) {
      host.removePending(pending)

      return { accepted: false, notReceived: true, reason: COMMAND_NOT_RECEIVED_REASON }
    }

    // A movement patch worked out for a lesson or run the window no longer
    // shows is dropped unsent.
    if (pending.command.type === 'SIM_UPDATE' && !isSameLesson(pending.identity, getLessonIdentity(host.getDisplay()))) {
      host.removePending(pending)

      return { accepted: false, reason: STALE_LESSON_REASON }
    }

    const reply = client.sendCommand({
      actor: pending.actor,
      command: pending.command,
      commandId: pending.id,
      ...pending.identity,
      sessionId,
    }).then((result): CommandSendResult | null => result, () => null)
    const answer = await within(reply, timing.answerMs)

    if (answer) {
      return takeAnswer(client, pending, answer)
    }

    // No answer. The screen stops showing the command (it may not have
    // happened) and the window asks the server, by its id. A late reply to
    // the request itself is as good as the server's record.
    pending.predicted = false
    host.refresh()

    const settled = await Promise.race([reply.then((result) => result ?? never), settle(client, pending.id)])

    if (!settled) {
      host.removePending(pending)

      return { accepted: false, reason: null, unconfirmed: true }
    }

    return takeAnswer(client, pending, settled)
  }

  return {
    // Sends one command made by `actor` on what the screen shows now.
    send: (command: SessionCommand, actor: SessionActor): Promise<CommandOutcome> => {
      const client = host.getClient()

      if (!client) {
        return Promise.resolve({ accepted: false, reason: 'Sign in first.' })
      }

      // The lesson and run the operator saw when they acted.
      const identity = getLessonIdentity(host.getDisplay())
      const sessionId = host.getServer().sessionId ?? undefined
      const sameKey = command.type === 'SIM_UPDATE' ? null : JSON.stringify([sessionId, identity, actor.id ?? actor.name, command])
      const already = sameKey ? open.get(sameKey) : undefined

      if (already) {
        return already
      }

      const pending = createPendingCommand(command, actor, createCommandId(), host.now(), identity)

      host.addPending(pending)

      const turn = queue
      const outcome = deliver(client, pending, sessionId, turn)

      queue = Promise.all([turn, outcome]).then(() => undefined, () => undefined)

      if (sameKey) {
        open.set(sameKey, outcome)
        void outcome.finally(() => open.delete(sameKey))
      }

      return outcome
    },
  }
}
