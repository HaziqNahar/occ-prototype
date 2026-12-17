import assert from 'node:assert/strict'
import { formatOccDate, formatSecondsOfDay, getOccMidnightMs, getOccSecondsOfDay } from '../../src/serverTime'
import {
  getTimetableClockNow,
  getTimetableClockSeconds,
  holdTimetableClock,
  runTimetableClockFrom,
} from '../../src/timetableClockState'

// The session clock's sums (design A.1). OCC time is Singapore time, worked
// out from an instant and a fixed +08:00, never from the machine's own zone.

const hms = (hours: number, minutes: number, seconds = 0) => hours * 3600 + minutes * 60 + seconds
// 10 Dec 2026 23:05:12.250 UTC is 11 Dec 07:05:12.250 in Singapore.
const instant = Date.UTC(2026, 11, 10, 23, 5, 12, 250)

// Live: the time of day from the instant, the same whatever the machine's zone.
{
  const before = process.env.TZ
  const readings = ['UTC', 'America/New_York', 'Asia/Kolkata', 'Asia/Singapore'].map((zone) => {
    process.env.TZ = zone
    return [getOccSecondsOfDay(instant), formatOccDate(instant), getTimetableClockSeconds({ mode: 'LIVE' }, instant)]
  })

  // (Assigning undefined would set the text "undefined".)
  if (before === undefined) {
    delete process.env.TZ
  } else {
    process.env.TZ = before
  }

  readings.forEach((reading) => assert.deepEqual(reading, readings[0]))
  assert.equal(readings[0][0], hms(7, 5, 12.25))
  assert.equal(readings[0][1], '11/12/26')
  assert.equal(formatSecondsOfDay(getOccSecondsOfDay(instant)), '07:05:12')
}

// Running: from a reading at real speed, fractions kept.
{
  const clock = runTimetableClockFrom(hms(7, 0), instant)

  assert.equal(getTimetableClockSeconds(clock, instant), hms(7, 0))
  assert.equal(getTimetableClockSeconds(clock, instant + 90_500), hms(7, 1, 30.5))
  // A reading before the clock's start does not run backwards.
  assert.equal(getTimetableClockSeconds(clock, instant - 5000), hms(7, 0))
}

// Held: the same reading at any instant.
{
  const clock = holdTimetableClock(hms(7, 6, 46))

  assert.equal(getTimetableClockSeconds(clock, instant), hms(7, 6, 46))
  assert.equal(getTimetableClockSeconds(clock, instant + 3_600_000), hms(7, 6, 46))
}

// Midnight: OCC midnight of the instant's OCC day; a reading past 24:00 wraps.
{
  assert.equal(getOccMidnightMs(instant), Date.UTC(2026, 11, 10, 16, 0))
  assert.equal(getOccSecondsOfDay(Date.UTC(2026, 11, 10, 16, 0)), 0)
  assert.equal(formatSecondsOfDay(hms(24, 0, 5)), '00:00:05')

  const running = runTimetableClockFrom(hms(23, 59, 50), instant)

  assert.equal(getTimetableClockSeconds(running, instant + 15_000), 5)
  // The instant a held clock stands for is on the same OCC day.
  assert.equal(getTimetableClockNow(holdTimetableClock(hms(7, 6, 46)), instant).getTime(), Date.UTC(2026, 11, 10, 23, 6, 46))
}
