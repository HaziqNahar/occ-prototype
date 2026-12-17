import assert from 'node:assert/strict'
import {
  COMMAND_BUSY_REASON,
  COMMAND_NOT_RECEIVED_REASON,
  COMMAND_REFUSED_REASON,
  createCommandRunner,
  getCommandResultText,
  toCommandResult,
} from '../../src/commandResult'
import type { CommandOutcome, CommandResult } from '../../src/commandResult'
import { NOT_SAVED_REASON } from '../../src/pendingCommands'
import { applySessionCommand } from '../../src/session-commands/applySessionCommand'
import { applyTrainHold, confirmDoorCommand } from '../../src/session-commands/lineMapCommands'
import { createTrainingScenarioStartSession } from '../../src/trainingScenarios'
import { getMonitorCommandBlockedReason } from '../../src/session-commands/runGuards'
import { getRunWindowsKey, getSessionRunId } from '../../src/runWindows'
import { createInitialSession } from '../../src/sessionState'

// The one command-result handler (OCC-03, 04, 05, 12, 13): Pending while a
// command is on its way, then the server's answer. "Command successful" only
// for an accepted command; a refusal shows the server's one reason.

const deferred = () => {
  let resolve!: (outcome: CommandOutcome) => void
  let reject!: (error: unknown) => void
  const promise = new Promise<CommandOutcome>((ok, fail) => {
    resolve = ok
    reject = fail
  })

  return { promise, reject, resolve }
}
const tick = () => new Promise((resolve) => setTimeout(resolve, 0))

// The texts a dialog shows.
assert.equal(getCommandResultText({ state: 'idle' }), '')
assert.equal(getCommandResultText({ label: 'ITAMA not authorised preparation request', state: 'pending' }), 'ITAMA not authorised preparation request\nPending')
assert.equal(getCommandResultText({ label: 'Train hold request', state: 'accepted' }), 'Train hold request\nCommand successful')
assert.equal(getCommandResultText({ label: 'x', reason: 'Not this train. Use 336.', state: 'rejected' }), 'Not this train. Use 336.\nCommand rejected')
assert.deepEqual(toCommandResult('x', { accepted: false, reason: null }), { label: 'x', reason: COMMAND_REFUSED_REASON, state: 'rejected' })
assert.deepEqual(toCommandResult('x', { accepted: true, reason: null }), { label: 'x', state: 'accepted' })
// R5: no answer yet is not a refusal; never received says nothing changed.
assert.equal(getCommandResultText({ label: 'Train hold request', state: 'unconfirmed' }), 'Train hold request\nNot confirmed yet')
assert.deepEqual(toCommandResult('x', { accepted: false, notReceived: true, reason: COMMAND_NOT_RECEIVED_REASON }), { label: 'x', reason: COMMAND_NOT_RECEIVED_REASON, state: 'not-received' })
assert.equal(getCommandResultText(toCommandResult('Train hold request', { accepted: false, notReceived: true, reason: null })), 'Train hold request\nNo answer in time. Nothing was changed.')
assert.deepEqual(toCommandResult('x', { accepted: false, reason: null, unconfirmed: true }), { label: 'x', state: 'unconfirmed' })

// A refusal (wrong train): Pending, then the reason. Never "Command successful".
{
  const seen: CommandResult[] = []
  const runner = createCommandRunner((result) => seen.push(result))
  const answer = deferred()
  const outcome = runner.run('ITAMA not authorised preparation request', () => answer.promise)

  assert.equal(seen.at(-1)?.state, 'pending')
  assert.equal(runner.isPending(), true)
  answer.resolve({ accepted: false, reason: 'Not this train. Use 336.' })
  assert.deepEqual(await outcome, { accepted: false, reason: 'Not this train. Use 336.' })
  assert.equal(getCommandResultText(seen.at(-1)!), 'Not this train. Use 336.\nCommand rejected')
  assert.equal(seen.some((result) => result.state === 'accepted'), false)
  assert.equal(runner.isPending(), false)
}

// Accepted: Pending, then Command successful.
{
  const seen: CommandResult[] = []
  const runner = createCommandRunner((result) => seen.push(result))

  assert.equal((await runner.run('Train hold request', async () => ({ accepted: true, reason: null }))).accepted, true)
  assert.deepEqual(seen.map((result) => result.state), ['pending', 'accepted'])
}

// A double Confirm: the second is not sent while the first waits.
{
  const runner = createCommandRunner(() => undefined)
  const answer = deferred()
  let sends = 0
  const first = runner.run('Departure', () => {
    sends += 1
    return answer.promise
  })
  const second = await runner.run('Departure', async () => {
    sends += 1
    return { accepted: true, reason: null }
  })

  assert.deepEqual(second, { accepted: false, reason: COMMAND_BUSY_REASON })
  answer.resolve({ accepted: true, reason: null })
  await first
  assert.equal(sends, 1)
}

