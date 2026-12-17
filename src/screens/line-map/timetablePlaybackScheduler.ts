import type { TimetablePlaybackPlan } from './timetablePlayback'
import type { TimetablePlatformDoorPhase } from './platformDoorState'
import {
  getTimetablePlatformStopHoldMs,
  createTimetableStationStopDoorPhaseEntries,
  getTimetableStationStopNextRailDelayMs,
  isTimetableStationStopHolding as isStationStopDoorCycleHolding,
} from './timetableStationStopState'
import type { TimetableStationStopPhase } from './timetableStationStopState'
import { shouldScheduleTimetablePlatformDoorCycle } from './timetablePlatformStops'
import {
  SKG_TIMETABLE_LAUNCH_PLATFORM_STEP_INDEX,
} from './trainMovementRoutes'

export type TimetablePlaybackScheduler = (callback: () => void, delayMs: number) => number

export type TimetablePlaybackScheduleEntry = {
  completeRoute?: boolean
  delayMs: number
  platformDoorPhase?: TimetablePlatformDoorPhase
  plan: TimetablePlaybackPlan
  stationStopPhase?: TimetableStationStopPhase
  stepIndex: number
}

const TIMETABLE_DEPOT_LAUNCH_LEAD_IN_STEP_MS = 900

export function createTimetablePlaybackSchedule(
  plans: readonly TimetablePlaybackPlan[],
): TimetablePlaybackScheduleEntry[] {
  return plans.flatMap((plan) => (
    getTimetablePlaybackScheduledStepIndexes(plan).flatMap((stepIndex) => {
      const routeStepSignedDelayMs = getTimetablePlaybackSignedStepDelay(plan, stepIndex)
      const routeStepDelayMs = Math.max(0, routeStepSignedDelayMs)
      const routeStepEntry = {
        delayMs: routeStepDelayMs,
        plan,
        stationStopPhase: shouldScheduleTimetablePlatformDoorCycle(plan, stepIndex)
          ? 'ARRIVED' as const
          : undefined,
        stepIndex,
      }
      if (!shouldScheduleTimetablePlatformDoorCycle(plan, stepIndex)) {
        return [routeStepEntry]
      }

      return [
        routeStepEntry,
        ...createTimetablePlatformDoorPhaseEntries(plan, stepIndex, routeStepSignedDelayMs),
        ...createTimetableRouteCompletionEntries(plan, stepIndex, routeStepSignedDelayMs),
      ]
    })
  ))
}

function getTimetablePlaybackScheduledStepIndexes(plan: TimetablePlaybackPlan) {
  const signedStepDelays = plan.steps.map((_, stepIndex) => (
    getTimetablePlaybackSignedStepDelay(plan, stepIndex)
  ))
  const firstScheduledStepIndex = getTimetablePlaybackFirstScheduledStepIndex(plan)
  const currentStepIndex = signedStepDelays.reduce<number | undefined>((current, delayMs, stepIndex) => (
    delayMs <= 0 ? stepIndex : current
  ), undefined)
  const stepIndexes = new Set<number>()

  signedStepDelays.forEach((delayMs, stepIndex) => {
    if (stepIndex >= firstScheduledStepIndex && delayMs >= 0) {
      stepIndexes.add(stepIndex)
    }
  })

  if (
    currentStepIndex !== undefined
    && (
      currentStepIndex >= firstScheduledStepIndex
      || isTimetablePlatformStopHolding(plan, currentStepIndex)
    )
  ) {
    stepIndexes.add(currentStepIndex)
  }

  return [...stepIndexes].sort((left, right) => left - right)
}

function getTimetablePlaybackFirstScheduledStepIndex(plan: TimetablePlaybackPlan) {
  return shouldUseDepotLaunchLeadIn(plan) ? 0 : plan.firstStepIndex
}

function isTimetablePlatformStopHolding(plan: TimetablePlaybackPlan, stepIndex: number) {
  const platformStop = getTimetablePlatformStopForStepIndex(plan, stepIndex)
  const routeStepSignedDelayMs = getTimetablePlaybackBaseSignedStepDelay(plan, stepIndex)

  return Boolean(platformStop) && isStationStopDoorCycleHolding(routeStepSignedDelayMs, getTimetablePlatformStopHoldMs(platformStop))
}

function getTimetablePlatformStopForStepIndex(plan: TimetablePlaybackPlan, stepIndex: number) {
  return plan.platformStops.find((stop) => stop.stepIndex === stepIndex)
}

// The plan's step times already hold at each platform stop
// (getTimetablePlaybackStepArrivalSeconds), so a trip loaded part-way keeps
// the same times as one played from the start. A step never comes before the
// stop before it has held for its dwell; the holds are not added again.
function getTimetablePlaybackSignedStepDelay(plan: TimetablePlaybackPlan, stepIndex: number) {
  let shiftMs = 0

  for (let index = 0; index < stepIndex; index += 1) {
    const stopDelayMs = getTimetablePlaybackBaseSignedStepDelay(plan, index) + shiftMs
    const holdMs = getTimetablePlatformStopHoldMs(getTimetablePlatformStopForStepIndex(plan, index))

    if (holdMs === 0 || stopDelayMs + holdMs <= 0) {
      continue
    }

    const shortByMs = stopDelayMs + holdMs - (getTimetablePlaybackBaseSignedStepDelay(plan, index + 1) + shiftMs)

    shiftMs += Math.max(0, shortByMs)
  }

  return getTimetablePlaybackBaseSignedStepDelay(plan, stepIndex) + shiftMs
}

