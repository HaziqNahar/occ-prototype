import assert from 'node:assert/strict'
import {
  acknowledgeAlarmRows,
  acknowledgesScenarioAlarm,
  isScenarioAlarmPending,
} from '../../src/alarmAcknowledgement'
import { ALARM_SUMMARY_TOTAL, createInitialSession, getAlarmBannerRows, getAlarmSummaryCounts } from '../../src/sessionState'
import { createTrainingScenarioStartSession } from '../../src/trainingScenarios'
import { applySessionCommand } from '../../src/session-commands/applySessionCommand'
import { getAlarmRowKey } from '../../src/session-commands/types'

const armed = createTrainingScenarioStartSession(createInitialSession(), 'PSD_FAULT', 'Single PSD failed to close')
const rows = armed.alarmSummaryRows
const faultIndex = rows.findIndex((row) => row.scenarioAlarm)
const armedNoticeIndex = rows.findIndex((row) => !row.scenarioAlarm)

// The trainee's alarm list has no "IOS scenario armed" row: the real monitor never shows one.
assert.equal(rows.some((row) => row.description.startsWith('IOS scenario armed')), false)
assert.ok(armedNoticeIndex >= 0, 'another alarm row is on the list')

// Arming tags exactly one row: the incident alarm.
assert.equal(rows.filter((row) => row.scenarioAlarm).length, 1)
assert.equal(rows[faultIndex].description, 'PSD: BGK NB Door 04 Failed to Close')
assert.equal(isScenarioAlarmPending(rows), true)

// Acknowledging a different row earns no credit; the incident alarm does.
assert.equal(acknowledgesScenarioAlarm(rows, new Set([armedNoticeIndex])), false)
assert.equal(acknowledgesScenarioAlarm(rows, new Set([faultIndex])), true)
assert.equal(acknowledgesScenarioAlarm(rows, new Set(rows.map((_, index) => index))), true)

{
  const otherAcknowledged = acknowledgeAlarmRows(rows, new Set([armedNoticeIndex]))

  assert.equal(otherAcknowledged[armedNoticeIndex].acknowledgedAt !== undefined, true)
  assert.equal(otherAcknowledged[armedNoticeIndex].tone, 'grey')
  assert.equal(otherAcknowledged[faultIndex].acknowledgedAt, undefined, 'only the chosen row is acknowledged')
  assert.equal(isScenarioAlarmPending(otherAcknowledged), true)
}

{
  const acknowledged = acknowledgeAlarmRows(rows, new Set([faultIndex]), { keepRedTone: true })

  assert.equal(isScenarioAlarmPending(acknowledged), false)
  assert.equal(acknowledged[faultIndex].tone, 'red')
  // A second acknowledgement of the same alarm is not scored again.
  assert.equal(acknowledgesScenarioAlarm(acknowledged, new Set([faultIndex])), false)
}

// Sessions from before tagging keep the old rule: any acknowledgement counts.
assert.equal(acknowledgesScenarioAlarm(createInitialSession().alarmSummaryRows, new Set([0])), true)

// The server acknowledges the rows the monitor names and scores only the incident alarm.
{
  const actor = { name: 'Alex Tan', role: 'trainee' as const }
  const other = applySessionCommand(armed, { rowKeys: [getAlarmRowKey(rows[armedNoticeIndex])], type: 'ACK_ALARMS' }, { actor })

  assert.equal(other.accepted, true)
  assert.equal(other.session.scenarioTasks.ackAlarm, false)
  assert.ok(other.session.alarmSummaryRows[armedNoticeIndex].acknowledgedAt)

  const incident = applySessionCommand(armed, { rowKeys: [getAlarmRowKey(rows[faultIndex])], type: 'ACK_ALARMS' }, { actor })

  assert.equal(incident.accepted, true)
  assert.equal(incident.session.scenarioTasks.ackAlarm, true)
  assert.equal(isScenarioAlarmPending(incident.session.alarmSummaryRows), false)
}

// New alarms arrive unacknowledged (Ack N), add to the total and show in the
// header panel, newest last; acknowledging them clears the count.
{
  const baseline = createInitialSession().alarmSummaryRows

  assert.deepEqual(getAlarmSummaryCounts(baseline), { notAcknowledged: 0, total: ALARM_SUMMARY_TOTAL })
  assert.equal(getAlarmBannerRows(baseline).length, 4)
  assert.equal(rows[faultIndex].ack, 'N')
  assert.deepEqual(getAlarmSummaryCounts(rows), { notAcknowledged: 1, total: ALARM_SUMMARY_TOTAL + 1 })

  const banner = getAlarmBannerRows(rows)

  assert.equal(banner.length, 4)
  assert.equal(banner[3].description, rows[0].description)
  assert.match(banner[3].time, /^\d\d\/\d\d \d\d:\d\d:\d\d$/)
  assert.equal(getAlarmSummaryCounts(acknowledgeAlarmRows(rows, new Set(rows.map((_, index) => index)))).notAcknowledged, 0)
}
