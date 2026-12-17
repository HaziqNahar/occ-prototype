import assert from 'node:assert/strict'
import { createTimetablePlaybackPlans } from '../../src/screens/line-map/timetablePlayback'
import { createTimetablePlaybackSchedule } from '../../src/screens/line-map/timetablePlaybackScheduler'
import { parseTimetableSeconds } from '../../src/screens/line-map/timetableServiceState'
import type { TimetableRow } from '../../src/types'

// B1: trains keep the timetable at the platforms. PDF NEL_OTES_Weekday_03,
// schedule 1028 (service 304): SKG arr 6:53:39 dep 6:54:14, PGL arr 6:56:35
// dep 6:57:10, PGCS arr 6:59:19. Each stop holds for its dwell: SKG the row's
// 0:35, PGL 35 s (Section B, Morning Peak). The app row gives the SKG departure (stationTime), the
// SKG-to-PGL run time and the PGCS arrival.
const row: TimetableRow = {
  destinationPoint: 'PGCS',
  destinationTime: '6:59:19',
  dwell: '0:35',
  originPoint: 'HBFS',
  originTime: '6:22:59',
  revision: '',
  run: 'NB',
  runTime: '2:21',
  sched: '1028',
  selectedStation: 'SKG',
  speed: '',
  state: 'RUN',
  stationPoint: 'SKG',
  stationTime: '6:54:14',
  train: '304',
}
const at = (time: string) => new Date(`2026-01-01T${time}+08:00`)
const seconds = (time: string) => parseTimetableSeconds(time)!

// Absolute time (seconds of day) of each step's scheduled entry, as the
// scheduler runs it for a plan made at `time`.
function stepTimes(time: string) {
  const plan = createTimetablePlaybackPlans([row], at(time))[0]

  assert.ok(plan, `a plan at ${time}`)
  const nowSeconds = seconds(time)
  const times = new Map<number, number>()

  createTimetablePlaybackSchedule([plan])
    .filter((entry) => !entry.platformDoorPhase && !entry.completeRoute)
    .forEach((entry) => times.set(entry.stepIndex, nowSeconds + (entry.delayMs / 1000)))

  return { plan, times }
}

const { plan, times } = stepTimes('06:50:00')
const stop = (code: string) => plan.platformStops.find((item) => item.platformCode === code)!
const skg = stop('SKG').stepIndex
const pgl = stop('PGL').stepIndex
const last = plan.steps.length - 1

assert.equal(times.get(skg + 1)! >= seconds('6:54:14'), true, 'leaves SKG no earlier than the departure time')
assert.ok(Math.abs(times.get(skg + 1)! - seconds('6:54:14')) < 1, `leaves SKG on time (${times.get(skg + 1)})`)
assert.ok(Math.abs(times.get(skg)! - seconds('6:53:39')) < 1, 'reaches SKG at the arrival time (departure minus the row\'s dwell)')
assert.ok(Math.abs(times.get(pgl)! - seconds('6:56:35')) < 1, 'reaches PGL at the arrival time (SKG departure + run time)')
assert.ok(Math.abs(times.get(pgl + 1)! - seconds('6:57:10')) < 1, 'leaves PGL at the departure time (35 s dwell)')
assert.ok(Math.abs(times.get(last)! - seconds('6:59:19')) < 1, 'reaches PGCS at the arrival time')

// A plan made part-way (after SKG) gives the same times: the holds are not
// counted again or dropped.
const later = stepTimes('06:55:00')

for (const stepIndex of [pgl, pgl + 1, last]) {
  assert.ok(Math.abs(later.times.get(stepIndex)! - times.get(stepIndex)!) < 1, `step ${stepIndex} has the same time after a reload`)
}

// The doors open as the train stops and close just before it leaves.
{
  const doors = createTimetablePlaybackSchedule([plan])
    .filter((entry) => entry.stepIndex === skg && entry.platformDoorPhase)
    .map((entry) => `${entry.platformDoorPhase} ${seconds('06:50:00') + (entry.delayMs / 1000) - seconds('6:53:39')}`)

  assert.deepEqual(doors, ['UNKNOWN_BEFORE 1', 'CYCLING 3.5', 'UNKNOWN_AFTER 32', 'NORMAL 34.5'])
}

