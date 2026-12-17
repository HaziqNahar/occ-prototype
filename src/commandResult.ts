import { NOT_SAVED_REASON } from './pendingCommands'

// One answer for every operator command on a monitor (train, route, call):
// Pending while it is on its way, then what became of it. A screen says
// "Command successful" only for an accepted command, "Command rejected" only
// for the server's refusal (with its one reason), and on anything else keeps
// what the server last confirmed.
//
// A command with no answer after 15 s is "Not confirmed yet" (R5): it may
// still take effect, so it cannot be sent again. The window then asks the
// server what became of it (useOccSession.ts): accepted, refused, or never
// received ("No answer in time. Nothing was changed.", after which it can
// never take effect and may be sent again).

export type CommandOutcome = {
  accepted: boolean
  // Not delivered: the server confirms it was never applied and never will be.
  notReceived?: boolean
  reason: string | null
  // No answer could be had (the window lost its link and closed): it may
  // still have taken effect.
  unconfirmed?: boolean
}

export type CommandResult =
  | { state: 'idle' }
  | { label: string; state: 'pending' }
  | { label: string; state: 'unconfirmed' }
  | { label: string; state: 'accepted' }
  | { label: string; reason: string; state: 'not-received' }
  | { label: string; reason: string; state: 'rejected' }

export const IDLE_COMMAND_RESULT: CommandResult = { state: 'idle' }

export const COMMAND_PENDING_TEXT = 'Pending'
export const COMMAND_UNCONFIRMED_TEXT = 'Not confirmed yet'
export const COMMAND_SUCCESSFUL_TEXT = 'Command successful'
export const COMMAND_REJECTED_TEXT = 'Command rejected'
export const COMMAND_REFUSED_REASON = 'Command refused.'
export const COMMAND_BUSY_REASON = 'Wait for the last command first.'
export const COMMAND_NOT_RECEIVED_REASON = 'No answer in time. Nothing was changed.'

// How long a command may wait for the server before the screen says so.
export const COMMAND_TIMEOUT_MS = 15_000

export function toCommandResult(label: string, outcome: CommandOutcome): CommandResult {
  if (outcome.accepted) {
    return { label, state: 'accepted' }
  }

  if (outcome.unconfirmed) {
    return { label, state: 'unconfirmed' }
  }

  if (outcome.notReceived) {
    return { label, reason: outcome.reason?.trim() || COMMAND_NOT_RECEIVED_REASON, state: 'not-received' }
  }

  return { label, reason: outcome.reason?.trim() || COMMAND_REFUSED_REASON, state: 'rejected' }
}

// Still on its way, or sent and not confirmed: the control stays disabled.
export function isCommandOpen(result: CommandResult) {
  return result.state === 'pending' || result.state === 'unconfirmed'
}

// The status line a dialog shows.
export function getCommandResultText(result: CommandResult) {
  switch (result.state) {
    case 'idle':
      return ''
    case 'pending':
      return `${result.label}\n${COMMAND_PENDING_TEXT}`
    case 'unconfirmed':
      return `${result.label}\n${COMMAND_UNCONFIRMED_TEXT}`
    case 'accepted':
      return `${result.label}\n${COMMAND_SUCCESSFUL_TEXT}`
    case 'not-received':
      return `${result.label}\n${result.reason}`
    case 'rejected':
      return `${result.reason}\n${COMMAND_REJECTED_TEXT}`
  }
}

export type CommandSend = () => Promise<CommandOutcome>

export type CommandRunner = {
  // Sends one command and reports Pending, then what became of it. A second
  // command while one is open (pending or not confirmed) is not sent.
  run: (label: string, send: CommandSend) => Promise<CommandOutcome>
  // Forgets the last answer (a new selection, or the dialog closed). The
  // window's own record still stops an identical command while the first is
  // open (useOccSession.ts).
  reset: () => void
  // The screen is open again (React may close and reopen it).
  attach: () => void
  // The screen closed: a late answer changes nothing on it.
  dispose: () => void
  isPending: () => boolean
}

export function createCommandRunner(
  onChange: (result: CommandResult) => void,
  { timeoutMs = COMMAND_TIMEOUT_MS }: { timeoutMs?: number } = {},
): CommandRunner {
  let sequence = 0
  let pendingId = 0
  let attached = true

  const report = (id: number, result: CommandResult) => {
    if (attached && id === sequence) {
      onChange(result)
    }
  }

  return {
    attach: () => {
      attached = true
    },
    dispose: () => {
      attached = false
    },
    isPending: () => pendingId !== 0,
    reset: () => {
      sequence += 1
      pendingId = 0
      onChange(IDLE_COMMAND_RESULT)
    },
    run: async (label, send) => {
      if (pendingId !== 0) {
        return { accepted: false, reason: COMMAND_BUSY_REASON }
      }

      sequence += 1
      const id = sequence
      pendingId = id
      report(id, { label, state: 'pending' })

      // A slow answer: say so, and keep the control disabled. The command may
      // still take effect; the answer that settles it shows when it comes.
      const timer = setTimeout(() => {
        if (pendingId === id) {
          report(id, { label, state: 'unconfirmed' })
        }
      }, timeoutMs)

      let outcome: CommandOutcome

      try {
        outcome = await send()
      } catch {
        // Nothing reached the server: it changed nothing.
        outcome = { accepted: false, notReceived: true, reason: NOT_SAVED_REASON }
      } finally {
        clearTimeout(timer)
      }

      // Still not confirmed (the window lost its link for good): stays open.
      if (pendingId === id && !outcome.unconfirmed) {
        pendingId = 0
      }

      report(id, toCommandResult(label, outcome))

      return outcome
    },
  }
}

// A SCADA control the simulator does not run: it stays on screen, disabled,
// with this reason (OCC-12, OCC-19).
export const UNAVAILABLE_REASON = 'Not available in this simulator.'
