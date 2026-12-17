export type TimetablePlatformDoorPhase = 'UNKNOWN_BEFORE' | 'CYCLING' | 'UNKNOWN_AFTER' | 'NORMAL'

export type TimetableStationStopPhase =
  | 'ARRIVED'
  | 'DOOR_UNKNOWN_BEFORE'
  | 'DOOR_CYCLING'
  | 'DOOR_UNKNOWN_AFTER'
  | 'READY_TO_DEPART'

export type TimetableStationStopDoorPhaseEntry = {
  delayMs: number
  platformDoorPhase: TimetablePlatformDoorPhase
  stationStopPhase: TimetableStationStopPhase
}

export const TIMETABLE_PLATFORM_DOOR_PHASE_OFFSETS_MS: Record<TimetablePlatformDoorPhase, number> = {
  UNKNOWN_BEFORE: 1000,
  CYCLING: 3500,
  UNKNOWN_AFTER: 10500,
  NORMAL: 13000,
}

// The door cycle alone (the shortest stop). A timetabled stop holds for its
// dwell (timetableServiceState.ts getTimetableStopDwellSeconds): the doors open
// as the train stops and close the same time before it leaves as in this cycle.
export const TIMETABLE_PLATFORM_DOOR_HOLD_MS = TIMETABLE_PLATFORM_DOOR_PHASE_OFFSETS_MS.NORMAL + 500

// How long a timetable train stands at a stop, ms (none: not a stop).
export function getTimetablePlatformStopHoldMs(stop: { holdMs?: number } | undefined) {
  return stop ? stop.holdMs ?? TIMETABLE_PLATFORM_DOOR_HOLD_MS : 0
}

// When each door phase starts after the train stops, for a stop of holdMs.
export function getTimetablePlatformDoorPhaseOffsetMs(phase: TimetablePlatformDoorPhase, holdMs = TIMETABLE_PLATFORM_DOOR_HOLD_MS) {
  const offsetMs = TIMETABLE_PLATFORM_DOOR_PHASE_OFFSETS_MS[phase]

  return phase === 'UNKNOWN_AFTER' || phase === 'NORMAL'
    ? offsetMs + Math.max(0, holdMs - TIMETABLE_PLATFORM_DOOR_HOLD_MS)
    : offsetMs
}

export const TIMETABLE_PLATFORM_DOOR_PHASES: readonly TimetablePlatformDoorPhase[] = [
  'UNKNOWN_BEFORE',
  'CYCLING',
  'UNKNOWN_AFTER',
  'NORMAL',
] as const

export const TIMETABLE_STATION_STOP_PHASES: readonly TimetableStationStopPhase[] = [
  'ARRIVED',
  'DOOR_UNKNOWN_BEFORE',
  'DOOR_CYCLING',
  'DOOR_UNKNOWN_AFTER',
  'READY_TO_DEPART',
] as const

export function createTimetableStationStopDoorPhaseEntries(
  routeStepSignedDelayMs: number,
  holdMs = TIMETABLE_PLATFORM_DOOR_HOLD_MS,
): TimetableStationStopDoorPhaseEntry[] {
  const elapsedMs = getTimetableStationStopElapsedMs(routeStepSignedDelayMs)

  return TIMETABLE_PLATFORM_DOOR_PHASES.flatMap((platformDoorPhase, phaseIndex) => {
    const phaseOffsetMs = getTimetablePlatformDoorPhaseOffsetMs(platformDoorPhase, holdMs)
    const nextPlatformDoorPhase = TIMETABLE_PLATFORM_DOOR_PHASES[phaseIndex + 1]
    const nextPhaseOffsetMs = nextPlatformDoorPhase
      ? getTimetablePlatformDoorPhaseOffsetMs(nextPlatformDoorPhase, holdMs)
      : holdMs
    const isCurrentPhase = routeStepSignedDelayMs < 0
      && elapsedMs >= phaseOffsetMs
      && elapsedMs < nextPhaseOffsetMs
    const delayMs = isCurrentPhase
      ? 0
      : routeStepSignedDelayMs + phaseOffsetMs

    if (delayMs < 0) {
      return []
    }

    return [{
      delayMs,
      platformDoorPhase,
      stationStopPhase: getTimetableStationStopPhaseForDoorPhase(platformDoorPhase),
    }]
  })
}

export function getTimetableStationStopElapsedMs(routeStepSignedDelayMs: number) {
  return Math.max(0, -routeStepSignedDelayMs)
}

export function getTimetableStationStopNextRailDelayMs(routeStepSignedDelayMs: number, holdMs = TIMETABLE_PLATFORM_DOOR_HOLD_MS) {
  return routeStepSignedDelayMs + holdMs
}

export function isTimetableStationStopHolding(routeStepSignedDelayMs: number, holdMs = TIMETABLE_PLATFORM_DOOR_HOLD_MS) {
  return routeStepSignedDelayMs < 0
    && getTimetableStationStopNextRailDelayMs(routeStepSignedDelayMs, holdMs) > 0
}

export function getTimetableStationStopPhaseForDoorPhase(
  phase: TimetablePlatformDoorPhase,
): TimetableStationStopPhase {
  if (phase === 'UNKNOWN_BEFORE') {
    return 'DOOR_UNKNOWN_BEFORE'
  }

  if (phase === 'CYCLING') {
    return 'DOOR_CYCLING'
  }

  if (phase === 'UNKNOWN_AFTER') {
    return 'DOOR_UNKNOWN_AFTER'
  }

  return 'READY_TO_DEPART'
}
