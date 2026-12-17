import assert from 'node:assert/strict'
import { applySessionCommand } from '../../src/session-commands/applySessionCommand'
import { formatSecondsOfDay, getOccSecondsOfDay } from '../../src/serverTime'
import { createInitialSession } from '../../src/sessionState'
import type { OccSessionState } from '../../src/types'

// With `now` far from this PC's time, every new evidence and alarm row
// carries the session's lesson time and the server's instant; none the PC's
// (design A.3, the finishing pass in stamps.ts).

const trainer = { actor: { name: 'Trainer', role: 'trainer' as const } }
const trainee = { actor: { name: 'Alex Tan', role: 'trainee' as const } }
// 1 Jan 2030, 10:00:00 in Singapore: years from the PC's clock.
const now = Date.UTC(2030, 0, 1, 2, 0, 0)
const pcTime = formatSecondsOfDay(getOccSecondsOfDay(Date.now()))
const newRows = (before: OccSessionState, after: OccSessionState) => {
  const old = new Set(before.evidenceLog.map((row) => row.id))

  return after.evidenceLog.filter((row) => !old.has(row.id))
}

const loaded = applySessionCommand(createInitialSession(), {
  duration: '15:00',
  incident: 'Door fault',
  kind: 'DOOR_FAULT',
  timetableName: 'NEL_OTES_Weekday_03',
  trainingMode: 'PRACTICE',
  type: 'LOAD_SCENARIO',
}, { ...trainer, now }).session
const started = applySessionCommand(loaded, { type: 'START_SCENARIO' }, { ...trainer, now }).session

// The run's clock runs from the time of day at Start: 10:00:00.
{
  const rows = newRows(loaded, started)

  assert.ok(rows.length > 0)

  for (const row of rows) {
    assert.equal(row.at, now)
    assert.equal(row.simSeconds, 10 * 3600)
    assert.equal(row.time, '10:00:00')
  }

  // The Door Fault's alarm, raised at Start, in lesson time on the OCC date.
  const alarm = started.alarmSummaryRows.find((row) => !loaded.alarmSummaryRows.includes(row))

  assert.ok(alarm, 'the alarm appears at Start')
  assert.equal(alarm.timestamp, '01/01/30 10:00:00')

  const event = started.eventRows.find((row) => !loaded.eventRows.includes(row))

  assert.ok(event)
  assert.equal(event.time, '01/01 10:00:00')
}

// A trainee's action 65 s later: 10:01:05, and never the PC's time.
{
  const later = now + 65_000
  const trainId = started.activeScenario.targetTrainId ?? '317'
  const after = applySessionCommand(started, { page: 'information', trainId, type: 'SELECT_TRAIN', view: 'inspector' }, { ...trainee, now: later }).session
  const rows = newRows(started, after)

  assert.ok(rows.length > 0)

  for (const row of rows) {
    assert.equal(row.at, later)
    assert.equal(row.time, '10:01:05')
    assert.equal(row.simSeconds, 10 * 3600 + 65)
  }

  if (pcTime !== '10:01:05' && pcTime !== '10:00:00') {
    assert.equal(after.evidenceLog.some((row) => row.time === pcTime), false, 'no row in the PC\'s time')
  }
}
