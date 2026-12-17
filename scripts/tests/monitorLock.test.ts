import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { getLessonEndedText, getMonitorLinkNote, getMonitorLockState, getRunResultWord } from '../../src/monitorLock'
import { createInitialSession } from '../../src/sessionState'
import type { OccSessionState, RunLedger, SimulationOwner } from '../../src/types'

// The lock on the trainee's monitors (design B.4) and the lost-Line-Map note.

const base = createInitialSession()
const ledger = (outcome?: RunLedger['outcome']): RunLedger => ({
  calls: {},
  kind: 'SCORED',
  ...(outcome ? { outcome } : {}),
  refusals: [],
  steps: {},
})
const failOutcome: NonNullable<RunLedger['outcome']> = {
  openStepIds: [],
  reason: 'DEADLINE_MISSED',
  result: 'FAIL',
  text: '313 late: 314 held',
}

// Nothing locks a run that is ready or running.
assert.equal(getMonitorLockState({ ...base, scenarioMode: 'READY' }, false), undefined)
assert.equal(getMonitorLockState({ ...base, scenarioMode: 'RUNNING', runLedger: ledger() }, false), undefined)

// Paused.
assert.deepEqual(getMonitorLockState({ ...base, scenarioMode: 'PAUSED' }, false), { kind: 'PAUSED', text: 'Paused by your trainer' })

// Ended: the result on top, with the Fail reason.
assert.deepEqual(getMonitorLockState({ ...base, runLedger: ledger(failOutcome), scenarioMode: 'COMPLETE' }, false), {
  kind: 'ENDED',
  result: 'FAIL',
  text: 'Lesson ended: Fail. 313 late: 314 held.',
})
assert.equal(getLessonEndedText({ openStepIds: ['a'], reason: 'STOPPED', result: 'STOPPED' }), 'Lesson ended: Stopped.')
assert.equal(getLessonEndedText({ openStepIds: [], reason: 'COMPLETED', result: 'PASS' }), 'Lesson ended: Pass.')
assert.equal(getRunResultWord('STOPPED'), 'Stopped')

// A lost link wins over everything: nothing the trainee does would be saved.
assert.deepEqual(getMonitorLockState({ ...base, scenarioMode: 'PAUSED' }, true), { kind: 'LINK_LOST', text: 'Connection lost. Reconnecting…' })
assert.equal(getMonitorLockState({ ...base, scenarioMode: 'IDLE' }, true)?.kind, 'LINK_LOST')

// The lost-Line-Map note: other monitors only, during a run with a trainee,
// never on top of a lock.
{
  const now = Date.UTC(2026, 11, 11, 1, 0)
  const traineeOwner: SimulationOwner = {
    label: 'Monitor 02 - Line Map',
    lastSeenAt: new Date(now).toISOString(),
    since: new Date(now).toISOString(),
    sourceId: 'trainee-window',
    userId: 'alex.tan',
    userRole: 'trainee',
  }
  const running: OccSessionState = {
    ...base,
    runLedger: ledger(),
    scenarioMode: 'RUNNING',
    trainees: [{ email: 'alex.tan', joinedAt: '09:00', name: 'Alex Tan' } as OccSessionState['trainees'][number]],
  }
  const withOwner = (owner?: SimulationOwner): OccSessionState => ({ ...running, sessionMeta: { ...running.sessionMeta, simulationOwner: owner } })

  assert.equal(getMonitorLinkNote(withOwner(traineeOwner), 'ALARMS', false, now), undefined, 'the trainee\'s Line Map is live')
  assert.equal(getMonitorLinkNote(withOwner(), 'ALARMS', false, now), 'Line Map not connected')
  assert.equal(getMonitorLinkNote(withOwner(), 'TIMETABLE', false, now), 'Line Map not connected')
  assert.equal(getMonitorLinkNote(withOwner(), 'LINE_MAP', false, now), undefined, 'not on the Line Map itself')
  assert.equal(getMonitorLinkNote(withOwner(), 'ALARMS', true, now), undefined, 'the link-lost lock shows instead')
  assert.equal(getMonitorLinkNote({ ...withOwner(), scenarioMode: 'PAUSED' }, 'ALARMS', false, now), undefined, 'the pause lock shows instead')
}

// The overlay (Haziq, 17 Dec): a semi-transparent dark layer over the whole
// window, the SCADA recognisable under it; no blur, shadow, gradient or
// animation. Input blocked.
{
  const css = await readFile(new URL('../../src/styles/wave2.css', import.meta.url), 'utf8')
  const lockRule = css.match(/\.monitor-lock \{([^}]*)\}/)?.[1] ?? ''
  const overlayRules = css.slice(css.indexOf('.monitor-lock {'), css.indexOf('.monitor-lock-banner {'))

  assert.match(lockRule, /inset: 0/)
  assert.match(lockRule, /background: color-mix\(in srgb, var\(--control-bg\) \d+%, transparent\)/)
  assert.doesNotMatch(css, /backdrop-filter|filter:\s*blur/)
  assert.doesNotMatch(overlayRules, /box-shadow|gradient|animation|transition|opacity/)
}

// A restart pauses the run: the trainee's monitors say so, not "your trainer".
assert.deepEqual(
  getMonitorLockState({ ...base, runPause: { at: 1, reason: 'SERVER_RESTART', simSeconds: 100 }, scenarioMode: 'PAUSED' } as OccSessionState, false),
  { kind: 'PAUSED', text: 'Paused. The system restarted.' },
)
