import type { OccSessionState, RouteControlMode, TimetableRow } from '../../types'
import { upsertTimetableRow } from '../../scenarioWorkflow'
import type { SimulationDelivery } from '../../session-commands/simPatch'
import { clearInactiveTimetablePlaybackTrains } from '../../sessionState'
import {
  applyTimetablePlaybackStepState,
  completeTimetablePlaybackStepState,
} from './trainMovementState'
import type { TimetablePlaybackPlan } from './timetablePlayback'
import {
  createAllowedTimetablePlaybackPlans,
  createTimetableMovementAuthorities,
} from './timetableMovementAuthority'
import type { TimetableMovementAuthority } from './timetableMovementAuthority'
import {
  getTrainReadinessMode,
  isTrainItamaGranted,
} from './model'
import { createTimetablePlaybackSchedule } from './timetablePlaybackScheduler'
import { isTrainPointOccupied } from './trainOccupancy'
import type {
  TimetablePlaybackScheduleEntry,
  TimetablePlaybackScheduler,
} from './timetablePlaybackScheduler'
import {
  clearLineMapPlatformDoorStatesForTrain,
  setLineMapPlatformDoorState,
} from './platformDoorState'
import { getPgcTurnbackDepartureRow, getPgcTurnbackStandingTrains } from './pgcTurnback'
import { TRAIN_ROUTE_RENDER_STEPS } from './trainMovementRoutes'
import { getSecondsIntoTimetableDay } from './timetableServiceState'
import { setLineMapRouteSegmentState } from './lineMapRouteSegmentState'
import { completeTrainRoutePlaybackState } from './trainRoutePlaybackState'
import type { TimetablePlatformDoorPhase } from './platformDoorState'
import { getTimetablePlatformStopForStep } from './timetablePlatformStops'

// Applies simulation output (timetable traffic only) to the session. It never
// scores: no step is completed by a train movement a browser reports.
// It may work the update out later (the Line Map's sender while a patch is on
// its way): it says so, and the step then decides what comes next only when
// it is worked out. No answer means it was worked out at once.
export type TimetablePlaybackSessionUpdater = (
  updater: (current: OccSessionState) => OccSessionState,
) => SimulationDelivery | void

export function createTimetablePlaybackRouteModeKey(routeControlModes: Record<string, RouteControlMode>) {
  return Object.entries(routeControlModes)
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([panelCode, mode]) => `${panelCode}:${mode}`)
    .join('|')
}

export function createTimetablePlaybackRunKey(
  sessionCreatedAt: string,
  routeControlModes: Record<string, RouteControlMode>,
  playbackTick: number,
  timetableViewKey = '',
) {
  const baseKey = `${createTimetablePlaybackScopeKey(sessionCreatedAt, routeControlModes)}:${playbackTick}`

  return timetableViewKey ? `${baseKey}:${timetableViewKey}` : baseKey
}

export function createTimetablePlaybackScopeKey(
  sessionCreatedAt: string,
  routeControlModes: Record<string, RouteControlMode>,
) {
  return `${sessionCreatedAt}:${createTimetablePlaybackRouteModeKey(routeControlModes)}`
}

export function createTimetablePlaybackPlanKey(plan: Pick<
  TimetablePlaybackPlan,
  'endSeconds' | 'scheduleNumber' | 'startSeconds' | 'stationRouteId' | 'trainId'
>) {
  return [
    plan.trainId,
    plan.scheduleNumber,
    plan.stationRouteId,
    plan.startSeconds,
    plan.endSeconds,
  ].join('|')
}

export function createAutomaticTimetablePlaybackPlans(
  session: OccSessionState,
  routeControlModes: Record<string, RouteControlMode>,
  now: Date,
  rows: readonly TimetableRow[] = session.timetableRows,
) {
  return createAllowedTimetablePlaybackPlans(session, routeControlModes, now, rows)
}

export function createAutomaticTimetableMovementAuthorities(
  session: OccSessionState,
  routeControlModes: Record<string, RouteControlMode>,
  now: Date,
  rows: readonly TimetableRow[] = session.timetableRows,
) {
  return createTimetableMovementAuthorities(session, routeControlModes, now, rows)
}

export function getActiveTimetablePlaybackTrainIds(plans: readonly TimetablePlaybackPlan[]) {
  return new Set(plans.map((plan) => plan.trainId))
}

export function filterTimetableRowsForAutomaticMovement(
  rows: readonly TimetableRow[],
  blockedTrainIds: ReadonlySet<string>,
) {
  if (blockedTrainIds.size === 0) {
    return rows
  }

  return rows.filter((row) => !blockedTrainIds.has(row.train))
}

