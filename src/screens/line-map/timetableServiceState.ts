import { getOccSecondsOfDay } from '../../serverTime'
import type { TimetableRow } from '../../types'
import { createTimetableExecutorSnapshot, createTimetableTrainDuties } from './timetableExecutor'
import { resolveTimetableRailPath } from './timetablePathResolver'
import type { TimetableRailPathResolution } from './timetablePathResolver'

const MAX_TIMETABLE_PLAYBACK_SEGMENT_SECONDS = 2 * 60 * 60
const FALLBACK_TIMETABLE_PLAYBACK_SEGMENT_SECONDS = 5 * 60
const NEL_TIMETABLE_STATION_CODES = new Set([
  'BGK',
  'BNK',
  'CNT',
  'CQY',
  'DBG',
  'FRP',
  'HBF',
  'HGN',
  'KVN',
  'LTI',
  'OTP',
  'PGC',
  'PGL',
  'PTP',
  'SER',
  'SKG',
  'WLH',
])

// The simulated stretch of the line runs from Hougang (HGN) to Punggol Coast
// (PGC). The timetable gives each through service one row, timed at SKG only;
// its time at BGK and HGN is derived from the SKG time with the run and dwell
// times every schedule page of NEL_OTES_Weekday_03 prints (all 759 schedules
// read on 16 Dec 2026; Section B gives the same run times). The SKG dwell is
// the row's own. NB: HGN to BGK 105 s, BGK dwell 30 s, BGK to SKG 88 s (e.g.
// schedule 1028: HGN 6:49:56, BGK 6:51:41 to 6:52:11, SKG 6:53:39). In the
// OTES hours (Section A: 11:30 to 14:00, Alstom OTES run times; the row's SKG
// to PGL run time is 2:26, not 2:21) HGN to BGK is 106 s and BGK to SKG 92 s.
// SB: SKG to BGK is the row's run time, BGK dwell 30 s, BGK to HGN 103 s
// (schedule 2000: SKG 5:45:11, BGK 5:46:44 to 5:47:14, HGN 5:48:57).
const NB_HGN_TO_BGK_RUN_SECONDS = 105
const NB_OTES_HGN_TO_BGK_RUN_SECONDS = 106
const NB_BGK_DWELL_SECONDS = 30
const NB_BGK_TO_SKG_RUN_SECONDS = 88
const NB_OTES_BGK_TO_SKG_RUN_SECONDS = 92
const NB_OTES_SKG_TO_PGL_RUN_SECONDS = 146
const SB_SKG_TO_BGK_RUN_SECONDS = 93
const SB_BGK_DWELL_SECONDS = 30
const SB_BGK_TO_HGN_RUN_SECONDS = 103
const DEFAULT_SKG_DWELL_SECONDS = 35
// PGL dwell, schedule pages: NB 35 s, 37 s in the Evening Peak (the row's own
// SKG NB dwell shows the period: 35 or 37); SB 35 s in all 380 southbound
// schedules (2000: PGL 5:41:46 to 5:42:21).
const NB_PGL_DWELL_SECONDS = 35
const NB_PGL_EVENING_PEAK_DWELL_SECONDS = 37
const NB_SKG_EVENING_PEAK_DWELL_SECONDS = 37
const SB_PGL_DWELL_SECONDS = 35
const NB_PGL_TO_PGC_RUN_SECONDS = { OTES: { PGCN: 125, PGCS: 137 }, STANDARD: { PGCN: 117, PGCS: 129 } } as const
// SB from PGC to SKG, schedule pages: PGC to PGL 126 s from PGCN, 116 s from
// PGCS (2000: PGCN 5:39:40, PGL 5:41:46; 2001: PGCS 5:44:10, PGL 5:46:06),
// then the PGL dwell, then PGL to SKG 135 s (2000: 5:42:21 to 5:44:36). In the
// OTES hours 129 s, 119 s and 139 s.
const SB_PGC_TO_PGL_RUN_SECONDS = { OTES: { PGCN: 129, PGCS: 119 }, STANDARD: { PGCN: 126, PGCS: 116 } } as const
const SB_PGL_TO_SKG_RUN_SECONDS = { OTES: 139, STANDARD: 135 } as const

