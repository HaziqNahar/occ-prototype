import { formatSecondsOfDay, getOccMidnightMs, getOccSecondsOfDay } from './serverTime'
import type { TimetableClockState, TimetableRow } from './types'
import type { TimetablePlaybackPlan } from './screens/line-map/timetablePlayback'
import {
  getSecondsIntoTimetableDay,
  getTimetableRowStartSeconds,
} from './screens/line-map/timetablePlayback'

const SECONDS_PER_TIMETABLE_DAY = 24 * 60 * 60
const DEFAULT_PLAYBACK_SPEED = 20

export const DEFAULT_TIMETABLE_CLOCK_STATE: TimetableClockState = {
  mode: 'LIVE',
  playbackSpeed: DEFAULT_PLAYBACK_SPEED,
  playbackStartEpochMs: 0,
  playbackStartSeconds: 0,
}

// An instant: server time in epoch ms (a Date is read as its instant).
export type ClockInstant = number | Date

export function toInstantMs(now: ClockInstant) {
  return typeof now === 'number' ? now : now.getTime()
}

export function wrapTimetableSeconds(seconds: number) {
  return ((seconds % SECONDS_PER_TIMETABLE_DAY) + SECONDS_PER_TIMETABLE_DAY) % SECONDS_PER_TIMETABLE_DAY
}

function normalizePlaybackSpeed(speed: number | undefined) {
  return Number.isFinite(speed) && Number(speed) > 0 ? Number(speed) : DEFAULT_PLAYBACK_SPEED
}

export function normalizeTimetableClockState(
  clock: Partial<TimetableClockState> | undefined,
): TimetableClockState {
  return {
    mode: clock?.mode === 'PLAYBACK' || clock?.mode === 'HELD' ? clock.mode : 'LIVE',
    playbackSpeed: normalizePlaybackSpeed(clock?.playbackSpeed),
    playbackStartEpochMs: Number.isFinite(clock?.playbackStartEpochMs)
      ? Number(clock?.playbackStartEpochMs)
      : DEFAULT_TIMETABLE_CLOCK_STATE.playbackStartEpochMs,
    playbackStartSeconds: Number.isFinite(clock?.playbackStartSeconds)
      ? wrapTimetableSeconds(Number(clock?.playbackStartSeconds))
      : DEFAULT_TIMETABLE_CLOCK_STATE.playbackStartSeconds,
  }
}

export function getFirstTimetablePlaybackStartSeconds(rows: readonly TimetableRow[]) {
  const startSeconds = rows
    .map(getTimetableRowStartSeconds)
    .filter((value): value is number => value !== undefined)

  return startSeconds.length > 0 ? Math.min(...startSeconds) : undefined
}

export function startTimetablePlaybackClock(
  rows: readonly TimetableRow[],
  now: ClockInstant,
  playbackSpeed = DEFAULT_PLAYBACK_SPEED,
): TimetableClockState {
  const nowMs = toInstantMs(now)

  return {
    mode: 'PLAYBACK',
    playbackSpeed: normalizePlaybackSpeed(playbackSpeed),
    playbackStartEpochMs: nowMs,
    playbackStartSeconds: getFirstTimetablePlaybackStartSeconds(rows) ?? getSecondsIntoTimetableDay(new Date(nowMs)),
  }
}

// Seconds into the timetable day that the clock shows at the server instant
// `now`, with fractions. LIVE is OCC (Singapore) time of day.
export function getTimetableClockSeconds(
  clock: Partial<TimetableClockState> | undefined,
  now: ClockInstant,
) {
  const state = normalizeTimetableClockState(clock)
  const nowMs = toInstantMs(now)

  if (state.mode === 'LIVE') {
    return getSecondsIntoTimetableDay(new Date(nowMs))
  }

  if (state.mode === 'HELD') {
    return state.playbackStartSeconds
  }

  const elapsedRealSeconds = Math.max(0, (nowMs - state.playbackStartEpochMs) / 1000)

  return wrapTimetableSeconds(state.playbackStartSeconds + (elapsedRealSeconds * state.playbackSpeed))
}

// The instant whose OCC time of day is what the clock shows at `now` (the
// timetable code reads times of day from it).
export function getTimetableClockNow(
  clock: Partial<TimetableClockState> | undefined,
  now: ClockInstant,
) {
  const state = normalizeTimetableClockState(clock)
  const nowMs = toInstantMs(now)

  if (state.mode === 'LIVE') {
    return new Date(nowMs)
  }

  return new Date(getOccMidnightMs(nowMs) + getTimetableClockSeconds(state, nowMs) * 1000)
}

// The clock stopped at a time (a loaded lesson, a paused or ended run).
// Fractions are kept, so a pause loses nothing.
export function holdTimetableClock(seconds: number): TimetableClockState {
  return {
    mode: 'HELD',
    playbackSpeed: 1,
    playbackStartEpochMs: 0,
    playbackStartSeconds: wrapTimetableSeconds(seconds),
  }
}

// ... or running from a time at real speed (a run started or resumed).
export function runTimetableClockFrom(seconds: number, now: ClockInstant): TimetableClockState {
  return {
    mode: 'PLAYBACK',
    playbackSpeed: 1,
    playbackStartEpochMs: toInstantMs(now),
    playbackStartSeconds: wrapTimetableSeconds(seconds),
  }
}

// Whether the clock stands still (nothing on lesson time is due while it does).
export function isTimetableClockHeld(clock: Partial<TimetableClockState> | undefined) {
  return normalizeTimetableClockState(clock).mode === 'HELD'
}

// HH:MM:SS the clock shows at `now`.
export function formatTimetableClockTime(clock: Partial<TimetableClockState> | undefined, now: ClockInstant) {
  const state = normalizeTimetableClockState(clock)
  const nowMs = toInstantMs(now)

  return formatSecondsOfDay(state.mode === 'LIVE' ? getOccSecondsOfDay(nowMs) : getTimetableClockSeconds(state, nowMs))
}

export function createTimetableClockKey(clock: Partial<TimetableClockState> | undefined) {
  const state = normalizeTimetableClockState(clock)

  return [
    state.mode,
    state.playbackSpeed,
    state.playbackStartEpochMs,
    state.playbackStartSeconds,
  ].join(':')
}

export function scaleTimetablePlaybackPlansForClock(
  plans: readonly TimetablePlaybackPlan[],
  clock: Partial<TimetableClockState> | undefined,
): TimetablePlaybackPlan[] {
  const state = normalizeTimetableClockState(clock)

  if (state.mode !== 'PLAYBACK' || state.playbackSpeed <= 1) {
    return [...plans]
  }

  return plans.map((plan) => ({
    ...plan,
    stepOffsetsMs: plan.stepOffsetsMs.map((offsetMs) => Math.max(0, offsetMs / state.playbackSpeed)),
    stepSignedOffsetsMs: plan.stepSignedOffsetsMs.map((offsetMs) => offsetMs / state.playbackSpeed),
  }))
}