export function getActiveTimetableMovementAuthorityTrainIds(authorities: readonly TimetableMovementAuthority[]) {
  return new Set(authorities.map((authority) => authority.trainId))
}

// A trip's last steps run after its timetable end (platform stops add dwell),
// so a trip that is still under way keeps its remaining steps: otherwise the
// train freezes short of the platform and never leaves the map.
export function pruneInactiveTimetablePlaybackPlanSchedules({
  activePlanKeys,
  clearTimeout,
  isTripUnderway = () => false,
  planTimeouts,
  scheduledPlanKeys,
}: {
  activePlanKeys: ReadonlySet<string>
  clearTimeout: (timeoutId: number) => void
  isTripUnderway?: (trainId: string) => boolean
  planTimeouts: Map<string, number[]>
  scheduledPlanKeys: Set<string>
}) {
  scheduledPlanKeys.forEach((planKey) => {
    if (activePlanKeys.has(planKey)) {
      return
    }

    const [trainId = ''] = planKey.split('|')

    if ((planTimeouts.get(planKey)?.length ?? 0) > 0 && isTripUnderway(trainId)) {
      return
    }

    const timeoutIds = planTimeouts.get(planKey) ?? []

    timeoutIds.forEach(clearTimeout)
    planTimeouts.delete(planKey)
    scheduledPlanKeys.delete(planKey)
  })
}

export function applyTimetablePlaybackRunStart(
  current: OccSessionState,
  plans: readonly TimetablePlaybackPlan[],
  activeTrainIds: ReadonlySet<string> = getActiveTimetablePlaybackTrainIds(plans),
  heldTrainIds: ReadonlySet<string> = new Set(),
  turnbacks?: { nowSeconds: number; rows: readonly TimetableRow[] },
): OccSessionState {
  const standingTrainIds = turnbacks
    ? new Set(getPgcTurnbackStandingTrains(turnbacks.rows, turnbacks.nowSeconds).map(({ trainId }) => trainId))
    : undefined
  // No train is taken off the map to make room: a Door Fault on a PGC
  // platform where a turnback train stands happens to that train
  // (faultLocation.ts findFaultPlatformTrain), so none is put on another.
  const kept = clearInactiveTimetablePlaybackTrains(current, activeTrainIds, standingTrainIds)
  const cleaned = standPgcTurnbackTrains(kept, plans, activeTrainIds, heldTrainIds, turnbacks)

  if (heldTrainIds.size === 0) {
    return cleaned
  }

  const lineMap = clearHeldTimetableTrainRouteState(cleaned.lineMap, heldTrainIds)

  return {
    ...cleaned,
    lineMap,
    trains: cleaned.trains.map((train) => (
      heldTrainIds.has(train.id) && train.timetablePlayback
        ? {
            ...train,
            isMoving: false,
            status: 'WAIT' as const,
          }
        : train
    )),
  }
}

// Trains the timetable has standing at a PGC platform now (between their
// arrival and their turnback departure) and that no trip has on the map.
function standPgcTurnbackTrains(
  current: OccSessionState,
  plans: readonly TimetablePlaybackPlan[],
  activeTrainIds: ReadonlySet<string>,
  heldTrainIds: ReadonlySet<string>,
  turnbacks: { nowSeconds: number; rows: readonly TimetableRow[] } | undefined,
): OccSessionState {
  if (!turnbacks) {
    return current
  }

  const planTrainIds = new Set(plans.map((plan) => plan.trainId))

  // A train still on a trip (late, or blocked) gets there by running.
  return getPgcTurnbackStandingTrains(turnbacks.rows, turnbacks.nowSeconds)
    .filter(({ trainId }) => !planTrainIds.has(trainId) && !activeTrainIds.has(trainId) && !heldTrainIds.has(trainId))
    .filter(({ segmentId, trainId }) => {
      const train = current.trains.find((item) => item.id === trainId)

      return train && !(train.lineMapVisible && train.occupancySegmentId === segmentId)
    })
    // One train per platform: a train already standing there (a Door Fault
    // train held at PGC) keeps it, and the turnback train is not put on top.
    .reduce((session, { scheduleNumber, segmentId, trainId }) => (
      isPgcPlatformTaken(session, trainId, segmentId)
        ? session
        : standTrainAtPgcPlatform(session, trainId, scheduleNumber, segmentId)
    ), current)
}