export type TimetableServiceDecision = {
  endSeconds: number
  row: TimetableRow
  route: TimetableRailPathResolution
  startSeconds: number
  status: 'RUNNING'
  trainId: string
}

export function parseTimetableSeconds(value: string): number | undefined {
  const parts = value.trim().split(':').map((part) => Number(part))

  if (parts.length !== 3 || parts.some((part) => Number.isNaN(part))) {
    return undefined
  }

  const [hours, minutes, seconds] = parts

  return (hours * 3600) + (minutes * 60) + seconds
}

export function getForwardTimetableDurationSeconds(startSeconds: number, endSeconds: number) {
  return endSeconds >= startSeconds
    ? endSeconds - startSeconds
    : (endSeconds + (24 * 60 * 60)) - startSeconds
}

export function shouldUseTimetableOriginTime(row: TimetableRow) {
  const originSeconds = parseTimetableSeconds(row.originTime)
  const stationSeconds = parseTimetableSeconds(row.stationTime)

  if (originSeconds === undefined || stationSeconds === undefined) {
    return false
  }

  return getForwardTimetableDurationSeconds(originSeconds, stationSeconds) <= 2 * 60 * 60
}

// "m:ss" (or "h:mm:ss") to seconds.
function parseTimetableDwellSeconds(value: string) {
  const parts = value.trim().split(':').map((part) => Number(part))

  if (parts.length < 2 || parts.length > 3 || parts.some((part) => !Number.isFinite(part))) {
    return undefined
  }

  return parts.reduce((total, part) => (total * 60) + part, 0)
}

function getSkgDwellSeconds(row: TimetableRow) {
  const seconds = parseTimetableDwellSeconds(row.dwell)

  return seconds !== undefined && seconds >= 10 && seconds <= 120 ? seconds : DEFAULT_SKG_DWELL_SECONDS
}

// How long a timetable train stands at a platform stop of its trip, seconds
// (NEL_OTES_Weekday_03 schedule pages): at SKG the row's own dwell (e.g. 0:35,
// so it arrives 35 s before the SKG time), at BGK 30 s, at PGL SB 35 s. At PGL
// NB what is left of the SKG to PGC time after the two runs (Weekday_04 1148:
// SKG 11:25:16, PGL 11:27:37 to 11:28:07, PGCS 11:30:16: 30 s); a row that
// does not give it: 35 s, 37 s in the Evening Peak. PGC is where the trip
// starts or ends (none: the door cycle alone).
export function getTimetableStopDwellSeconds(
  row: TimetableRow,
  stop: { platformCode: string; track: 'NB' | 'SB' },
): number | undefined {
  if (stop.platformCode === 'SKG') {
    return getSkgDwellSeconds(row)
  }

  if (stop.platformCode === 'BGK') {
    return stop.track === 'NB' ? NB_BGK_DWELL_SECONDS : SB_BGK_DWELL_SECONDS
  }

  if (stop.platformCode === 'PGL') {
    if (stop.track === 'SB') {
      return SB_PGL_DWELL_SECONDS
    }

    return getNorthboundPglDwellSeconds(row) ?? (
      row.run === 'NB' && getSkgDwellSeconds(row) === NB_SKG_EVENING_PEAK_DWELL_SECONDS
        ? NB_PGL_EVENING_PEAK_DWELL_SECONDS
        : NB_PGL_DWELL_SECONDS
    )
  }

  return undefined
}

