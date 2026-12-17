import assert from 'node:assert/strict'
import { createCommandDelivery } from '../../src/commandDelivery'
import type { DeliveryClient } from '../../src/commandDelivery'
import { COMMAND_NOT_RECEIVED_REASON } from '../../src/commandResult'
import type { PendingCommand } from '../../src/pendingCommands'
import { getLessonIdentity } from '../../src/runWindows'
import type { SessionCommandRequest, SessionCommandResponse } from '../../src/session-commands/protocol'
import { STALE_LESSON_REASON } from '../../src/session-commands/runGuards'
import type { SessionActor } from '../../src/session-commands/types'
import type { CommandSendResult, CommandSettleResult } from '../../src/sessionClient'
import { createInitialSession } from '../../src/sessionState'
import type { OccSessionState } from '../../src/types'

// How one window delivers its commands (commandDelivery.ts, R5 and R6): each
// carries its id and the lesson it was made on; no answer in time is never
// called refused and never sent twice; the window asks the server what became
// of it until it answers. With a stand-in for the server link.

const trainee: SessionActor = { id: 'alex.tan', name: 'Alex Tan', role: 'trainee' }
const timing = { answerMs: 30, settleRetryMs: 10 }
const tick = (ms = 0) => new Promise((resolve) => setTimeout(resolve, ms))

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (error: unknown) => void
  const promise = new Promise<T>((ok, fail) => {
    resolve = ok
    reject = fail
  })

  return { promise, reject, resolve }
}

const answer = (request: SessionCommandRequest, fields: Partial<SessionCommandResponse> = {}): CommandSendResult => ({
  response: { accepted: true, commandId: request.commandId, ok: true, reason: null, sessionId: 'S1', update: null, version: 5, ...fields },
})
const settled = (fields: Partial<SessionCommandResponse> = {}): CommandSettleResult => ({
  response: { accepted: true, ok: true, reason: null, sessionId: 'S1', settled: true, update: null, version: 5, ...fields },
})

function setup() {
  let display: OccSessionState = createInitialSession()
  const sent: SessionCommandRequest[] = []
  const settles: string[] = []
  const replies: Array<ReturnType<typeof deferred<CommandSendResult>>> = []
  let settleAnswer: (commandId: string, attempt: number) => Promise<CommandSettleResult> = () => new Promise(() => undefined)
  let snapshots = 0
  let pending: PendingCommand[] = []
  const client: DeliveryClient = {
    fetchSnapshot: async () => {
      snapshots += 1
    },
    sendCommand: (request) => {
      const reply = deferred<CommandSendResult>()

      sent.push(request as SessionCommandRequest)
      replies.push(reply)

      return reply.promise
    },
    settleCommand: (commandId) => {
      settles.push(commandId)

      return settleAnswer(commandId, settles.filter((id) => id === commandId).length)
    },
  }
  let current: DeliveryClient | null = client
  const delivery = createCommandDelivery({
    addPending: (item) => {
      pending = [...pending, item]
    },
    applySnapshot: () => undefined,
    applyUpdate: () => undefined,
    getClient: () => current,
    getDisplay: () => display,
    getServer: () => ({ sessionId: 'S1', version: 4 }),
    now: () => 0,
    onSignedOut: () => undefined,
    refresh: () => undefined,
    removePending: (item) => {
      pending = pending.filter((other) => other !== item)
    },
  }, timing)

  return {
    shownIdentity: () => getLessonIdentity(display),
    close: () => {
      current = null
    },
    delivery,
    pending: () => pending,
    replies,
    sent,
    setDisplay: (next: OccSessionState) => {
      display = next
    },
    setSettle: (next: typeof settleAnswer) => {
      settleAnswer = next
    },
    settles,
    snapshots: () => snapshots,
  }
}

const hold = { detail: 'Train hold request', trainId: '336', type: 'TRAIN_HOLD' } as const

// Every command names its id and the lesson and run its screen showed.
{
  const window = setup()
  const outcome = window.delivery.send(hold, trainee)

  await tick()
  assert.equal(window.sent.length, 1)
  assert.deepEqual({ lessonKey: window.sent[0].lessonKey, runId: window.sent[0].runId }, window.shownIdentity())
  assert.ok(window.sent[0].commandId)
  window.replies[0].resolve(answer(window.sent[0]))
  assert.deepEqual(await outcome, { accepted: true, reason: null })
  assert.equal(window.pending()[0].ackVersion, 5)
}

// Late acceptance: no reply in time. The screen stops showing the command,
// the window asks the server by its id, and shows the server's answer. It is
// sent once.
{
  const window = setup()

  window.setSettle(async () => settled({ accepted: true }))

  const outcome = window.delivery.send(hold, trainee)

  await tick(5)
  assert.equal(window.pending()[0].predicted, true)
  assert.deepEqual(await outcome, { accepted: true, reason: null })
  assert.equal(window.sent.length, 1, 'never sent twice')
  assert.deepEqual(window.settles, [window.sent[0].commandId])
  assert.equal(window.pending()[0].predicted, false, 'not shown while unconfirmed')
}