function getTimetablePlaybackBaseSignedStepDelay(plan: TimetablePlaybackPlan, stepIndex: number) {
  const launchLeadInDelay = getTimetableDepotLaunchLeadInDelay(plan, stepIndex)

  if (launchLeadInDelay !== undefined) {
    return launchLeadInDelay
  }

  return getRawTimetablePlaybackBaseSignedStepDelay(plan, stepIndex) + getTimetableDepotLaunchLeadInShift(plan)
}

function getRawTimetablePlaybackBaseSignedStepDelay(plan: TimetablePlaybackPlan, stepIndex: number) {
  return plan.stepSignedOffsetsMs[stepIndex] ?? plan.stepOffsetsMs[stepIndex] ?? 0
}

function getTimetableDepotLaunchLeadInDelay(plan: TimetablePlaybackPlan, stepIndex: number) {
  if (!shouldUseDepotLaunchLeadIn(plan) || stepIndex > SKG_TIMETABLE_LAUNCH_PLATFORM_STEP_INDEX) {
    return undefined
  }

  return stepIndex * TIMETABLE_DEPOT_LAUNCH_LEAD_IN_STEP_MS
}

function getTimetableDepotLaunchLeadInShift(plan: TimetablePlaybackPlan) {
  if (!shouldUseDepotLaunchLeadIn(plan)) {
    return 0
  }

  const launchPlatformDelayMs = getTimetableDepotLaunchPlatformDelayMs()
  const rawPlatformDelayMs = Math.max(
    0,
    getRawTimetablePlaybackBaseSignedStepDelay(plan, SKG_TIMETABLE_LAUNCH_PLATFORM_STEP_INDEX),
  )

  return Math.max(0, launchPlatformDelayMs - rawPlatformDelayMs)
}

function getTimetableDepotLaunchPlatformDelayMs() {
  return SKG_TIMETABLE_LAUNCH_PLATFORM_STEP_INDEX * TIMETABLE_DEPOT_LAUNCH_LEAD_IN_STEP_MS
}

function shouldUseDepotLaunchLeadIn(plan: TimetablePlaybackPlan) {
  if (plan.skipDepotLaunchLeadIn) {
    return false
  }

  const hasSkgLaunchStop = plan.platformStops.some((stop) => (
    stop.platformCode === 'SKG'
    && stop.stepIndex === SKG_TIMETABLE_LAUNCH_PLATFORM_STEP_INDEX
    && stop.track === 'NB'
  ))

  if (!hasSkgLaunchStop || !plan.signalRouteRefs.includes('Route R655_617')) {
    return false
  }

  // A train already at SKG NB (its arrival time has come: the RT1 insertion
  // is at the platform at its origin time) does not run out of RT1 again.
  if (plan.firstStepIndex >= SKG_TIMETABLE_LAUNCH_PLATFORM_STEP_INDEX) {
    return false
  }

  return getRawTimetablePlaybackBaseSignedStepDelay(
    plan,
    SKG_TIMETABLE_LAUNCH_PLATFORM_STEP_INDEX,
  ) < getTimetableDepotLaunchPlatformDelayMs()
}

function createTimetablePlatformDoorPhaseEntries(
  plan: TimetablePlaybackPlan,
  stepIndex: number,
  routeStepSignedDelayMs: number,
): TimetablePlaybackScheduleEntry[] {
  return createTimetableStationStopDoorPhaseEntries(routeStepSignedDelayMs, getTimetablePlatformStopHoldMs(getTimetablePlatformStopForStepIndex(plan, stepIndex)))
    .map(({ delayMs, platformDoorPhase, stationStopPhase }) => ({
      delayMs,
      platformDoorPhase,
      plan,
      stationStopPhase,
      stepIndex,
    }))
}

function createTimetableRouteCompletionEntries(
  plan: TimetablePlaybackPlan,
  stepIndex: number,
  routeStepSignedDelayMs: number,
): TimetablePlaybackScheduleEntry[] {
  if (stepIndex !== plan.steps.length - 1) {
    return []
  }

  const delayMs = getTimetableStationStopNextRailDelayMs(routeStepSignedDelayMs, getTimetablePlatformStopForStepIndex(plan, stepIndex)?.holdMs)

  if (delayMs < 0) {
    return []
  }

  return [{
    completeRoute: true,
    delayMs,
    plan,
    stepIndex,
  }]
}

export function scheduleTimetablePlaybackEntries({
  runEntry,
  schedule,
  scheduleTimeout,
}: {
  runEntry: (entry: TimetablePlaybackScheduleEntry) => void
  schedule: readonly TimetablePlaybackScheduleEntry[]
  scheduleTimeout: TimetablePlaybackScheduler
}) {
  return schedule.map((entry) => (
    scheduleTimeout(() => {
      runEntry(entry)
    }, entry.delayMs)
  ))
}