// NB PGL dwell from the row: SKG departure + run time is the PGL arrival; the
// PGC arrival less the PGL to PGC run (schedule pages: 117 s to PGCN, 129 s to
// PGCS; OTES hours 125 s and 137 s) is the PGL departure.
function getNorthboundPglDwellSeconds(row: TimetableRow) {
  const platform = row.destinationPoint.trim().toUpperCase()
  const skgSeconds = parseTimetableSeconds(row.stationTime)
  const pgcSeconds = parseTimetableSeconds(row.destinationTime)
  const runSeconds = parseTimetableDwellSeconds(row.runTime ?? '')

  if (
    row.run !== 'NB'
    || (platform !== 'PGCN' && platform !== 'PGCS')
    || skgSeconds === undefined
    || pgcSeconds === undefined
    || runSeconds === undefined
    || normalizeTimetablePointCode(row.stationPoint) !== 'SKG'
  ) {
    return undefined
  }

  const pglToPgcSeconds = NB_PGL_TO_PGC_RUN_SECONDS[runSeconds === NB_OTES_SKG_TO_PGL_RUN_SECONDS ? 'OTES' : 'STANDARD'][platform]
  const dwellSeconds = getForwardTimetableDurationSeconds(skgSeconds + runSeconds, pgcSeconds) - pglToPgcSeconds

  return dwellSeconds >= 20 && dwellSeconds <= 60 ? dwellSeconds : undefined
}

// A northbound through service (from HarbourFront side, through SKG to PGL or
// PGC): the times at which it is at HGN (it appears there), at the BGK platform
// (arrives) and at the SKG platform (the row's SKG time).
export function getTimetableNorthboundThroughTimes(row: TimetableRow) {
  const skgSeconds = parseTimetableSeconds(row.stationTime)

  if (skgSeconds === undefined) {
    return undefined
  }

  const isOtes = parseTimetableDwellSeconds(row.runTime ?? '') === NB_OTES_SKG_TO_PGL_RUN_SECONDS
  const bgkSeconds = skgSeconds - getSkgDwellSeconds(row)
    - (isOtes ? NB_OTES_BGK_TO_SKG_RUN_SECONDS : NB_BGK_TO_SKG_RUN_SECONDS)
    - NB_BGK_DWELL_SECONDS

  return {
    bgkSeconds,
    hgnSeconds: bgkSeconds - (isOtes ? NB_OTES_HGN_TO_BGK_RUN_SECONDS : NB_HGN_TO_BGK_RUN_SECONDS),
    skgSeconds,
  }
}

// A southbound trip from a PGC platform: when it reaches and leaves PGL. The
// row gives the PGC departure (origin time) and the SKG time (the departure on
// a through row, after the row's dwell; the arrival on a trip that ends at
// SKG). The PGC to SKG time tells the run times apart: standard or OTES.
// Neither fits (a row edited by hand): no PGL time, the train runs evenly.
export function getTimetableSouthboundPglTimes(row: TimetableRow) {
  const platform = row.originPoint.trim().toUpperCase()
  const pgcSeconds = parseTimetableSeconds(row.originTime)
  const stationSeconds = parseTimetableSeconds(row.stationTime)

  if (
    row.run !== 'SB'
    || (platform !== 'PGCN' && platform !== 'PGCS')
    || pgcSeconds === undefined
    || stationSeconds === undefined
    || normalizeTimetablePointCode(row.stationPoint) !== 'SKG'
  ) {
    return undefined
  }

  const endsAtSkg = normalizeTimetablePointCode(row.destinationPoint) === 'SKG'
  const skgArrivalSeconds = endsAtSkg ? stationSeconds : stationSeconds - getSkgDwellSeconds(row)
  const pgcToSkgSeconds = getForwardTimetableDurationSeconds(pgcSeconds, skgArrivalSeconds)
  const timing = (['STANDARD', 'OTES'] as const).find((period) => (
    SB_PGC_TO_PGL_RUN_SECONDS[period][platform] + SB_PGL_DWELL_SECONDS + SB_PGL_TO_SKG_RUN_SECONDS[period] === pgcToSkgSeconds
  ))

  if (!timing) {
    return undefined
  }

  const arrivalSeconds = pgcSeconds + SB_PGC_TO_PGL_RUN_SECONDS[timing][platform]

  return { arrivalSeconds, departureSeconds: arrivalSeconds + SB_PGL_DWELL_SECONDS }
}

