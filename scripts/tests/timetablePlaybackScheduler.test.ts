import assert from 'node:assert/strict'
import type { TimetablePlaybackPlan } from '../../src/screens/line-map/timetablePlayback'
import {
  TIMETABLE_LINE_MAP_ROUTE_PATH_DEFINITIONS,
} from '../../src/screens/line-map/lineMapRoutePaths'
import {
  TIMETABLE_PLATFORM_DOOR_HOLD_MS,
  TIMETABLE_PLATFORM_DOOR_PHASES,
} from '../../src/screens/line-map/platformDoorState'
import {
  TIMETABLE_STATION_STOP_PHASES,
} from '../../src/screens/line-map/timetableStationStopState'
import {
  createTimetablePlaybackSchedule,
  scheduleTimetablePlaybackEntries,
} from '../../src/screens/line-map/timetablePlaybackScheduler'
import {
  TRAIN_S608_TO_RT2_DEPOT_ROUTE_STEPS,
  SKG_TIMETABLE_LAUNCH_PLATFORM_STEP_INDEX,
  SKG_TO_PGC_TIMETABLE_ROUTE_STEPS,
} from '../../src/screens/line-map/trainMovementRoutes'

const plan: TimetablePlaybackPlan = {
  endSeconds: 1200,
  firstStepIndex: 2,
  from: 'PGC',
  panelCode: 'SKG',
  routeLabel: 'Route R608_803',
  routeSteps: TRAIN_S608_TO_RT2_DEPOT_ROUTE_STEPS,
  platformStops: [],
  scheduleNumber: '001',
  service: 'SB',
  signalRouteRefs: ['Route R608_803'],
  startSeconds: 0,
  stationRouteId: 'timetable-pgc-skg-to-rt2-depot',
  stepOffsetsMs: TRAIN_S608_TO_RT2_DEPOT_ROUTE_STEPS.map((_, index) => index * 1000),
  stepSignedOffsetsMs: TRAIN_S608_TO_RT2_DEPOT_ROUTE_STEPS.map((_, index) => index * 1000),
  steps: TRAIN_S608_TO_RT2_DEPOT_ROUTE_STEPS,
  to: 'RT2_DEPOT',
  trainId: '312',
  via: ['SKG'],
}

// An RT1 insertion not yet at SKG NB (still to run out of RT1) with too
// little time left for its RT1 run.
const launchPlan: TimetablePlaybackPlan = {
  endSeconds: 600,
  firstStepIndex: SKG_TIMETABLE_LAUNCH_PLATFORM_STEP_INDEX - 1,
  from: 'SKG',
  panelCode: 'SKG',
  platformStops: [{ platformCode: 'SKG', stepIndex: SKG_TIMETABLE_LAUNCH_PLATFORM_STEP_INDEX, track: 'NB' }],
  routeLabel: 'Timetable path RT1 launch to SKG/PGL/PGC upper mainline',
  routeSteps: SKG_TO_PGC_TIMETABLE_ROUTE_STEPS,
  scheduleNumber: '1000',
  service: 'NB',
  signalRouteRefs: ['Route R655_617'],
  startSeconds: 0,
  stationRouteId: 'timetable-skg-to-pgc-upper-mainline',
  stepOffsetsMs: SKG_TO_PGC_TIMETABLE_ROUTE_STEPS.map((_, index) => index * 350),
  stepSignedOffsetsMs: SKG_TO_PGC_TIMETABLE_ROUTE_STEPS.map((_, index) => (
    (index - SKG_TIMETABLE_LAUNCH_PLATFORM_STEP_INDEX) * 350
  )),
  steps: SKG_TO_PGC_TIMETABLE_ROUTE_STEPS,
  to: 'PGC',
  trainId: '301',
}

function timetablePathPlan(routePath: (typeof TIMETABLE_LINE_MAP_ROUTE_PATH_DEFINITIONS)[number]): TimetablePlaybackPlan {
  return {
    endSeconds: 1000,
    firstStepIndex: 0,
    from: routePath.from,
    panelCode: routePath.panelCode,
    platformStops: routePath.platformStops ?? [],
    routeLabel: routePath.routeLabel,
    routeSteps: routePath.steps,
    scheduleNumber: 'TEST',
    service: routePath.match.run ?? 'NB',
    signalRouteRefs: routePath.signalRouteRefs ?? [],
    startSeconds: 0,
    stationRouteId: routePath.id,
    stepOffsetsMs: routePath.steps.map((_, index) => index * 1000),
    stepSignedOffsetsMs: routePath.steps.map((_, index) => index * 1000),
    steps: routePath.steps,
    to: routePath.to,
    trainId: '999',
    via: routePath.via,
  }
}

