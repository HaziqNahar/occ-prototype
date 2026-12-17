import assert from 'node:assert/strict'
import { nelOtesWeekday03Services } from '../../src/data/nelOtesWeekday03Services'

// Guards the Weekday 03 times against a dropped first digit (e.g. "0:12:50" for "10:12:50").
// After-midnight times are written 24:xx:xx, so every time must parse, and within one
// run the origin, station and destination times must be in order and close together.
const TIME = /^\d{1,2}:[0-5]\d:[0-5]\d$/
const toSeconds = (value: string) => {
  const [hours, minutes, seconds] = value.split(':').map(Number)
  return hours * 3600 + minutes * 60 + seconds
}

const MAX_RUN_SECONDS = 75 * 60

for (const service of nelOtesWeekday03Services) {
  const label = `service ${service.serviceNo} schedule ${service.scheduleNo} page ${service.page}`
  for (const field of ['originTime', 'stationTime', 'destinationTime'] as const) {
    assert.match(service[field], TIME, `${label}: ${field} "${service[field]}" does not parse`)
    assert.ok(
      toSeconds(service[field]) >= 4 * 3600,
      `${label}: ${field} "${service[field]}" is before 4:00 (dropped digit?)`,
    )
  }

  const origin = toSeconds(service.originTime)
  const station = toSeconds(service.stationTime)
  const destination = toSeconds(service.destinationTime)
  assert.ok(
    origin <= station && station <= destination,
    `${label}: times out of order (${service.originTime}, ${service.stationTime}, ${service.destinationTime})`,
  )
  assert.ok(
    destination - origin <= MAX_RUN_SECONDS,
    `${label}: run takes too long (${service.originTime} to ${service.destinationTime})`,
  )
}

console.log('nelTimetableWeekday03Times tests passed')
