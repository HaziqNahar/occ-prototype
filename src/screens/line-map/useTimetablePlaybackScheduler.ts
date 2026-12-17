import { useCallback, useEffect, useRef, useState } from 'react'
import {
  createTimetableClockKey,
  getTimetableClockNow,
  scaleTimetablePlaybackPlansForClock,
} from '../../timetableClockState'
import { serverNowMs } from '../../serverTime'
import type { OccSessionState, RouteControlMode } from '../../types'
import {
  TIMETABLE_PLAYBACK_REFRESH_MS,
} from './timetablePlayback'
import {
  createManualLaunchTimetableHandoffPlan,
  shouldResumeTimetableAfterManualLaunch,
} from './timetableLaunchHandoff'
import {
  applyTimetablePlaybackRunStart,
  createAutomaticTimetableMovementAuthorities,
  createTimetablePlaybackPlanKey,
  createTimetablePlaybackScopeKey,
  filterTimetableRowsForAutomaticMovement,
  getActiveTimetableMovementAuthorityTrainIds,
  pruneInactiveTimetablePlaybackPlanSchedules,
  scheduleTimetablePlaybackPlans,
} from './timetablePlaybackController'
import type { TimetablePlaybackSessionUpdater } from './timetablePlaybackController'
import { getSecondsIntoTimetableDay } from './timetableServiceState'

type TimetablePlaybackSchedulerOptions = {
  blockedTrainIds: ReadonlySet<string>
  routeControlModes: Record<string, RouteControlMode>
  session: OccSessionState
  updateSession: TimetablePlaybackSessionUpdater
}

