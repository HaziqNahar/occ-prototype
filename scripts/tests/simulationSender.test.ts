import assert from 'node:assert/strict'
import { applySimPatch, createSimulationSender } from '../../src/session-commands/simPatch'
import type { SimulationUpdater } from '../../src/session-commands/simPatch'
import type { SimPatch } from '../../src/session-commands/types'
import { createInitialSession } from '../../src/sessionState'
import type { OccSessionState } from '../../src/types'

// The Line Map window that runs the trains sends one patch at a time. Moves
// made while one is on its way all reach the server, in order, in the next
// patch; none is thrown away (a lost step left trains 25 s late and skipped
// blocks). Moves worked out for an earlier lesson are not sent.

function harness(start: OccSessionState) {
  let display = start
  const sent: SimPatch[] = []
  const answers: Array<() => void> = []
  const simulate = createSimulationSender({
    getDisplay: () => display,
    isOwner: () => true,
    send: (patch) => {
      sent.push(patch)
      // The server takes it: the window then shows it.
      display = applySimPatch(display, patch)

      return new Promise<void>((resolve) => answers.push(resolve))
    },
  })
  const answerNext = async () => {
    answers.shift()?.()
    await new Promise((resolve) => setTimeout(resolve, 0))
  }

  return { answerNext, sent, setDisplay: (next: OccSessionState) => { display = next }, simulate }
}

const moveTrain = (trainId: string, x: number): SimulationUpdater => (current) => ({
  ...current,
  trains: current.trains.map((train) => (train.id === trainId ? { ...train, x } : train)),
})

const base = createInitialSession()
const [first, second, third] = base.trains.map((train) => train.id)

// Two other trains move while the first patch is on its way: both go next.
{
  const { answerNext, sent, simulate } = harness(base)

  simulate(moveTrain(first, 1001))
  simulate(moveTrain(second, 1002))
  simulate(moveTrain(third, 1003))
  assert.equal(sent.length, 1, 'one patch on its way at a time')

  await answerNext()
  assert.equal(sent.length, 2, 'the waiting moves go in one patch')

  const moved = (sent[1].trains ?? []).map((train) => [train.id, train.x])

  assert.deepEqual(moved, [[second, 1002], [third, 1003]], 'both waiting trains reach the server')
  await answerNext()
  assert.equal(sent.length, 2, 'nothing more to send')
}

// The same train's moves while one is on its way: the later one wins.
{
  const { answerNext, sent, simulate } = harness(base)

  simulate(moveTrain(first, 1001))
  simulate(moveTrain(second, 1100))
  simulate(moveTrain(second, 1200))
  await answerNext()
  assert.deepEqual((sent[1].trains ?? []).map((train) => [train.id, train.x]), [[second, 1200]])
}

// Moves worked out for an earlier lesson are dropped, not put on the next one.
{
  const { answerNext, sent, setDisplay, simulate } = harness(base)

  simulate(moveTrain(first, 1001))
  simulate(moveTrain(second, 1002))
  setDisplay({ ...base, scenarioRevision: (base.scenarioRevision ?? 0) + 1 })
  simulate(moveTrain(third, 1003))
  await answerNext()
  assert.equal(sent.length, 2)
  assert.deepEqual((sent[1].trains ?? []).map((train) => [train.id, train.x]), [[third, 1003]], 'only the move made for the lesson shown now')
}

console.log('simulationSender tests passed')