// A southbound through service (from PGC or PGL, through SKG to HarbourFront):
// the times at the SKG platform (the row's SKG time), the BGK platform
// (arrives) and HGN, where the simulated stretch ends and it leaves the map.
export function getTimetableSouthboundThroughTimes(row: TimetableRow) {
  const skgSeconds = parseTimetableSeconds(row.stationTime)

  if (skgSeconds === undefined) {
    return undefined
  }

  const rowRunSeconds = parseTimetableDwellSeconds(row.runTime ?? '')
  const skgToBgkSeconds = rowRunSeconds !== undefined && rowRunSeconds >= 60 && rowRunSeconds <= 180
    ? rowRunSeconds
    : SB_SKG_TO_BGK_RUN_SECONDS
  const bgkSeconds = skgSeconds + skgToBgkSeconds

  return {
    bgkSeconds,
    hgnSeconds: bgkSeconds + SB_BGK_DWELL_SECONDS + SB_BGK_TO_HGN_RUN_SECONDS,
    skgSeconds,
  }
}

// An RT1 insertion (NB row from SKG, "RT1 Ins") is at the SKG NB platform at
// its origin time: that is its arrival, the row's dwell before its SKG
// departure (5:32:45 + 0:35 = 5:33:20). It comes out of RT1 just before, on
// the depot lead-in the playback gives the six RT1 blocks (0.9 s each,
// timetablePlaybackScheduler.ts); the timetable has no RT1 time.
export const TIMETABLE_RT1_TO_SKG_LEAD_IN_SECONDS = 5.4

function isSkgOriginNorthboundRow(row: TimetableRow) {
  return row.run === 'NB'
    && normalizeTimetablePointCode(row.originPoint) === 'SKG'
    && normalizeTimetablePointCode(row.stationPoint) === 'SKG'
}

export function getTimetableRowStartSeconds(row: TimetableRow) {
  if (isSkgOriginNorthboundRow(row)) {
    const originSeconds = parseTimetableSeconds(row.originTime)

    if (originSeconds !== undefined) {
      return originSeconds - TIMETABLE_RT1_TO_SKG_LEAD_IN_SECONDS
    }
  }

  if (shouldUseTimetableStationStartTime(row)) {
    return getTimetableNorthboundThroughTimes(row)?.hgnSeconds
      ?? parseTimetableSeconds(row.originTime)
      ?? parseTimetableSeconds(row.destinationTime)
  }

  return shouldUseTimetableOriginTime(row)
    ? parseTimetableSeconds(row.originTime)
    : parseTimetableSeconds(row.stationTime)
    ?? parseTimetableSeconds(row.originTime)
    ?? parseTimetableSeconds(row.destinationTime)
}

export function getTimetableRowEndSeconds(row: TimetableRow) {
  if (shouldUseTimetableStationEndTime(row)) {
    return (isSouthboundThroughRow(row) ? getTimetableSouthboundThroughTimes(row)?.hgnSeconds : undefined)
      ?? parseTimetableSeconds(row.stationTime)
      ?? parseTimetableSeconds(row.destinationTime)
      ?? parseTimetableSeconds(row.originTime)
  }

  return parseTimetableSeconds(row.destinationTime)
    ?? parseTimetableSeconds(row.stationTime)
    ?? parseTimetableSeconds(row.originTime)
}

export function getTimetableRowPlaybackEndSeconds(row: TimetableRow, startSeconds: number) {
  const endSeconds = getTimetableRowEndSeconds(row)

  if (endSeconds === undefined) {
    return undefined
  }

  const durationSeconds = getForwardTimetableDurationSeconds(startSeconds, endSeconds)

  return durationSeconds > MAX_TIMETABLE_PLAYBACK_SEGMENT_SECONDS
    ? startSeconds + FALLBACK_TIMETABLE_PLAYBACK_SEGMENT_SECONDS
    : endSeconds
}