{
  const schedule = createTimetablePlaybackSchedule([plan])

  assert.equal(schedule.length, plan.steps.length - plan.firstStepIndex)
  assert.deepEqual(
    schedule.slice(0, 3).map((entry) => ({
      delayMs: entry.delayMs,
      stepIndex: entry.stepIndex,
      trainId: entry.plan.trainId,
    })),
    [
      { delayMs: 2000, stepIndex: 2, trainId: '312' },
      { delayMs: 3000, stepIndex: 3, trainId: '312' },
      { delayMs: 4000, stepIndex: 4, trainId: '312' },
    ],
  )
}

{
  const schedule = createTimetablePlaybackSchedule([{
    ...plan,
    platformStops: [{ platformCode: 'SKG', stepIndex: 2, track: 'SB' }],
  }])
  const stationStopEntries = schedule.filter((entry) => entry.stepIndex === 2).slice(0, 5)

  assert.deepEqual(
    stationStopEntries.map((entry) => ({
      delayMs: entry.delayMs,
      platformDoorPhase: entry.platformDoorPhase ?? 'ROUTE_STEP',
      stepIndex: entry.stepIndex,
      trainId: entry.plan.trainId,
    })),
    [
      { delayMs: 2000, platformDoorPhase: 'ROUTE_STEP', stepIndex: 2, trainId: '312' },
      { delayMs: 3000, platformDoorPhase: 'UNKNOWN_BEFORE', stepIndex: 2, trainId: '312' },
      { delayMs: 5500, platformDoorPhase: 'CYCLING', stepIndex: 2, trainId: '312' },
      { delayMs: 12500, platformDoorPhase: 'UNKNOWN_AFTER', stepIndex: 2, trainId: '312' },
      { delayMs: 15000, platformDoorPhase: 'NORMAL', stepIndex: 2, trainId: '312' },
    ],
  )
  assert.deepEqual(
    stationStopEntries.map((entry) => entry.stationStopPhase),
    [...TIMETABLE_STATION_STOP_PHASES],
    'station stop lifecycle must be arrive -> unknown -> cycling -> unknown -> ready',
  )

  assert.equal(
    schedule.find((entry) => !entry.platformDoorPhase && entry.stepIndex === 3)?.delayMs,
    15500,
    'next rail step must wait until the platform door cycle has returned to normal (arrival 2000 + 13500, not added again)',
  )
}

{
  const finalStepIndex = plan.steps.length - 1
  const finalStopSchedule = createTimetablePlaybackSchedule([{
    ...plan,
    firstStepIndex: finalStepIndex,
    platformStops: [{ platformCode: 'SKG', stepIndex: finalStepIndex, track: 'SB' }],
  }]).filter((entry) => entry.stepIndex === finalStepIndex)
  const finalStepDelayMs = finalStepIndex * 1000

  assert.deepEqual(
    finalStopSchedule.map((entry) => ({
      completeRoute: entry.completeRoute ?? false,
      delayMs: entry.delayMs,
      platformDoorPhase: entry.platformDoorPhase ?? 'ROUTE_STEP',
      stepIndex: entry.stepIndex,
    })),
    [
      { completeRoute: false, delayMs: finalStepDelayMs, platformDoorPhase: 'ROUTE_STEP', stepIndex: finalStepIndex },
      { completeRoute: false, delayMs: finalStepDelayMs + 1000, platformDoorPhase: 'UNKNOWN_BEFORE', stepIndex: finalStepIndex },
      { completeRoute: false, delayMs: finalStepDelayMs + 3500, platformDoorPhase: 'CYCLING', stepIndex: finalStepIndex },
      { completeRoute: false, delayMs: finalStepDelayMs + 10500, platformDoorPhase: 'UNKNOWN_AFTER', stepIndex: finalStepIndex },
      { completeRoute: false, delayMs: finalStepDelayMs + 13000, platformDoorPhase: 'NORMAL', stepIndex: finalStepIndex },
      { completeRoute: true, delayMs: finalStepDelayMs + 13500, platformDoorPhase: 'ROUTE_STEP', stepIndex: finalStepIndex },
    ],
    'a final platform stop must hold through the door cycle before the route cleanup runs',
  )
}

{
  const refreshedAfterDoorCycle = createTimetablePlaybackSchedule([{
    ...plan,
    platformStops: [{ platformCode: 'SKG', stepIndex: 2, track: 'SB' }],
    stepOffsetsMs: plan.steps.map((_, index) => (index === 2 ? 0 : index * 1000)),
    stepSignedOffsetsMs: plan.steps.map((_, index) => (index === 2 ? -14000 : index * 1000)),
  }]).filter((entry) => entry.stepIndex === 2)

  assert.deepEqual(
    refreshedAfterDoorCycle.map((entry) => entry.platformDoorPhase ?? 'ROUTE_STEP'),
    ['ROUTE_STEP'],
    'a refreshed live schedule must not replay completed door phases for the same station stop',
  )
}