// PM peak: the row's SKG dwell is the Evening Peak 0:37, and PGL holds 37 s
// (BGK NB 30 s in all columns). PDF schedule 1242 (service 331): SKG 17:54:23
// to 17:55:00, PGL 17:57:21 to 17:57:58, PGCN 17:59:55 (117 s from PGL).
{
  const pm = createTimetablePlaybackPlans([{ ...row, destinationPoint: 'PGCN', destinationTime: '17:59:55', dwell: '0:37', originPoint: 'HBFN', originTime: '17:22:55', sched: '1242', stationTime: '17:55:00', train: '331' }], at('17:51:00'))[0]

  assert.deepEqual(pm.platformStops.filter((item) => item.platformCode !== 'PGC').map((item) => `${item.platformCode} ${item.holdMs}`), ['BGK 30000', 'SKG 37000', 'PGL 37000'])
}

// B1 reopened: a trip that ends at a timed stop keeps every timed point before
// it. Schedules 1010 and 1012 (PDF NEL_OTES_Weekday_03 page 1) were read as
// ending at PGL; PGL was then the trip's last step, its arrival anchor dropped
// every anchor, and the train ran 45.76 s late at SKG and 35 s late at PGL. At
// such an end the arrival comes from the run time (SKG departure + 2:21) and
// the trip's end time is the end of the dwell there (the PGL departure).
// 1028 (above) runs on to PGC and was right.
{
  const pglEnding = [
    { originTime: '5:47:50', pglArrival: '6:21:22', pglDeparture: '6:21:57', sched: '1010', skgArrival: '6:18:26', skgDeparture: '6:19:01', train: '335' },
    { originTime: '5:52:20', pglArrival: '6:25:52', pglDeparture: '6:26:27', sched: '1012', skgArrival: '6:22:56', skgDeparture: '6:23:31', train: '339' },
  ]

  for (const trip of pglEnding) {
    const pglRow: TimetableRow = {
      ...row,
      destinationPoint: 'PGL',
      destinationTime: trip.pglDeparture,
      originPoint: 'HBFN',
      originTime: trip.originTime,
      sched: trip.sched,
      stationTime: trip.skgDeparture,
      train: trip.train,
    }
    const startSeconds = seconds(trip.skgDeparture) - 35 - 88 - 30 - 105
    const tripPlan = createTimetablePlaybackPlans([pglRow], new Date(Date.parse('2026-01-01T00:00:00+08:00') + (startSeconds * 1000)))[0]

    assert.ok(tripPlan, `${trip.sched} has a plan at its start`)
    const tripTimes = new Map<number, number>()
    let completedAt: number | undefined

    createTimetablePlaybackSchedule([tripPlan]).forEach((entry) => {
      if (entry.completeRoute) {
        completedAt = startSeconds + (entry.delayMs / 1000)
      } else if (!entry.platformDoorPhase) {
        tripTimes.set(entry.stepIndex, startSeconds + (entry.delayMs / 1000))
      }
    })
    const tripStop = (code: string) => tripPlan.platformStops.find((item) => item.platformCode === code)!.stepIndex

    assert.equal(tripStop('PGL'), tripPlan.steps.length - 1, `${trip.sched}: PGL is the last step`)
    assert.ok(Math.abs(tripTimes.get(tripStop('SKG'))! - seconds(trip.skgArrival)) < 1, `${trip.sched} reaches SKG at ${trip.skgArrival} (${tripTimes.get(tripStop('SKG'))})`)
    assert.ok(Math.abs(tripTimes.get(tripStop('SKG') + 1)! - seconds(trip.skgDeparture)) < 1, `${trip.sched} leaves SKG at ${trip.skgDeparture}`)
    assert.ok(Math.abs(tripTimes.get(tripStop('PGL'))! - seconds(trip.pglArrival)) < 1, `${trip.sched} reaches PGL at ${trip.pglArrival} (${tripTimes.get(tripStop('PGL'))})`)
    assert.ok(Math.abs(completedAt! - seconds(trip.pglDeparture)) < 1, `${trip.sched} ends its trip at the end of the PGL dwell, ${trip.pglDeparture} (${completedAt})`)
  }
}
