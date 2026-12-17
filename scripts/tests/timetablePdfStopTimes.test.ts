import assert from 'node:assert/strict'
import { createNelTimetableRows } from '../../src/data/nelTimetable'
import { PGC_PLATFORM_SEGMENT_IDS } from '../../src/screens/line-map/pgcTurnback'
import { createTimetablePlaybackPlans, TIMETABLE_PLAYBACK_REFRESH_MS } from '../../src/screens/line-map/timetablePlayback'
import { createTimetablePlaybackSchedule } from '../../src/screens/line-map/timetablePlaybackScheduler'
import { getTimetableRowStartSeconds, parseTimetableSeconds } from '../../src/screens/line-map/timetableServiceState'
import { WEEKDAY_03_PDF_STOP_TIMES } from './support/weekday03PdfStopTimes'

// B1 and R22: every Weekday_03 schedule, played on its own from its start,
// keeps the times the PDF's schedule pages print at HGN, BGK, SKG, PGL and PGC
// (support/weekday03PdfStopTimes.ts). A train arrives when it enters the
// platform block and leaves when it enters the next block; a trip that starts
// at HGN (NB) leaves HGN at its start, one that ends there (SB) arrives at its
// end. Allowed: 1 s (the RT1 lead-in steps are 0.9 s; times are whole seconds).
const TOLERANCE_SECONDS = 1
const BASE_MS = Date.parse('2026-01-01T00:00:00+08:00')
const toDaySeconds = (time: string) => {
  const seconds = parseTimetableSeconds(time)!

  return seconds < 3 * 3600 ? seconds + 86400 : seconds
}

type PdfStop = { code: string; times: number[] }

function parsePdfStops(value: string) {
  const [direction, ...rest] = value.split(' ')
  const stops: PdfStop[] = rest.join(' ').split('|').map((part) => {
    const [code, ...times] = part.split(' ')

    return { code, times: times.map(toDaySeconds) }
  })

  return { direction, stops }
}

const rows = createNelTimetableRows()
const problems: string[] = []
let compared = 0

assert.equal(rows.length, Object.keys(WEEKDAY_03_PDF_STOP_TIMES).length, 'one app row per PDF schedule')

for (const row of rows) {
  const pdf = WEEKDAY_03_PDF_STOP_TIMES[row.sched]

  assert.ok(pdf, `${row.sched} is in the PDF`)
  const { direction, stops } = parsePdfStops(pdf)

  assert.equal(row.run, direction, `${row.sched} direction`)
  const startSeconds = Math.ceil(getTimetableRowStartSeconds(row)!)
  const nowSeconds = startSeconds < 3 * 3600 ? startSeconds + 86400 : startSeconds
  const plan = createTimetablePlaybackPlans([row], new Date(BASE_MS + (nowSeconds * 1000)))[0]

  assert.ok(plan, `${row.sched} has a plan at its start`)
  const times = new Map<number, number>()

  createTimetablePlaybackSchedule([plan])
    .filter((entry) => !entry.platformDoorPhase && !entry.completeRoute)
    .forEach((entry) => times.set(entry.stepIndex, nowSeconds + (entry.delayMs / 1000)))

  const lastStepIndex = plan.steps.length - 1
  const check = (label: string, expected: number, actual: number | undefined) => {
    compared += 1

    if (actual === undefined || Math.abs(actual - expected) > TOLERANCE_SECONDS) {
      problems.push(`${row.sched} ${label}: PDF ${expected} s, simulator ${actual ?? 'none'}`)
    }
  }

  for (const stop of stops) {
    if (stop.code === 'PGCN' || stop.code === 'PGCS') {
      const pgcStop = plan.platformStops.find((item) => item.platformCode === 'PGC')

      if (!pgcStop || plan.steps[pgcStop.stepIndex]?.segmentId !== PGC_PLATFORM_SEGMENT_IDS[stop.code]) {
        compared += 1
        problems.push(`${row.sched} ${stop.code}: the simulator's trip has no stop on that platform (${plan.stationRouteId})`)
        continue
      }

      check(`${stop.code} ${direction === 'NB' ? 'arrival' : 'departure'}`, stop.times[0], direction === 'NB'
        ? times.get(pgcStop.stepIndex)
        : times.get(pgcStop.stepIndex + 1))
      continue
    }

    if (stop.code === 'HGN') {
      // NB trips start at HGN; SB trips end there.
      if (direction === 'NB') {
        check('HGN departure (trip start)', stop.times[1], getTimetableRowStartSeconds(row))
      } else {
        check('HGN arrival (trip end)', stop.times[0], times.get(lastStepIndex))
      }

      continue
    }

    const platformStop = plan.platformStops.find((item) => item.platformCode === stop.code && item.track === direction)

    assert.ok(platformStop, `${row.sched} stops at ${stop.code} ${direction}`)
    check(`${stop.code} arrival`, stop.times[0], times.get(platformStop.stepIndex))

    if (stop.times.length > 1) {
      check(`${stop.code} departure`, stop.times[1], platformStop.stepIndex < lastStepIndex ? times.get(platformStop.stepIndex + 1) : undefined)
    }
  }
}

console.log(`timetablePdfStopTimes: ${compared} PDF times over ${rows.length} schedules; ${problems.length} more than ${TOLERANCE_SECONDS} s out`)
assert.deepEqual(problems.slice(0, 20), [], `${problems.length} times differ from the PDF`)

// R22, live clock: the line map picks up a trip at its next refresh, from
// where the trip should be by then. A trip picked up one refresh after its
// start must not have passed its first stop yet, or it appears at the
// platform late (live 06:55 window: RT1 insertions 1029, 1033, 1037 and 1041
// appeared on SKG NB 19-24 s after their PDF times, with a 30 s refresh).
const lateStarts: string[] = []

for (const row of rows) {
  const startSeconds = Math.ceil(getTimetableRowStartSeconds(row)!) + Math.ceil(TIMETABLE_PLAYBACK_REFRESH_MS / 1000)
  const nowSeconds = startSeconds < 3 * 3600 ? startSeconds + 86400 : startSeconds
  const plan = createTimetablePlaybackPlans([row], new Date(BASE_MS + (nowSeconds * 1000)))[0]
  const firstStop = plan?.platformStops[0]

  if (!plan || (firstStop && firstStop.stepIndex > 0 && plan.firstStepIndex >= firstStop.stepIndex)) {
    lateStarts.push(`${row.sched} (${row.originPoint} ${row.originTime})`)
  }
}

assert.deepEqual(lateStarts.slice(0, 10), [], `${lateStarts.length} trips are past their first stop one refresh after their start`)
