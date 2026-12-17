import type { TrainState } from '../../types'
import type { TimetablePlaybackPlan } from './timetablePlayback'
import {
  SKG_TIMETABLE_LAUNCH_PLATFORM_STEP_INDEX,
} from './trainMovementRoutes'

export const RT1_LAUNCH_ROUTE_LABEL = 'Route R655_617'
export const SKG_NORTHBOUND_PLATFORM_RAIL_ID = 'rail-617'

// A launch lesson train handed back to the timetable at SKG NB (it stands
// there in timetable playback, stopped). Launched before its scheduled time,
// its timetable trip has not started yet: it waits at SKG NB, and the trip
// takes it on from there when it starts (shouldResumeTimetableAfterManualLaunch).
export function isLaunchTrainAwaitingItsTrip(train: TrainState, launchLessonTrainIds: ReadonlySet<string>) {
  return launchLessonTrainIds.has(train.id)
    && train.lineMapVisible === true
    && train.timetablePlayback === true
    && train.isMoving !== true
    && train.occupancySegmentId === SKG_NORTHBOUND_PLATFORM_RAIL_ID
}

export function shouldResumeTimetableAfterManualLaunch(
  train: TrainState | undefined,
  plan: TimetablePlaybackPlan,
) {
  return Boolean(
    train?.lineMapVisible
    && train.timetablePlayback
    && train.occupancySegmentId === SKG_NORTHBOUND_PLATFORM_RAIL_ID
    && plan.service === 'NB'
    && plan.signalRouteRefs.includes(RT1_LAUNCH_ROUTE_LABEL)
    && plan.platformStops.some((stop) => (
      stop.platformCode === 'SKG'
      && stop.track === 'NB'
      && stop.stepIndex === SKG_TIMETABLE_LAUNCH_PLATFORM_STEP_INDEX
    )),
  )
}

// The train runs on from SKG NB. Launched late, it runs that late: its trip
// starts from SKG NB now rather than jumping to where the timetable has it.
export function createManualLaunchTimetableHandoffPlan(plan: TimetablePlaybackPlan): TimetablePlaybackPlan {
  const lateMs = -(plan.stepSignedOffsetsMs[SKG_TIMETABLE_LAUNCH_PLATFORM_STEP_INDEX] ?? 0)

  if (lateMs <= 0) {
    return {
      ...plan,
      firstStepIndex: Math.max(plan.firstStepIndex, SKG_TIMETABLE_LAUNCH_PLATFORM_STEP_INDEX),
      skipDepotLaunchLeadIn: true,
    }
  }

  const stepSignedOffsetsMs = plan.stepSignedOffsetsMs.map((offsetMs) => offsetMs + lateMs)

  return {
    ...plan,
    firstStepIndex: SKG_TIMETABLE_LAUNCH_PLATFORM_STEP_INDEX,
    skipDepotLaunchLeadIn: true,
    stepOffsetsMs: stepSignedOffsetsMs.map((offsetMs) => Math.max(0, offsetMs)),
    stepSignedOffsetsMs,
  }
}