function clearHeldTimetableTrainRouteState(
  lineMap: OccSessionState['lineMap'],
  trainIds: ReadonlySet<string>,
): OccSessionState['lineMap'] {
  const routeSegments = { ...lineMap.routeSegments }
  let changed = false

  Object.entries(routeSegments).forEach(([segmentId, state]) => {
    if (!trainIds.has(state.trainId)) {
      return
    }

    delete routeSegments[segmentId]
    changed = true
  })

  return changed
    ? {
        ...lineMap,
        routeSegments,
      }
    : lineMap
}

export function applyTimetablePlaybackStepSession(
  current: OccSessionState,
  plan: TimetablePlaybackPlan,
  stepIndex: number,
): OccSessionState {
  const blocked = holdTimetablePlaybackTrainIfMovementBlocked(current, plan.trainId)

  if (blocked) {
    return blocked
  }

  const step = plan.steps[stepIndex]

  if (!step) {
    return current
  }

  const platformStop = getTimetablePlatformStopForStep(plan, stepIndex)
  const lastStepIndex = plan.steps.length - 1
  const next = applyTimetablePlaybackStepState(current, plan, step, stepIndex, lastStepIndex, Boolean(platformStop))

  // Routine timetable running is not an alarm on the OCC GWS, so it stays out of
  // the alarm list, the event strip and the IOS notice.
  return {
    ...next,
    timetableRows: upsertTimetableRow(next.timetableRows, plan.trainId, '>'),
  }
}

export function applyTimetablePlatformDoorPhaseSession(
  current: OccSessionState,
  plan: TimetablePlaybackPlan,
  stepIndex: number,
  phase: TimetablePlatformDoorPhase,
): OccSessionState {
  const blocked = holdTimetablePlaybackTrainIfMovementBlocked(current, plan.trainId)

  if (blocked) {
    return blocked
  }

  const platformStop = getTimetablePlatformStopForStep(plan, stepIndex)

  if (!platformStop) {
    return current
  }

  return {
    ...current,
    lineMap: setLineMapPlatformDoorState(current.lineMap, platformStop, phase, plan.trainId),
  }
}

export function applyTimetablePlaybackCompletionSession(
  current: OccSessionState,
  plan: TimetablePlaybackPlan,
): OccSessionState {
  const blocked = holdTimetablePlaybackTrainIfMovementBlocked(current, plan.trainId)

  if (blocked) {
    return blocked
  }

  const completed = standAtPgcTurnbackPlatform(current, plan) ?? completeTimetablePlaybackStepState(current, plan)

  return {
    ...completed,
    timetableRows: upsertTimetableRow(completed.timetableRows, plan.trainId, '>'),
  }
}

// A northbound trip that ends at a PGC platform where the train turns back
// (pgcTurnback.ts): the train stays on its platform, its rail occupied, until
// its southbound trip takes it on. The rest of the trip's rails are released.
function standAtPgcTurnbackPlatform(current: OccSessionState, plan: TimetablePlaybackPlan): OccSessionState | undefined {
  const platformStep = plan.steps.at(-1)

  if (
    plan.to !== 'PGC'
    || !platformStep
    || !current.trains.some((item) => item.id === plan.trainId)
    || !getPgcTurnbackDepartureRow(current.timetableRows, { id: plan.trainId, occupancySegmentId: platformStep.segmentId, scheduleNumber: plan.scheduleNumber })
  ) {
    return undefined
  }

  const released = completeTrainRoutePlaybackState(current.lineMap, plan.trainId, plan.routeSteps)

  return standTrainAtPgcPlatform({ ...current, lineMap: clearLineMapPlatformDoorStatesForTrain(released, plan.trainId) }, plan.trainId, plan.scheduleNumber, platformStep.segmentId)
}

function isPgcPlatformTaken(current: OccSessionState, trainId: string, segmentId: string) {
  const point = TRAIN_ROUTE_RENDER_STEPS.find((step) => step.segmentId === segmentId)?.point

  return Boolean(point && isTrainPointOccupied(current.trains, trainId, point, segmentId))
}

