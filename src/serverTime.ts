// The one clock of a training session: the server's. Server and browser both
// read it through serverNowMs().
//
// On the server it is steady: it starts from the PC clock when the server
// starts and then only moves forward with the stopwatch, so correcting the
// host PC's clock during a class neither fails nor stalls a lesson.
//
// In a browser it is the server's time as estimated by serverClock.ts (the
// browser installs that estimate with setServerNowSource). Without a server
// (the local demo mode) it is the PC's own clock.

type NowSource = () => number

function steadyNowMs() {
  return performance.timeOrigin + performance.now()
}

let source: NowSource = steadyNowMs

export function serverNowMs() {
  return source()
}

// The browser's estimate of the server's time (serverClock.ts).
export function setServerNowSource(next: NowSource | null) {
  source = next ?? steadyNowMs
}

// OCC time is Singapore time: UTC+08:00, no daylight saving. Times of day are
// worked out from an instant and this fixed offset, never from the PC's own
// time zone, so a server running in UTC or a PC set to another country shows
// the same time as every other screen.
export const OCC_UTC_OFFSET_MS = 8 * 60 * 60 * 1000
const MS_PER_DAY = 24 * 60 * 60 * 1000

function modulo(value: number, divisor: number) {
  return ((value % divisor) + divisor) % divisor
}

// Seconds since OCC midnight at an instant, with fractions.
export function getOccSecondsOfDay(ms: number) {
  return modulo(ms + OCC_UTC_OFFSET_MS, MS_PER_DAY) / 1000
}

// The instant of OCC midnight on the OCC day of an instant.
export function getOccMidnightMs(ms: number) {
  return ms - modulo(ms + OCC_UTC_OFFSET_MS, MS_PER_DAY)
}

// The OCC calendar date of an instant.
export function getOccDateParts(ms: number) {
  const shifted = new Date(ms + OCC_UTC_OFFSET_MS)

  return {
    day: shifted.getUTCDate(),
    month: shifted.getUTCMonth() + 1,
    weekday: shifted.getUTCDay(),
    year: shifted.getUTCFullYear(),
  }
}

const pad = (value: number) => String(value).padStart(2, '0')

// HH:MM:SS for a number of seconds into a day (wraps at midnight).
export function formatSecondsOfDay(seconds: number) {
  const whole = modulo(Math.floor(seconds), 24 * 60 * 60)

  return `${pad(Math.floor(whole / 3600))}:${pad(Math.floor(whole / 60) % 60)}:${pad(whole % 60)}`
}

// HH:MM of the real OCC time at an instant.
export function formatOccClockMinutes(ms: number) {
  return formatSecondsOfDay(getOccSecondsOfDay(ms)).slice(0, 5)
}

// DD/MM/YY of the OCC date at an instant.
export function formatOccDate(ms: number) {
  const { day, month, year } = getOccDateParts(ms)

  return `${pad(day)}/${pad(month)}/${pad(year % 100)}`
}