{
  const refreshedDuringFirstUnknown = createTimetablePlaybackSchedule([{
    ...plan,
    platformStops: [{ platformCode: 'SKG', stepIndex: 2, track: 'SB' }],
    stepOffsetsMs: plan.steps.map((_, index) => (index === 2 ? 0 : index * 1000)),
    stepSignedOffsetsMs: plan.steps.map((_, index) => (index === 2 ? -1500 : index * 1000)),
  }]).filter((entry) => entry.stepIndex === 2)

  assert.deepEqual(
    refreshedDuringFirstUnknown.map((entry) => ({
      delayMs: entry.delayMs,
      platformDoorPhase: entry.platformDoorPhase ?? 'ROUTE_STEP',
    })),
    [
      { delayMs: 0, platformDoorPhase: 'ROUTE_STEP' },
      { delayMs: 0, platformDoorPhase: 'UNKNOWN_BEFORE' },
      { delayMs: 2000, platformDoorPhase: 'CYCLING' },
      { delayMs: 9000, platformDoorPhase: 'UNKNOWN_AFTER' },
      { delayMs: 11500, platformDoorPhase: 'NORMAL' },
    ],
    'a refreshed live schedule during the first unknown phase must show ???? immediately before cycling',
  )
}

{
  const refreshedMidDoorCycle = createTimetablePlaybackSchedule([{
    ...plan,
    platformStops: [{ platformCode: 'SKG', stepIndex: 2, track: 'SB' }],
    stepOffsetsMs: plan.steps.map((_, index) => (index === 2 ? 0 : index * 1000)),
    stepSignedOffsetsMs: plan.steps.map((_, index) => (index === 2 ? -5000 : index * 1000)),
  }]).filter((entry) => entry.stepIndex === 2)

  assert.deepEqual(
    refreshedMidDoorCycle.map((entry) => ({
      delayMs: entry.delayMs,
      platformDoorPhase: entry.platformDoorPhase ?? 'ROUTE_STEP',
    })),
    [
      { delayMs: 0, platformDoorPhase: 'ROUTE_STEP' },
      { delayMs: 0, platformDoorPhase: 'CYCLING' },
      { delayMs: 5500, platformDoorPhase: 'UNKNOWN_AFTER' },
      { delayMs: 8000, platformDoorPhase: 'NORMAL' },
    ],
    'a refreshed live schedule should only continue future door phases for an in-progress station stop',
  )
}

{
  const refreshedAfterRawClockAdvanced = createTimetablePlaybackSchedule([{
    ...plan,
    firstStepIndex: 3,
    platformStops: [{ platformCode: 'SKG', stepIndex: 2, track: 'SB' }],
    stepOffsetsMs: plan.steps.map((_, index) => (index === 2 ? 0 : index * 1000)),
    stepSignedOffsetsMs: plan.steps.map((_, index) => (index === 2 ? -5000 : index * 1000)),
  }]).filter((entry) => entry.stepIndex === 2 || entry.stepIndex === 3)

  assert.deepEqual(
    refreshedAfterRawClockAdvanced.map((entry) => ({
      delayMs: entry.delayMs,
      platformDoorPhase: entry.platformDoorPhase ?? 'ROUTE_STEP',
      stepIndex: entry.stepIndex,
    })),
    [
      { delayMs: 0, platformDoorPhase: 'ROUTE_STEP', stepIndex: 2 },
      { delayMs: 0, platformDoorPhase: 'CYCLING', stepIndex: 2 },
      { delayMs: 5500, platformDoorPhase: 'UNKNOWN_AFTER', stepIndex: 2 },
      { delayMs: 8000, platformDoorPhase: 'NORMAL', stepIndex: 2 },
      { delayMs: 8500, platformDoorPhase: 'ROUTE_STEP', stepIndex: 3 },
    ],
    'a refresh during a door hold must keep the train pinned at the station stop before the next rail step',
  )
}

{
  const schedule = createTimetablePlaybackSchedule([launchPlan])
  const launchRouteEntries = schedule
    .filter((entry) => !entry.platformDoorPhase && !entry.completeRoute)
    .slice(0, SKG_TIMETABLE_LAUNCH_PLATFORM_STEP_INDEX + 1)

  assert.deepEqual(
    launchRouteEntries.map((entry) => ({
      delayMs: entry.delayMs,
      segmentId: entry.plan.steps[entry.stepIndex]?.segmentId,
      stepIndex: entry.stepIndex,
    })),
    [
      { delayMs: 0, segmentId: 'rail-655', stepIndex: 0 },
      { delayMs: 900, segmentId: 'rail-653', stepIndex: 1 },
      { delayMs: 1800, segmentId: 'rail-P609', stepIndex: 2 },
      { delayMs: 2700, segmentId: 'rail-P611', stepIndex: 3 },
      { delayMs: 3600, segmentId: 'rail-613', stepIndex: 4 },
      { delayMs: 4500, segmentId: 'rail-615', stepIndex: 5 },
      { delayMs: 5400, segmentId: 'rail-617', stepIndex: 6 },
    ],
    'compressed SKG-origin playback must still visibly launch from RT1/S655 before the SKG stop',
  )

  assert.equal(
    schedule.find((entry) => entry.platformDoorPhase === 'UNKNOWN_BEFORE')?.delayMs,
    6400,
    'SKG platform door sequence must begin after the visible RT1 launch lead-in reaches rail-617',
  )
}