// The late reply to the request itself settles it too.
{
  const window = setup()
  const outcome = window.delivery.send(hold, trainee)

  await tick(timing.answerMs + 10)
  window.replies[0].resolve(answer(window.sent[0], { accepted: true }))
  assert.equal((await outcome).accepted, true)
}

// Late refusal: shown as the server's refusal, with its reason.
{
  const window = setup()

  window.setSettle(async () => settled({ accepted: false, reason: 'The run is paused.' }))
  assert.deepEqual(await window.delivery.send(hold, trainee), { accepted: false, reason: 'The run is paused.' })
  assert.deepEqual(window.pending(), [], 'a refused command leaves the screen')
}

// Never received: the server says so (and will refuse a late copy). Nothing
// changed, and the operator may send it again.
{
  const window = setup()

  window.setSettle(async () => settled({ accepted: false, error: 'not_received', reason: COMMAND_NOT_RECEIVED_REASON }))
  assert.deepEqual(await window.delivery.send(hold, trainee), { accepted: false, notReceived: true, reason: COMMAND_NOT_RECEIVED_REASON })
  assert.deepEqual(window.pending(), [])
}

// The link is down: the request fails at once and the settle fails until the
// link is back; then the server's answer.
{
  const window = setup()

  window.setSettle(async (_id, attempt) => {
    if (attempt < 3) {
      throw new Error('offline')
    }

    return settled({ accepted: true })
  })

  const outcome = window.delivery.send(hold, trainee)

  await tick()
  window.replies[0].reject(new Error('offline'))
  assert.equal((await outcome).accepted, true)
  assert.equal(window.settles.length, 3)
  assert.equal(window.sent.length, 1)
}

// The same command while the first is open (double click, dialog reopened):
// the first's answer; it is not sent again. A different command is.
{
  const window = setup()
  const first = window.delivery.send(hold, trainee)
  const second = window.delivery.send({ ...hold }, trainee)

  assert.equal(first, second)
  await tick()
  window.replies[0].resolve(answer(window.sent[0]))
  await first
  assert.equal(window.sent.length, 1)

  const after = window.delivery.send(hold, trainee)

  await tick()
  assert.equal(window.sent.length, 2, 'once answered, the operator may send it again')
  window.replies[1].resolve(answer(window.sent[1]))
  await after
}

// Different commands in quick succession: in order, one at a time, each sent once.
{
  const window = setup()
  const first = window.delivery.send(hold, trainee)
  const second = window.delivery.send({ trainId: '336', type: 'TRAIN_DEPARTURE' }, trainee)

  await tick()
  assert.deepEqual(window.sent.map((request) => request.command.type), ['TRAIN_HOLD'], 'the second waits for the first')
  window.replies[0].resolve(answer(window.sent[0]))
  await first
  await tick()
  assert.deepEqual(window.sent.map((request) => request.command.type), ['TRAIN_HOLD', 'TRAIN_DEPARTURE'])
  window.replies[1].resolve(answer(window.sent[1], { accepted: false, reason: 'No route.' }))
  assert.deepEqual(await second, { accepted: false, reason: 'No route.' })
}

// A command whose turn does not come in time (the one before it cannot be
// settled: the server is unreachable) was never sent: nothing changed.
{
  const window = setup()

  window.setSettle(async () => {
    throw new Error('offline')
  })

  const first = window.delivery.send(hold, trainee)
  const second = await window.delivery.send({ trainId: '336', type: 'TRAIN_DEPARTURE' }, trainee)

  assert.deepEqual(second, { accepted: false, notReceived: true, reason: COMMAND_NOT_RECEIVED_REASON })
  assert.equal(window.sent.length, 1, 'the second was never sent')

  // The window closes while still asking: the first stays not confirmed.
  window.close()
  assert.deepEqual(await first, { accepted: false, reason: null, unconfirmed: true })
}

// OCC-06: a movement patch worked out for a lesson the window no longer shows
// is dropped unsent; a refusal for an earlier lesson makes the window catch up.
{
  const window = setup()
  const blocker = window.delivery.send(hold, trainee)
  const patch = window.delivery.send({ patch: { trains: [{ id: '317', x: 1 }] }, type: 'SIM_UPDATE' }, trainee)

  window.setDisplay({ ...createInitialSession(), scenarioRevision: 9 })
  await tick()
  window.replies[0].resolve(answer(window.sent[0]))
  await blocker
  assert.deepEqual(await patch, { accepted: false, reason: STALE_LESSON_REASON })
  assert.equal(window.sent.length, 1)

  const stale = window.delivery.send(hold, trainee)

  await tick()
  window.replies[1].resolve(answer(window.sent[1], { accepted: false, error: 'stale_lesson', reason: STALE_LESSON_REASON }))
  assert.deepEqual(await stale, { accepted: false, reason: STALE_LESSON_REASON })
  assert.equal(window.snapshots(), 1)
}

// Turned down before it was looked at (another trainee's exercise): the reason.
{
  const window = setup()
  const outcome = window.delivery.send(hold, trainee)

  await tick()
  window.replies[0].resolve({ reason: 'That is another trainee\'s exercise.', refused: true })
  assert.deepEqual(await outcome, { accepted: false, reason: 'That is another trainee\'s exercise.' })
  assert.deepEqual(window.pending(), [])
}
