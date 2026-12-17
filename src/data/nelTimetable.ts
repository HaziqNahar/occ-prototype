import type { TimetableRow } from '../types'
import { nelOtesWeekday03CorrectedPage7Services } from './nelOtesWeekday03Page7Patch'
import { nelOtesWeekday03Services as extractedNelOtesWeekday03Services } from './nelOtesWeekday03Services'
import type { NelTimetableService } from './nelOtesWeekday03Services'
import { nelOtesWeekday04Services } from './nelOtesWeekday04Services'

export const NEL_TIMETABLE_NAMES = ['NEL_OTES_Weekday_03', 'NEL_OTES_Weekday_04'] as const

export type NelTimetableName = typeof NEL_TIMETABLE_NAMES[number]

export const DEFAULT_NEL_TIMETABLE_NAME: NelTimetableName = 'NEL_OTES_Weekday_03'

// Kept for callers that only need the default timetable label.
export const NEL_TIMETABLE_NAME = DEFAULT_NEL_TIMETABLE_NAME

export const nelTimetableOptions: ReadonlyArray<{ effectiveFrom: string; label: string; value: NelTimetableName }> = [
  { effectiveFrom: '14 Jul 2025', label: 'Weekday 03', value: 'NEL_OTES_Weekday_03' },
  { effectiveFrom: '05 Jan 2026', label: 'Weekday 04', value: 'NEL_OTES_Weekday_04' },
]

export function isNelTimetableName(value: unknown): value is NelTimetableName {
  return NEL_TIMETABLE_NAMES.includes(value as NelTimetableName)
}

export function normalizeNelTimetableName(value: unknown): NelTimetableName {
  return isNelTimetableName(value) ? value : DEFAULT_NEL_TIMETABLE_NAME
}

export type NelTimetableFocus = 'all' | 'first-service-pair'

export type NelTrainRosterItem = {
  firstScheduleNumber: string
  service: string
  trainNumber: string
}

type NelTimetableRowsOptions = {
  focus?: NelTimetableFocus
  timetable?: NelTimetableName
}

const FIRST_SERVICE_PAIR_SCHEDULES = {
  NB: { first: 1000, last: 1013 },
  SB: { first: 2000, last: 2013 },
} as const

function getServiceState(notes: readonly string[]) {
  if (notes.some((note) => note.includes("W'draw"))) {
    return 'W>'
  }

  if (notes.some((note) => note.includes('Ins'))) {
    return 'I>'
  }

  return ''
}

function getTimetableServiceKey(service: NelTimetableService) {
  return [
    service.scheduleNo,
    service.serviceNo,
    service.run,
    service.originPoint,
    service.originTime,
    service.stationPoint,
    service.stationTime,
    service.destinationPoint,
    service.destinationTime,
  ].join('|')
}

function replaceCroppedTimetablePageServices(
  correctedRows: readonly NelTimetableService[],
  extractedRows: readonly NelTimetableService[],
) {
  const rowsByKey = new Map<string, NelTimetableService>()
  const correctedScheduleKeys = new Set(correctedRows.map((service) => (
    `${service.direction}|${service.scheduleNo}|${service.serviceNo}`
  )))
  const filteredExtractedRows = extractedRows.filter((service) => (
    !correctedScheduleKeys.has(`${service.direction}|${service.scheduleNo}|${service.serviceNo}`)
  ))

  ;[...correctedRows, ...filteredExtractedRows].forEach((service) => {
    const key = getTimetableServiceKey(service)

    if (!rowsByKey.has(key)) {
      rowsByKey.set(key, service)
    }
  })

  return Array.from(rowsByKey.values())
}

const nelOtesWeekday03Services = replaceCroppedTimetablePageServices(
  nelOtesWeekday03CorrectedPage7Services,
  extractedNelOtesWeekday03Services,
)

const nelTimetableServices: Record<NelTimetableName, readonly NelTimetableService[]> = {
  NEL_OTES_Weekday_03: nelOtesWeekday03Services,
  NEL_OTES_Weekday_04: nelOtesWeekday04Services,
}

export function getNelTimetableServices(timetable: NelTimetableName = DEFAULT_NEL_TIMETABLE_NAME) {
  return nelTimetableServices[timetable]
}

function getFocusedNelTimetableServices(options: NelTimetableRowsOptions = {}) {
  const services = nelTimetableServices[options.timetable ?? DEFAULT_NEL_TIMETABLE_NAME]

  if (options.focus !== 'first-service-pair') {
    return services
  }

  return services.filter((service) => (
    Number(service.scheduleNo) >= FIRST_SERVICE_PAIR_SCHEDULES[service.direction].first
    && Number(service.scheduleNo) <= FIRST_SERVICE_PAIR_SCHEDULES[service.direction].last
  ))
}