// Already at SKG NB (its arrival time has passed: a reload during its dwell):
// it stays at the platform and leaves on time, it does not run out of RT1 again.
{
  const schedule = createTimetablePlaybackSchedule([{ ...launchPlan, firstStepIndex: SKG_TIMETABLE_LAUNCH_PLATFORM_STEP_INDEX }])
  const routeEntries = schedule.filter((entry) => !entry.platformDoorPhase && !entry.completeRoute)

  assert.equal(routeEntries.some((entry) => entry.stepIndex < SKG_TIMETABLE_LAUNCH_PLATFORM_STEP_INDEX), false, 'no RT1 lead-in once at SKG NB')
}

{
  const schedule = createTimetablePlaybackSchedule([{
    ...launchPlan,
    skipDepotLaunchLeadIn: true,
  }])
  const routeEntries = schedule.filter((entry) => !entry.platformDoorPhase && !entry.completeRoute)

  assert.equal(
    routeEntries.some((entry) => entry.stepIndex < SKG_TIMETABLE_LAUNCH_PLATFORM_STEP_INDEX),
    false,
    'manual launch handoff must not replay the RT1 lead-in before SKG',
  )
  assert.deepEqual(
    routeEntries.slice(0, 2).map((entry) => ({
      segmentId: entry.plan.steps[entry.stepIndex]?.segmentId,
      stepIndex: entry.stepIndex,
    })),
    [
      { segmentId: 'rail-617', stepIndex: SKG_TIMETABLE_LAUNCH_PLATFORM_STEP_INDEX },
      { segmentId: 'rail-619', stepIndex: SKG_TIMETABLE_LAUNCH_PLATFORM_STEP_INDEX + 1 },
    ],
    'manual launch handoff must resume from the SKG northbound platform rail',
  )
}

TIMETABLE_LINE_MAP_ROUTE_PATH_DEFINITIONS
  .filter((routePath) => ['SKG', 'PGL', 'PGC'].includes(routePath.panelCode))
  .forEach((routePath) => {
    const pathPlan = timetablePathPlan(routePath)
    const schedule = createTimetablePlaybackSchedule([pathPlan])

    pathPlan.platformStops.forEach((platformStop) => {
      const doorPhaseEntries = schedule.filter((entry) => (
        entry.stepIndex === platformStop.stepIndex
        && entry.platformDoorPhase
      ))

      assert.deepEqual(
        doorPhaseEntries.map((entry) => entry.platformDoorPhase),
        TIMETABLE_PLATFORM_DOOR_PHASES,
        `${routePath.id} ${platformStop.platformCode} should run the full platform door sequence`,
      )

      const stopStepDelay = pathPlan.stepOffsetsMs[platformStop.stepIndex]
      const nextRailEntry = schedule.find((entry) => (
        !entry.platformDoorPhase
        && !entry.completeRoute
        && entry.stepIndex === platformStop.stepIndex + 1
      ))

      if (nextRailEntry) {
        assert.equal(
          nextRailEntry.delayMs >= stopStepDelay + TIMETABLE_PLATFORM_DOOR_HOLD_MS,
          true,
          `${routePath.id} ${platformStop.platformCode} should hold the next rail until doors return to normal`,
        )
      }
    })
  })

{
  const schedule = createTimetablePlaybackSchedule([plan]).slice(0, 2)
  const scheduledCallbacks: Array<{ callback: () => void; delayMs: number; id: number }> = []
  const runEntries: number[] = []
  const timeoutIds = scheduleTimetablePlaybackEntries({
    runEntry: (entry) => {
      runEntries.push(entry.stepIndex)
    },
    schedule,
    scheduleTimeout: (callback, delayMs) => {
      const id = scheduledCallbacks.length + 1

      scheduledCallbacks.push({ callback, delayMs, id })

      return id
    },
  })

  assert.deepEqual(timeoutIds, [1, 2])
  assert.deepEqual(scheduledCallbacks.map((entry) => entry.delayMs), [2000, 3000])

  scheduledCallbacks[1].callback()
  scheduledCallbacks[0].callback()

  assert.deepEqual(runEntries, [3, 2])
}