export default function useTimetablePlaybackScheduler({
  blockedTrainIds,
  routeControlModes,
  session,
  updateSession,
}: TimetablePlaybackSchedulerOptions) {
  const [playbackTick, setPlaybackTick] = useState(0)
  const [diagnosticsNow, setDiagnosticsNow] = useState(() => new Date(serverNowMs()))
  const planTimeoutsRef = useRef(new Map<string, number[]>())
  const scheduledPlanKeysRef = useRef(new Set<string>())
  const scopeKeyRef = useRef('')
  const latestSessionRef = useRef(session)
  const timetableRowsRef = useRef(session.timetableRows)

  useEffect(() => {
    latestSessionRef.current = session
  }, [session])

  useEffect(() => {
    timetableRowsRef.current = session.timetableRows
  }, [session.timetableRows])

  const cancelPlayback = useCallback(() => {
    planTimeoutsRef.current.forEach((timeoutIds) => {
      timeoutIds.forEach((timeoutId) => window.clearTimeout(timeoutId))
    })
    planTimeoutsRef.current.clear()
    scheduledPlanKeysRef.current.clear()
    scopeKeyRef.current = ''
  }, [])

  useEffect(() => () => cancelPlayback(), [cancelPlayback])

  useEffect(() => {
    if (session.scenarioMode !== 'IDLE' || session.scenarioStep !== 0) {
      return
    }

    cancelPlayback()
  }, [cancelPlayback, session.scenarioMode, session.scenarioStep])

  useEffect(() => {
    const intervalId = window.setInterval(() => {
      setPlaybackTick((current) => current + 1)
      setDiagnosticsNow(new Date(serverNowMs()))
    }, TIMETABLE_PLAYBACK_REFRESH_MS)

    return () => window.clearInterval(intervalId)
  }, [])

  useEffect(() => {
    const playbackClock = latestSessionRef.current.timetableClock
    // The timetable runs on the session's clock at the server's time.
    const playbackNow = getTimetableClockNow(playbackClock, serverNowMs())
    const scopeKey = [
      createTimetablePlaybackScopeKey(
        session.sessionMeta.createdAt,
        routeControlModes,
      ),
      createTimetableClockKey(playbackClock),
    ].join(':')

    if (scopeKeyRef.current !== scopeKey) {
      cancelPlayback()
      scopeKeyRef.current = scopeKey
    }

    // A held clock (a loaded lesson before Start, or paused): every
    // timetable train stays where it is.
    if (playbackClock.mode === 'HELD') {
      return
    }

    const timetableRowsForAutomaticMovement = filterTimetableRowsForAutomaticMovement(
      timetableRowsRef.current,
      blockedTrainIds,
    )
    const movementAuthorities = createAutomaticTimetableMovementAuthorities(
      latestSessionRef.current,
      routeControlModes,
      playbackNow,
      timetableRowsForAutomaticMovement,
    )
    const playbackPlans = scaleTimetablePlaybackPlansForClock(
      movementAuthorities
        .filter((authority) => authority.allowed)
        .map((authority) => authority.plan),
      playbackClock,
    ).map((playbackPlan) => {
      const train = latestSessionRef.current.trains.find((candidate) => (
        candidate.id === playbackPlan.trainId
      ))

      return shouldResumeTimetableAfterManualLaunch(train, playbackPlan)
        ? createManualLaunchTimetableHandoffPlan(playbackPlan)
        : playbackPlan
    })
    const activePlanKeys = new Set(playbackPlans.map(createTimetablePlaybackPlanKey))

    pruneInactiveTimetablePlaybackPlanSchedules({
      activePlanKeys,
      clearTimeout: (timeoutId) => window.clearTimeout(timeoutId),
      isTripUnderway: (trainId) => latestSessionRef.current.trains.some((train) => (
        train.id === trainId && train.timetablePlayback === true && train.lineMapVisible === true
      )),
      planTimeouts: planTimeoutsRef.current,
      scheduledPlanKeys: scheduledPlanKeysRef.current,
    })

    const scheduledTrainIds = new Set<string>()
    scheduledPlanKeysRef.current.forEach((planKey) => {
      const [trainId] = planKey.split('|')

      if (trainId) {
        scheduledTrainIds.add(trainId)
      }
    })
    const activeTrainIds = new Set([
      ...getActiveTimetableMovementAuthorityTrainIds(movementAuthorities),
      ...scheduledTrainIds,
      ...blockedTrainIds,
    ])
    const heldTrainIds = new Set(
      movementAuthorities
        .filter((authority) => !authority.allowed)
        .map((authority) => authority.trainId),
    )

    updateSession((current) => applyTimetablePlaybackRunStart(
      current,
      playbackPlans,
      activeTrainIds,
      heldTrainIds,
      { nowSeconds: getSecondsIntoTimetableDay(playbackNow), rows: timetableRowsForAutomaticMovement },
    ))

    playbackPlans.forEach((plan) => {
      const planKey = createTimetablePlaybackPlanKey(plan)

      if (scheduledPlanKeysRef.current.has(planKey)) {
        return
      }

      // A trip schedules its steps one after another, so each timeout is
      // recorded as it is created.
      scheduledPlanKeysRef.current.add(planKey)
      scheduleTimetablePlaybackPlans({
        plans: [plan],
        scheduleTimeout: (callback, delayMs) => {
          let timeoutId = 0

          timeoutId = window.setTimeout(() => {
            try {
              callback()
            } finally {
              const currentTimeoutIds = planTimeoutsRef.current.get(planKey) ?? []
              const remainingTimeoutIds = currentTimeoutIds.filter((currentTimeoutId) => currentTimeoutId !== timeoutId)

              if (remainingTimeoutIds.length > 0) {
                planTimeoutsRef.current.set(planKey, remainingTimeoutIds)
              } else {
                planTimeoutsRef.current.delete(planKey)
              }
            }
          }, delayMs)

          planTimeoutsRef.current.set(planKey, [...(planTimeoutsRef.current.get(planKey) ?? []), timeoutId])

          return timeoutId
        },
        updateSession,
      })
    })
  }, [
    blockedTrainIds,
    cancelPlayback,
    playbackTick,
    routeControlModes,
    session.sessionMeta.createdAt,
    session.timetableClock,
    updateSession,
  ])

  return diagnosticsNow
}