export function createNelTimetableRows(options: NelTimetableRowsOptions = {}): TimetableRow[] {
  return getFocusedNelTimetableServices(options).map((service) => ({
    destinationPoint: service.destinationPoint,
    destinationTime: service.destinationTime,
    dwell: service.dwell,
    originPoint: service.originPoint,
    minDwell: 'Y',
    originTime: service.originTime,
    revision: 'Y',
    run: service.run,
    runTime: service.runTime ?? '',
    sched: service.scheduleNo,
    selectedStation: service.selectedStation,
    speed: 'Y',
    state: getServiceState(service.notes),
    stationPoint: service.stationPoint,
    stationTime: service.stationTime,
    train: service.serviceNo,
  }))
}

// Monitor 03's Manoeuvre before / after: the trip's note in SBST's timetable,
// word for word. SBST's PDFs (NEL_OTES_Weekday_03, _04) and the Weekday_04
// Full List workbook print one note per trip, in the row under Schedule No.;
// which end of the trip it belongs to is read from the trip itself:
// - RT1 Ins: every such trip starts at SKG (its first time), from RT1: before.
// - W'draw: every such trip ends at SKG (its last time; withdrawn there): after.
// - "@ OTPN", "@ HBF1", "@ HBFC", "@ PGC2": the trip starts at that place
//   (its first time at OTP, HBFN, PGCS): before.
// - Last NB, Last SB, OTES END: the end of a service or of the OTES pattern:
//   after; 1st SB, OTES START and any other note: before.
// A trip without a note shows none (the monitor's "-").
const NOTES_AFTER_THE_TRIP: ReadonlySet<string> = new Set(["W'draw", 'Last NB', 'Last SB', 'OTES END'])

export type TimetableManoeuvres = { after: string; before: string }

export function getServiceManoeuvres(notes: readonly string[]): TimetableManoeuvres {
  return {
    after: notes.filter((note) => NOTES_AFTER_THE_TRIP.has(note)).join(' '),
    before: notes.filter((note) => !NOTES_AFTER_THE_TRIP.has(note)).join(' '),
  }
}

type TimetableTripKey = Pick<TimetableRow, 'destinationPoint' | 'destinationTime' | 'originPoint' | 'originTime' | 'run' | 'sched' | 'stationPoint' | 'stationTime' | 'train'>

function getTripKey(row: TimetableTripKey) {
  return [row.run, row.sched, row.train, row.originPoint, row.originTime, row.stationPoint, row.stationTime, row.destinationPoint, row.destinationTime].join('|')
}

const manoeuvresByTimetable = new Map<NelTimetableName, Map<string, TimetableManoeuvres>>()

// The notes for a timetable row, from the timetable's own data (rows kept in
// a saved session carry no notes, so they are looked up, not stored).
export function getTimetableRowManoeuvres(row: TimetableTripKey, timetable: NelTimetableName = DEFAULT_NEL_TIMETABLE_NAME): TimetableManoeuvres {
  let byKey = manoeuvresByTimetable.get(timetable)

  if (!byKey) {
    byKey = new Map(nelTimetableServices[timetable].map((service) => [getTripKey({
      destinationPoint: service.destinationPoint,
      destinationTime: service.destinationTime,
      originPoint: service.originPoint,
      originTime: service.originTime,
      run: service.run,
      sched: service.scheduleNo,
      stationPoint: service.stationPoint,
      stationTime: service.stationTime,
      train: service.serviceNo,
    }), getServiceManoeuvres(service.notes)]))
    manoeuvresByTimetable.set(timetable, byKey)
  }

  return byKey.get(getTripKey(row)) ?? { after: '', before: '' }
}

export function createNelTrainRosterItems(options: NelTimetableRowsOptions = {}): NelTrainRosterItem[] {
  const rosterByTrainNumber = new Map<string, {
    directions: Set<string>
    firstScheduleNumber: string
    trainNumber: string
  }>()

  getFocusedNelTimetableServices(options).forEach((service) => {
    const existing = rosterByTrainNumber.get(service.serviceNo)

    if (existing) {
      existing.directions.add(service.direction)
      return
    }

    rosterByTrainNumber.set(service.serviceNo, {
      directions: new Set([service.direction]),
      firstScheduleNumber: service.scheduleNo,
      trainNumber: service.serviceNo,
    })
  })

  return Array.from(rosterByTrainNumber.values())
    .sort((left, right) => Number(left.trainNumber) - Number(right.trainNumber))
    .map((item) => ({
      firstScheduleNumber: item.firstScheduleNumber,
      service: item.directions.size > 1 ? 'NB/SB' : Array.from(item.directions)[0] ?? '',
      trainNumber: item.trainNumber,
    }))
}