function standTrainAtPgcPlatform(current: OccSessionState, trainId: string, scheduleNumber: string, segmentId: string): OccSessionState {
  const point = TRAIN_ROUTE_RENDER_STEPS.find((step) => step.segmentId === segmentId)?.point
  const routeSegments = { ...current.lineMap.routeSegments }

  if (!point || !current.trains.some((item) => item.id === trainId)) {
    return current
  }

  setLineMapRouteSegmentState(routeSegments, segmentId, 'DISPATCHED', { trainId })

  return {
    ...current,
    lineMap: { ...current.lineMap, routeSegments },
    trains: current.trains.map((item) => (
      item.id === trainId
        ? {
            ...item,
            isMoving: false,
            lineMapVisible: true,
            occupancySegmentId: segmentId,
            readinessMode: item.readinessMode ?? 'MAINLINE_SERVICE',
            scheduleNumber,
            service: 'NB',
            status: 'WAIT' as const,
            timetablePlayback: true,
            x: point.x,
            y: point.y,
          }
        : item
    )),
  }
}

// The timetable on the map at a time of day, by the same steps the running
// playback takes: each trip under way is put on the step it has reached (its
// rails ahead set, behind released), and trains turning back at PGC stand on
// their platform. A lesson's Load shows the line this way at its start time.
export function createTimetableStateAt(
  current: OccSessionState,
  now: Date,
  blockedTrainIds: ReadonlySet<string>,
  routeControlModes: Record<string, RouteControlMode> = current.routeControlModes ?? {},
): OccSessionState {
  const rows = filterTimetableRowsForAutomaticMovement(current.timetableRows, blockedTrainIds)
  const authorities = createTimetableMovementAuthorities(current, routeControlModes, now, rows)
  const plans = authorities.filter((authority) => authority.allowed).map((authority) => authority.plan)
  const heldTrainIds = new Set(authorities.filter((authority) => !authority.allowed).map((authority) => authority.trainId))
  const activeTrainIds = new Set([...getActiveTimetableMovementAuthorityTrainIds(authorities), ...blockedTrainIds])
  const started = applyTimetablePlaybackRunStart(current, plans, activeTrainIds, heldTrainIds, { nowSeconds: getSecondsIntoTimetableDay(now), rows })

  return plans.reduce(putTripOnClearStep, started)
}

// One train per block here too: a trip whose step is taken (two trips the
// timetable has on one block at that time) is put on the nearest clear step
// behind it, as running it would leave it waiting there; the running playback
// moves it on when the block ahead clears. A trip with no clear step on its
// path stays off the map until it can run.
function putTripOnClearStep(session: OccSessionState, plan: TimetablePlaybackPlan): OccSessionState {
  for (let stepIndex = plan.firstStepIndex; stepIndex >= 0; stepIndex -= 1) {
    const step = plan.steps[stepIndex]

    if (step && !isTrainPointOccupied(session.trains, plan.trainId, step.point, step.segmentId)) {
      return applyTimetablePlaybackStepSession(session, plan, stepIndex)
    }
  }

  return session
}

export function applyTimetablePlaybackScheduleEntrySession(
  current: OccSessionState,
  entry: TimetablePlaybackScheduleEntry,
): OccSessionState {
  if (entry.completeRoute) {
    return applyTimetablePlaybackCompletionSession(current, entry.plan)
  }

  if (entry.platformDoorPhase) {
    return applyTimetablePlatformDoorPhaseSession(current, entry.plan, entry.stepIndex, entry.platformDoorPhase)
  }

  return applyTimetablePlaybackStepSession(current, entry.plan, entry.stepIndex)
}

function holdTimetablePlaybackTrainIfMovementBlocked(
  current: OccSessionState,
  trainId: string,
): OccSessionState | null {
  const train = current.trains.find((candidate) => candidate.id === trainId)

  if (!train || !isTimetableTrainMovementBlocked(train)) {
    return null
  }

  return {
    ...current,
    trains: current.trains.map((candidate) => (
      candidate.id === trainId
        ? {
            ...candidate,
            isMoving: false,
            status: 'WAIT' as const,
          }
        : candidate
    )),
  }
}

function isTimetableTrainMovementBlocked(train: OccSessionState['trains'][number]) {
  return getTrainReadinessMode(train) !== 'MAINLINE_SERVICE'
    || !isTrainItamaGranted(train)
}

export function scheduleTimetablePlaybackRun({
  now,
  routeControlModes,
  rows,
  scheduleTimeout,
  session,
  updateSession,
}: {
  now: Date
  routeControlModes: Record<string, RouteControlMode>
  rows?: readonly TimetableRow[]
  scheduleTimeout: TimetablePlaybackScheduler
  session: OccSessionState
  updateSession: TimetablePlaybackSessionUpdater
}) {
  const playbackPlans = createAutomaticTimetablePlaybackPlans(session, routeControlModes, now, rows)

  updateSession((current) => applyTimetablePlaybackRunStart(current, playbackPlans))

  return scheduleTimetablePlaybackPlans({
    plans: playbackPlans,
    scheduleTimeout,
    updateSession,
  })
}

