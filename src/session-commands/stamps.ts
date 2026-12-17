import { formatOccDate, formatSecondsOfDay } from '../serverTime'
import { getTimetableClockNow, getTimetableClockSeconds } from '../timetableClockState'
import { recordDoorFaultDeparture } from '../training-scenarios/doorFaultLesson'
import { foldNewEvidence } from '../training-scenarios/runLedger'
import type { OccSessionState } from '../types'
import type { SessionActor } from './types'

// The finishing pass of every server change. Reducers make rows without a
// time; here each new row gets the server's instant and the lesson time on
// the session's own clock, so every screen, the report and History show the
// same times whatever PC they run on. Then the run's ledger takes in the new
// rows (runLedger.ts foldNewEvidence).

type StampContext = {
  actor?: Pick<SessionActor, 'name' | 'role'>
  now: number
}

// The session clock's reading: lesson time in a lesson, time of day otherwise.
export function getSessionClockReading(session: Pick<OccSessionState, 'timetableClock'>, now: number) {
  const seconds = getTimetableClockSeconds(session.timetableClock, now)
  const dateMs = getTimetableClockNow(session.timetableClock, now).getTime()

  return {
    // "DD/MM HH:MM:SS": the SCADA event rows.
    eventTime: `${formatOccDate(dateMs).slice(0, 5)} ${formatSecondsOfDay(seconds)}`,
    seconds,
    // "DD/MM/YY HH:MM:SS": the Alarms monitor's summary rows.
    summaryTimestamp: `${formatOccDate(dateMs)} ${formatSecondsOfDay(seconds)}`,
    time: formatSecondsOfDay(seconds),
  }
}

function stampRows<T>(before: readonly T[], after: T[], isUnstamped: (row: T) => boolean, stamp: (row: T) => T): T[] {
  if (before === after || !after.some(isUnstamped)) {
    return after
  }

  const existing = new Set(before)

  return after.map((row) => (!existing.has(row) && isUnstamped(row) ? stamp(row) : row))
}

export function finishSessionChange(before: OccSessionState, after: OccSessionState, { actor, now }: StampContext): OccSessionState {
  if (before === after) {
    return after
  }

  const reading = getSessionClockReading(after, now)
  const stamped: OccSessionState = {
    ...after,
    alarmSummaryRows: stampRows(before.alarmSummaryRows, after.alarmSummaryRows, (row) => !row.timestamp, (row) => ({ ...row, timestamp: reading.summaryTimestamp })),
    eventRows: stampRows(before.eventRows, after.eventRows, (row) => !row.time, (row) => ({ ...row, time: reading.eventTime })),
    evidenceLog: stampRows(before.evidenceLog, after.evidenceLog, (row) => row.at === undefined, (row) => ({
      ...row,
      at: now,
      simSeconds: reading.seconds,
      time: row.time || reading.time,
    })),
    ...(after.trainerPopups
      ? { trainerPopups: stampRows(before.trainerPopups ?? [], after.trainerPopups, (popup) => popup.at === undefined, (popup) => ({ ...popup, at: now })) }
      : {}),
  }

  return foldNewEvidence(before, recordDoorFaultDeparture(stamped, now), { actor, now, simSeconds: reading.seconds })
}
