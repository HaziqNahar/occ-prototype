import assert from 'node:assert/strict'
import {
  applyTimetablePlaybackRunStart,
  createAutomaticTimetablePlaybackPlans,
  createTimetablePlaybackPlanKey,
  createTimetableStateAt,
  scheduleTimetablePlaybackPlans,
} from '../../src/screens/line-map/timetablePlaybackController'
import { RT1_S655_TO_SKG_LAUNCH_ROUTE_STEPS } from '../../src/screens/line-map/trainMovementRoutes'
import { applySimPatch, createSimulationSender } from '../../src/session-commands/simPatch'
import { getOccMidnightMs } from '../../src/serverTime'
import { createInitialSession } from '../../src/sessionState'
import type { OccSessionState } from '../../src/types'

// The RT1 insertion across the BGK/SKG crossover (06:55 window): 313 (1033)
// and 316 (1035) run S655, 653, P609, P611, 613, 615, SKG NB one block at a
// time, 0.9 s a block. A one-second sampler saw "P611 -> 615" because two
// 0.9 s steps can fall between two samples; sampled every 100 ms, as the map
// draws it, no step skips a block. The whole live traffic runs at once, and
// every move goes through the Line Map window's patch sender to a server that
// answers 60 ms later, as in the app.

const ROUTE = RT1_S655_TO_SKG_LAUNCH_ROUTE_STEPS.map((step) => step.segmentId)

for (const [trainId, from] of [['313', [7, 2, 40]], ['316', [7, 6, 25]]] as const) {
  const startMs = getOccMidnightMs(Date.now()) + ((from[0] * 3600) + (from[1] * 60) + from[2]) * 1000
  let clock = startMs
  let server: OccSessionState = createTimetableStateAt(createInitialSession(), new Date(clock), new Set())
  const pending: Array<{ at: number; callback: () => void; order: number }> = []
  let order = 0
  const later = (callback: () => void, delayMs: number) => {
    order += 1
    pending.push({ at: clock + Math.max(0, delayMs), callback, order })

    return order
  }
  const simulate = createSimulationSender({
    getDisplay: () => server,
    isOwner: () => true,
    send: (patch) => new Promise((resolve) => {
      later(() => {
        server = applySimPatch(server, patch)
        resolve(undefined)
      }, 60)
    }),
  })
  // As the Line Map does (useTimetablePlaybackScheduler.ts): once a second,
  // trips that have started are picked up and scheduled once.
  const scheduled = new Set<string>()
  let launched = false
  const tick = () => {
    const plans = createAutomaticTimetablePlaybackPlans(server, {}, new Date(clock))

    simulate((current) => applyTimetablePlaybackRunStart(current, plans))
    plans.filter((plan) => !scheduled.has(createTimetablePlaybackPlanKey(plan))).forEach((plan) => {
      scheduled.add(createTimetablePlaybackPlanKey(plan))
      launched ||= plan.trainId === trainId && plan.steps[0].segmentId === 'rail-655'
      scheduleTimetablePlaybackPlans({ now: () => clock, plans: [plan], scheduleTimeout: later, updateSession: simulate })
    })
    later(tick, 1000)
  }

  tick()

  // Every 100 ms for 30 s: where the map draws the train.
  const seen: string[] = []
  const steps: string[] = []

  for (let sample = startMs; sample <= startMs + 30_000; sample += 100) {
    for (;;) {
      pending.sort((left, right) => left.at - right.at || left.order - right.order)

      if (!pending.length || pending[0].at > sample) {
        break
      }

      const next = pending.shift()!

      clock = next.at
      next.callback()
      await Promise.resolve()
    }

    clock = sample

    const train = server.trains.find((item) => item.id === trainId)!
    const at = train.lineMapVisible ? train.occupancySegmentId ?? '-' : '-'

    if (at !== seen.at(-1)) {
      seen.push(at)
    }
  }

  assert.ok(launched, `${trainId} launches from RT1`)

  // From S655 to the SKG NB platform, each change is to the next block.
  const onRoute = seen.filter((segmentId) => ROUTE.includes(segmentId))

  for (let index = 1; index < onRoute.length; index += 1) {
    const step = ROUTE.indexOf(onRoute[index]) - ROUTE.indexOf(onRoute[index - 1])

    steps.push(`${onRoute[index - 1]}->${onRoute[index]}`)
    assert.equal(step, 1, `${trainId} moved one block at a time (${steps.join(', ')})`)
  }

  assert.deepEqual(onRoute, ROUTE, `${trainId} drawn on every block from S655 to SKG NB`)
}