// Whole seconds into the timetable day (03:00 to 03:00) at an instant, in OCC
// (Singapore) time whatever the PC's or server's own time zone.
export function getSecondsIntoTimetableDay(now: Date) {
  const seconds = Math.floor(getOccSecondsOfDay(now.getTime()))

  return seconds < 3 * 60 * 60 ? seconds + 24 * 60 * 60 : seconds
}

export function normalizeTimetablePointCode(point: string) {
  const code = point.trim().replace(/[^A-Z]/gi, '').toUpperCase().slice(0, 3)

  return NEL_TIMETABLE_STATION_CODES.has(code) ? code : ''
}

export function getTimetableRowSelectedStation(row: TimetableRow) {
  return row.selectedStation
    || normalizeTimetablePointCode(row.stationPoint)
    || normalizeTimetablePointCode(row.originPoint)
    || 'SKG'
}

function isCurrentLineMapNorthboundScopeRow(row: TimetableRow) {
  const origin = normalizeTimetablePointCode(row.originPoint)
  const station = normalizeTimetablePointCode(row.stationPoint) || normalizeTimetablePointCode(row.selectedStation ?? '')
  const destination = normalizeTimetablePointCode(row.destinationPoint)

  return row.run === 'NB'
    && origin !== 'SKG'
    && station === 'SKG'
    && (destination === 'PGC' || destination === 'PGL')
}

function isCurrentLineMapSouthboundScopeRow(row: TimetableRow) {
  const destination = normalizeTimetablePointCode(row.destinationPoint)
  const origin = normalizeTimetablePointCode(row.originPoint)
  const station = normalizeTimetablePointCode(row.stationPoint) || normalizeTimetablePointCode(row.selectedStation ?? '')

  return row.run === 'SB'
    && Boolean(destination)
    && (origin === 'PGC' || origin === 'PGL')
    && station === 'SKG'
}

// A southbound service that goes on past SKG to HarbourFront (not one that ends at SKG).
function isSouthboundThroughRow(row: TimetableRow) {
  return isCurrentLineMapSouthboundScopeRow(row) && normalizeTimetablePointCode(row.destinationPoint) !== 'SKG'
}

export function isTimetableNorthboundThroughRow(row: TimetableRow) {
  return isCurrentLineMapNorthboundScopeRow(row)
}

export function isTimetableSouthboundThroughRow(row: TimetableRow) {
  return isSouthboundThroughRow(row)
}

export function shouldUseTimetableStationStartTime(row: TimetableRow) {
  return isCurrentLineMapNorthboundScopeRow(row)
}

export function shouldUseTimetableStationEndTime(row: TimetableRow) {
  return isCurrentLineMapSouthboundScopeRow(row)
}

function isTimetableServiceRow(row: TimetableRow) {
  return Boolean(row.train && (row.run === 'NB' || row.run === 'SB'))
}

export function getTimetableServiceTrainIds(rows: readonly TimetableRow[]) {
  return createTimetableTrainDuties(rows, {
    getEndSeconds: getTimetableRowPlaybackEndSeconds,
    getStartSeconds: getTimetableRowStartSeconds,
    isServiceRow: isTimetableServiceRow,
  }).map((duty) => duty.trainId)
}

export function createTimetableServiceDecisions(
  rows: readonly TimetableRow[],
  now: Date,
): TimetableServiceDecision[] {
  const nowSeconds = getSecondsIntoTimetableDay(now)
  const snapshot = createTimetableExecutorSnapshot(rows, nowSeconds, {
    getEndSeconds: getTimetableRowPlaybackEndSeconds,
    getStartSeconds: getTimetableRowStartSeconds,
    isServiceRow: isTimetableServiceRow,
  })

  return snapshot.activeRows.flatMap((serviceRow) => {
    const route = resolveTimetableRailPath(serviceRow.row)

    if (!route) {
      return []
    }

    return [{
      endSeconds: serviceRow.endSeconds,
      row: serviceRow.row,
      route,
      startSeconds: serviceRow.startSeconds,
      status: 'RUNNING' as const,
      trainId: serviceRow.trainId,
    }]
  })
}