// The send itself fails before reaching the server: not saved, nothing changed. Never "rejected".
{
  const seen: CommandResult[] = []
  const runner = createCommandRunner((result) => seen.push(result))
  const outcome = await runner.run('Call', async () => {
    throw new Error('offline')
  })

  assert.deepEqual(outcome, { accepted: false, notReceived: true, reason: NOT_SAVED_REASON })
  assert.equal(seen.at(-1)?.state, 'not-received')
  assert.equal(getCommandResultText(seen.at(-1)!).includes('rejected'), false)
}

// R5: a slow answer says "Not confirmed yet", never "rejected", and keeps the
// control closed (no second send). A late acceptance then shows.
{
  const seen: CommandResult[] = []
  const runner = createCommandRunner((result) => seen.push(result), { timeoutMs: 5 })
  const answer = deferred()
  const outcome = runner.run('Departure', () => answer.promise)

  await new Promise((resolve) => setTimeout(resolve, 20))
  assert.deepEqual(seen.at(-1), { label: 'Departure', state: 'unconfirmed' })
  assert.equal(seen.some((result) => result.state === 'rejected'), false)
  assert.equal(runner.isPending(), true, 'still open: Apply stays disabled')
  assert.deepEqual(await runner.run('Departure', async () => ({ accepted: true, reason: null })), { accepted: false, reason: COMMAND_BUSY_REASON }, 'no duplicate')
  answer.resolve({ accepted: true, reason: null })
  await outcome
  assert.equal(seen.at(-1)?.state, 'accepted')
  assert.equal(runner.isPending(), false)
}

// R5: a late refusal shows as the server's refusal.
{
  const seen: CommandResult[] = []
  const runner = createCommandRunner((result) => seen.push(result), { timeoutMs: 5 })
  const answer = deferred()
  const outcome = runner.run('Train hold request', () => answer.promise)

  await new Promise((resolve) => setTimeout(resolve, 20))
  assert.equal(seen.at(-1)?.state, 'unconfirmed')
  answer.resolve({ accepted: false, reason: 'The run is paused.' })
  await outcome
  assert.equal(getCommandResultText(seen.at(-1)!), 'The run is paused.\nCommand rejected')
}

// R5: settled as never received: says nothing changed, and the control opens again.
{
  const seen: CommandResult[] = []
  const runner = createCommandRunner((result) => seen.push(result), { timeoutMs: 5 })
  const answer = deferred()
  const outcome = runner.run('Train hold request', () => answer.promise)

  await new Promise((resolve) => setTimeout(resolve, 20))
  answer.resolve({ accepted: false, notReceived: true, reason: COMMAND_NOT_RECEIVED_REASON })
  await outcome
  assert.equal(seen.at(-1)?.state, 'not-received')
  assert.equal(runner.isPending(), false)
}

// An answer that never came (the window lost its link for good): stays not confirmed and closed.
{
  const seen: CommandResult[] = []
  const runner = createCommandRunner((result) => seen.push(result), { timeoutMs: 5 })

  await runner.run('Train hold request', async () => ({ accepted: false, reason: null, unconfirmed: true }))
  assert.equal(seen.at(-1)?.state, 'unconfirmed')
  assert.equal(runner.isPending(), true)
}

// A closed dialog: a late answer changes nothing on it. A newer selection wins.
{
  const seen: CommandResult[] = []
  const runner = createCommandRunner((result) => seen.push(result))
  const answer = deferred()
  const outcome = runner.run('Route Set', () => answer.promise)

  runner.dispose()
  answer.resolve({ accepted: true, reason: null })
  await outcome
  assert.deepEqual(seen.map((result) => result.state), ['pending'])

  runner.attach()
  const later = deferred()
  const next = runner.run('Route Unset', () => later.promise)

  runner.reset()
  later.resolve({ accepted: false, reason: 'No.' })
  await next
  await tick()
  assert.equal(seen.at(-1)?.state, 'idle')
}