// One train per block (trainOccupancy.ts): a timetable train does not move
// onto a step where another train already stands.
export const TIMETABLE_BLOCKED_RETRY_MS = 2000
// How long a step's queued update may wait to be worked out before the trip
// goes on without it.
export const TIMETABLE_QUEUED_STEP_TIMEOUT_MS = 10_000

export function isTimetableStepBlockedByTrainAhead(
  current: OccSessionState,
  plan: TimetablePlaybackPlan,
  stepIndex: number,
) {
  const step = plan.steps[stepIndex]

  if (!step) {
    return false
  }

  if (isTrainPointOccupied(current.trains, plan.trainId, step.point, step.segmentId)) {
    return true
  }

  // A train not on the map cannot come out from under another train: while
  // the block it starts from is taken (a Door Fault train held on its PGC
  // turnback platform), it waits there.
  const train = current.trains.find((item) => item.id === plan.trainId)
  const from = stepIndex > 0 ? plan.steps[stepIndex - 1] : undefined

  return Boolean(from && train && !train.lineMapVisible && isTrainPointOccupied(current.trains, plan.trainId, from.point, from.segmentId))
}

function waitForBlockAhead(current: OccSessionState, trainId: string): OccSessionState {
  return {
    ...current,
    trains: current.trains.map((train) => (
      train.id === trainId && (train.isMoving || train.status !== 'WAIT')
        ? { ...train, isMoving: false, status: 'WAIT' as const }
        : train
    )),
  }
}

// Each trip's steps run in order. A step whose block is occupied waits and
// tries again, and the rest of the trip runs that much later, so following
// trains queue one block apart and run late, as on the real line.
export function scheduleTimetablePlaybackPlans({
  now = () => Date.now(),
  plans,
  scheduleTimeout,
  updateSession,
}: {
  now?: () => number
  plans: readonly TimetablePlaybackPlan[]
  scheduleTimeout: TimetablePlaybackScheduler
  updateSession: TimetablePlaybackSessionUpdater
}) {
  const startedAt = now()

  return plans.flatMap((plan) => {
    const entries = createTimetablePlaybackSchedule([plan])
      .map((entry, order) => ({ entry, order }))
      .sort((left, right) => left.entry.delayMs - right.entry.delayMs || left.order - right.order)
      .map(({ entry }) => entry)
    let lateMs = 0

    const scheduleEntry = (index: number): number | undefined => {
      const entry = entries[index]

      if (!entry) {
        return undefined
      }

      return scheduleTimeout(() => {
        // What comes next is decided once, by the step's own update when it
        // is worked out: a blocked step is tried again, never skipped (a
        // skipped step let the next one carry the train past the train
        // ahead). Worked out later (a patch on its way), it decides then.
        let settled = false
        const settle = (blocked: boolean) => {
          if (settled) {
            return
          }

          settled = true

          if (blocked) {
            lateMs = Math.max(lateMs, now() - startedAt - entry.delayMs) + TIMETABLE_BLOCKED_RETRY_MS
            scheduleEntry(index)
            return
          }

          scheduleEntry(index + 1)
        }
        let ran = false
        let blocked = false
        let deferred = false
        const delivery = updateSession(
          (current) => {
            const isStep = !entry.completeRoute && !entry.platformDoorPhase

            ran = true
            blocked = isStep && isTimetableStepBlockedByTrainAhead(current, entry.plan, entry.stepIndex)

            const next = blocked ? waitForBlockAhead(current, entry.plan.trainId) : applyTimetablePlaybackScheduleEntrySession(current, entry)

            // Worked out later than asked: what comes next is decided now.
            if (deferred) {
              settle(blocked)
            }

            return next
          },
        )
        if (ran || delivery === 'dropped') {
          // At once, or a window that does not run the trains (as before:
          // its trips go on, so it is in step if it takes them over).
          settle(blocked)
          return
        }

        deferred = true
        // Queued: if the update is never worked out (the lesson moved on, or
        // the window stopped running the trains), the trip goes on after a
        // while rather than stopping here.
        scheduleTimeout(() => settle(false), TIMETABLE_QUEUED_STEP_TIMEOUT_MS)
      }, Math.max(0, startedAt + entry.delayMs + lateMs - now()))
    }

    const firstTimeoutId = scheduleEntry(0)

    return firstTimeoutId === undefined ? [] : [firstTimeoutId]
  })
}
