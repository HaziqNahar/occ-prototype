import { applySessionCommand, tickSessionClock } from '../../../src/session-commands/applySessionCommand'
import { createSimPatch } from '../../../src/session-commands/simPatch'
import type { SessionActor, SessionCommand } from '../../../src/session-commands/types'
import { createManualLaunchTimetableHandoffPlan, shouldResumeTimetableAfterManualLaunch } from '../../../src/screens/line-map/timetableLaunchHandoff'
import {
  applyTimetablePlaybackRunStart,
  createAutomaticTimetableMovementAuthorities,
  createTimetablePlaybackPlanKey,
  filterTimetableRowsForAutomaticMovement,
  scheduleTimetablePlaybackPlans,
} from '../../../src/screens/line-map/timetablePlaybackController'
import { getSecondsIntoTimetableDay } from '../../../src/screens/line-map/timetableServiceState'
import { getTimetableClockNow } from '../../../src/timetableClockState'
import { getServerControlledTrainIds } from '../../../src/training-scenarios/trainMovement'
import type { OccSessionState } from '../../../src/types'

// The Line Map window's timetable playback (useTimetablePlaybackScheduler.ts)
// and the server together, on a virtual clock: every second the window works
// out the trips due, each trip's steps run by timeout, and each update goes to
// the server as a SimPatch the server applies (SIM_UPDATE), as on the real
// system. `onCommit` sees the server's state after every patch and tick.

const trainer: SessionActor = { name: 'Trainer', role: 'trainer' }
const window: SessionActor = { name: 'Line Map', role: 'trainee' }

type Timeout = { at: number; fn: () => void; key: string }

export type VirtualRun = {
  // The server's session now.
  readonly session: OccSessionState
  // The virtual server instant now.
  readonly now: number
  // A trainer command at the current instant.
  command: (command: SessionCommand) => OccSessionState
  // Runs the server and the window until `until` (an instant), in 250 ms ticks.
  runTo: (until: number, stop?: (session: OccSessionState) => boolean) => OccSessionState
}

export function createVirtualRun(
  session: OccSessionState,
  now: number,
  onCommit: (session: OccSessionState, what: string) => void,
): VirtualRun {
  let current = session
  let clock = now
  let queue: Timeout[] = []
  let scheduled = new Set<string>()
  let scopeKey = ''

  const commit = (next: OccSessionState, what: string) => {
    current = next
    onCommit(current, what)
  }

  // The window's update, sent as a patch the server takes as SIM_UPDATE.
  const sendUpdate = (updater: (state: OccSessionState) => OccSessionState) => {
    const next = updater(current)
    const patch = next === current ? undefined : createSimPatch(current, next)

    if (!patch) {
      return
    }

    const result = applySessionCommand(current, { patch, type: 'SIM_UPDATE' } as SessionCommand, { actor: window, now: clock })

    if (result.accepted) {
      commit(result.session, 'patch')
    }
  }

  const pump = (to: number) => {
    while (queue.length > 0 && queue[0].at <= to) {
      const timeout = queue.shift()!

      clock = timeout.at
      timeout.fn()
    }

    clock = to
  }

  const cancel = () => {
    queue = []
    scheduled = new Set()
  }

  // One pass of useTimetablePlaybackScheduler's effect.
  const playbackPass = () => {
    const key = `${current.sessionMeta.simEpoch ?? 0}:${JSON.stringify(current.timetableClock)}`

    if (key !== scopeKey) {
      cancel()
      scopeKey = key
    }

    if (current.timetableClock.mode === 'HELD' || current.scenarioMode === 'PAUSED') {
      return
    }

    const blocked = getServerControlledTrainIds(current)
    const playbackNow = getTimetableClockNow(current.timetableClock, clock)
    const rows = filterTimetableRowsForAutomaticMovement(current.timetableRows, blocked)
    const authorities = createAutomaticTimetableMovementAuthorities(current, current.routeControlModes ?? {}, playbackNow, rows)
    const plans = authorities
      .filter((authority) => authority.allowed)
      .map((authority) => authority.plan)
      .map((plan) => (
        shouldResumeTimetableAfterManualLaunch(current.trains.find((train) => train.id === plan.trainId), plan)
          ? createManualLaunchTimetableHandoffPlan(plan)
          : plan
      ))
    const held = new Set(authorities.filter((authority) => !authority.allowed).map((authority) => authority.trainId))
    const valid = new Set(plans.map(createTimetablePlaybackPlanKey))

    scheduled.forEach((planKey) => {
      if (valid.has(planKey)) {
        return
      }

      const trainId = planKey.split('|')[0]
      const underway = queue.some((timeout) => timeout.key === planKey)
        && current.trains.some((train) => train.id === trainId && train.timetablePlayback && train.lineMapVisible)

      if (!underway) {
        scheduled.delete(planKey)
        queue = queue.filter((timeout) => timeout.key !== planKey)
      }
    })

    const active = new Set([...blocked, ...held, ...plans.map((plan) => plan.trainId), ...[...scheduled].map((planKey) => planKey.split('|')[0])])

    sendUpdate((state) => applyTimetablePlaybackRunStart(state, plans, active, held, { nowSeconds: getSecondsIntoTimetableDay(playbackNow), rows }))

    plans.forEach((plan) => {
      const planKey = createTimetablePlaybackPlanKey(plan)

      if (scheduled.has(planKey)) {
        return
      }

      scheduled.add(planKey)
      scheduleTimetablePlaybackPlans({
        now: () => clock,
        plans: [plan],
        scheduleTimeout: (fn, delayMs) => {
          queue.push({ at: clock + delayMs, fn, key: planKey })
          queue.sort((left, right) => left.at - right.at)
          return queue.length
        },
        updateSession: sendUpdate,
      })
    })
  }

  let lastPass = -Infinity

  return {
    get now() {
      return clock
    },
    get session() {
      return current
    },
    command(command) {
      const result = applySessionCommand(current, command, { actor: trainer, now: clock })

      if (!result.accepted) {
        throw new Error(`${command.type}: ${result.reason}`)
      }

      commit(result.session, command.type)
      return current
    },
    runTo(until, stop) {
      while (clock < until && !stop?.(current)) {
        const next = Math.min(until, clock + 250)

        pump(next)

        const ticked = tickSessionClock(current, clock)

        if (ticked !== current) {
          commit(ticked, 'tick')
        }

        if (clock - lastPass >= 1000) {
          lastPass = clock
          playbackPass()
          pump(clock)
        }
      }

      return current
    },
  }
}