// OCC-13: calls cannot be sent before Start, while paused or after the end;
// the dialog says why (the server's phase guard agrees).
{
  const trainer = { actor: { name: 'Trainer', role: 'trainer' as const } }
  const idle = createInitialSession()
  const loaded = applySessionCommand(idle, {
    duration: '15:00',
    incident: 'Door fault',
    kind: 'DOOR_FAULT',
    timetableName: 'NEL_OTES_Weekday_03',
    trainingMode: 'PRACTICE',
    type: 'LOAD_SCENARIO',
  }, { ...trainer, now: Date.UTC(2030, 0, 1, 2) }).session
  const started = applySessionCommand(loaded, { type: 'START_SCENARIO' }, { ...trainer, now: Date.UTC(2030, 0, 1, 2) }).session
  const paused = applySessionCommand(started, { state: 'PAUSE', type: 'SET_SCENARIO_STATE' }, { ...trainer, now: Date.UTC(2030, 0, 1, 2, 1) }).session
  const call = { request: { messageId: 'x', note: '' }, type: 'LOG_CALL' } as const

  assert.equal(getMonitorCommandBlockedReason(loaded), 'The run has not started.')
  assert.equal(applySessionCommand(loaded, call, { actor: { name: 'Alex', role: 'trainee' } }).accepted, false)
  assert.equal(getMonitorCommandBlockedReason(started), null)
  assert.equal(getMonitorCommandBlockedReason(paused), 'The run is paused.')

  // OCC-06: the windows key changes on load, Stop and another trainee; not on Start or Pause.
  assert.notEqual(getRunWindowsKey(idle), getRunWindowsKey(loaded))
  assert.equal(getRunWindowsKey(loaded), getRunWindowsKey(started))
  assert.equal(getRunWindowsKey(started), getRunWindowsKey(paused))

  const stopped = applySessionCommand(paused, { type: 'RESET_SCENARIO' }, { ...trainer, now: Date.UTC(2030, 0, 1, 2, 2) }).session
  const reloaded = applySessionCommand(stopped, {
    duration: '15:00',
    incident: 'Door fault',
    kind: 'DOOR_FAULT',
    timetableName: 'NEL_OTES_Weekday_03',
    trainingMode: 'PRACTICE',
    type: 'LOAD_SCENARIO',
  }, { ...trainer, now: Date.UTC(2030, 0, 1, 2, 3) }).session

  assert.notEqual(getRunWindowsKey(paused), getRunWindowsKey(stopped))
  assert.notEqual(getRunWindowsKey(stopped), getRunWindowsKey(reloaded))
  assert.notEqual(
    getRunWindowsKey(started),
    getRunWindowsKey({ ...started, trainees: [{ email: 'other', joinedAt: '', monitor: '', name: 'Other', role: 'Traffic Controller' as never, status: 'Joined' }] }),
  )

  // Every command carries the run it was meant for: a new Start is a new run id.
  const restarted = applySessionCommand(reloaded, { type: 'START_SCENARIO' }, { ...trainer, now: Date.UTC(2030, 0, 1, 2, 4) }).session

  assert.notEqual(getSessionRunId(started), getSessionRunId(restarted))
  assert.equal(getSessionRunId(started), getSessionRunId(paused))
}

// A command the lesson refuses changes nothing but the notice and the refusal's
// own record: a refused Door Fault release leaves the train held with its doors
// as they were (it once set the train running while saying "rejected").
{
  const armed = createTrainingScenarioStartSession(createInitialSession(), 'DOOR_FAULT')
  const trainId = armed.activeScenario.targetTrainId
  const before = armed.trains.find((train) => train.id === trainId)!

  assert.equal(before.doorFailureState, 'FAULT_ALARM')
  assert.equal(before.status, 'HOLD')

  const release = confirmDoorCommand(armed, trainId, 'authorize-move', Date.UTC(2030, 0, 1, 2))
  const after = release.session.trains.find((train) => train.id === trainId)!

  assert.equal(release.accepted, false)
  assert.ok(release.reason)
  assert.equal(release.session.scenarioNotice.text, release.reason)
  assert.equal(after.doorFailureState, 'FAULT_ALARM', 'door state unchanged')
  assert.equal(after.status, 'HOLD', 'the train is not released')
  assert.deepEqual(release.session.timetableRows, armed.timetableRows)
  assert.deepEqual(release.session.alarmSummaryRows, armed.alarmSummaryRows)
  assert.equal(release.session.evidenceLog.some((row) => row.result === 'accepted' && !armed.evidenceLog.includes(row)), false, 'no "accepted" record')
  assert.equal(release.session.evidenceLog.filter((row) => row.result === 'rejected' && !armed.evidenceLog.includes(row)).length, 1, 'one refusal record')

  // Refused hold on a train the lesson is not about? Not refused: other trains are left alone.
  const otherId = armed.trains.find((train) => train.id !== trainId)!.id
  const hold = applyTrainHold(armed, otherId, 'Train hold request', Date.UTC(2030, 0, 1, 2))

  assert.equal(hold.accepted, true)
  assert.equal(hold.session.trains.find((train) => train.id === otherId)!.status, 'HOLD')
}
