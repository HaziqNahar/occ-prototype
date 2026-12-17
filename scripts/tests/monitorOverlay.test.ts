import assert from 'node:assert/strict'
import { getMonitorOverlayVariant, getMonitorOverlayView, isMonitorOverlayShown } from '../../src/monitorLock'
import type { MonitorOverlayVariant } from '../../src/monitorLock'
import { LINE_MAP_LOST_TRAINEE_NOTE } from '../../src/session-commands/lineMapLost'
import { PAUSED_BY_TRAINER_TEXT, RESTART_PAUSED_TEXT, SIGNED_OUT_TRAINEE_TEXT } from '../../src/session-commands/pauseReason'
import { createInitialSession } from '../../src/sessionState'
import { getTrainingScenarioDefinition } from '../../src/training-scenarios/definitions'
import type { OccSessionState, RunLedger, SessionScreenRole } from '../../src/types'

// The one overlay on the trainee's three monitors (Haziq, 17 Dec): every
// session state and what it shows, on the Line Map (primary) and on Alarms
// and Timetable (secondary).

const now = Date.UTC(2026, 11, 17, 1, 0)
const base = createInitialSession()
const trainee = { email: 'alex.tan', joinedAt: '09:00', name: 'Alex Tan' } as OccSessionState['trainees'][number]
const screen = (role: SessionScreenRole) => ({
  joinedAt: new Date(now - 60_000).toISOString(),
  label: role,
  lastSeenAt: new Date(now - 2000).toISOString(),
  role,
  route: '/screen/line-map' as const,
  sourceId: `${role}-window`,
  status: 'ONLINE' as const,
})
const allScreens = { ALARM: screen('ALARM'), LINE_MAP: screen('LINE_MAP'), TIMETABLE: screen('TIMETABLE') }
// The trainee's Line Map runs the trains (a timed lesson needs it).
const owner = { label: 'Monitor 02 - Line Map', lastSeenAt: new Date(now).toISOString(), since: new Date(now).toISOString(), sourceId: 'LINE_MAP-window', userId: 'alex.tan', userRole: 'trainee' as const }
const launchAm = { ...base.activeScenario, id: 'train-launch', incident: 'AM peak', title: 'Manual train launch – AM peak' }
const doorFault = { ...base.activeScenario, id: 'door-fault-train', incident: 'Door fault', title: 'Train Door Fault' }
const ledger = (outcome?: RunLedger['outcome']): RunLedger => ({ calls: {}, kind: 'SCORED', ...(outcome ? { outcome } : {}), refusals: [], steps: {} })
const session = (patch: Partial<OccSessionState>): OccSessionState => ({
  ...base,
  activeScenario: launchAm,
  sessionMeta: { ...base.sessionMeta, screens: allScreens, simulationOwner: owner },
  trainees: [trainee],
  ...patch,
})
const view = (state: OccSessionState, variant: MonitorOverlayVariant, options: { linkLost?: boolean; synced?: boolean; unavailable?: string } = {}) => (
  getMonitorOverlayView({ linkLost: options.linkLost ?? false, nowMs: now, session: state, synced: options.synced ?? true, unavailable: options.unavailable, variant })
)

assert.equal(getMonitorOverlayVariant('LINE_MAP'), 'primary')
assert.equal(getMonitorOverlayVariant('ALARMS'), 'secondary')
assert.equal(getMonitorOverlayVariant('TIMETABLE'), 'secondary')

// Connecting: the window has no session from the server yet.
assert.deepEqual(view(base, 'primary', { synced: false }), { message: 'Connecting to training session…', state: 'CONNECTING' })
assert.deepEqual(view(base, 'secondary', { synced: false }), { heading: 'Standby', message: 'Connecting to training session…', state: 'CONNECTING' })
assert.equal(view(base, 'primary', { synced: false, unavailable: 'No exercise with that code.' })?.message, 'No exercise with that code.', 'the server\'s own reason')

// No lesson loaded.
{
  const idle = session({ activeScenario: base.activeScenario, scenarioMode: 'IDLE' })

  assert.deepEqual(view(idle, 'primary'), { connection: 'All 3 monitors connected', message: 'Waiting for your trainer to select a lesson', state: 'NO_LESSON' })
  assert.deepEqual(view(idle, 'secondary'), { heading: 'Standby', message: 'Waiting for your trainer to select a lesson', state: 'NO_LESSON' })
}

// Ready: loaded, not started. The Line Map names the lesson, its peak and mode.
{
  const ready = session({ scenarioMode: 'READY' })

  assert.deepEqual(view(ready, 'primary'), {
    connection: 'All 3 monitors connected',
    heading: 'Manual train launch',
    lessonMeta: 'AM peak · Practice',
    message: 'Waiting for your trainer to start',
    state: 'READY',
  })
  assert.deepEqual(view(ready, 'secondary'), { heading: 'Standby', message: 'Waiting for your trainer to start', state: 'READY' })

  // No peak where the lesson has none; the mode from the session.
  const door = view(session({ activeScenario: doorFault, scenarioMode: 'READY', trainingMode: 'ASSESSMENT' }), 'primary')

  assert.equal(door?.heading, 'Train Door Fault')
  assert.equal(door?.lessonMeta, 'Assessment')

  // The real presence, as on the trainee's My session list.
  const missingTimetable = session({ scenarioMode: 'READY', sessionMeta: { ...base.sessionMeta, screens: { ALARM: screen('ALARM'), LINE_MAP: screen('LINE_MAP') }, simulationOwner: owner } })

  assert.equal(view(missingTimetable, 'primary')?.connection, '2 of 3 monitors connected')
  assert.equal(view({ ...missingTimetable, sessionMeta: { ...base.sessionMeta, screens: {} } }, 'primary')?.connection, '0 of 3 monitors connected')
}

// Running: no overlay.
{
  const running = session({ runLedger: ledger(), scenarioMode: 'RUNNING' })

  assert.equal(view(running, 'primary'), undefined)
  assert.equal(view(running, 'secondary'), undefined)
  assert.equal(isMonitorOverlayShown(running, false), false)
  assert.equal(isMonitorOverlayShown(running, true), true)

  for (const mode of ['IDLE', 'READY', 'PAUSED', 'COMPLETE'] as const) {
    assert.equal(isMonitorOverlayShown({ scenarioMode: mode }, false), true, mode)
  }
}

// Paused, with the actual reason (pauseReason.ts, lineMapLost.ts).
{
  const byTrainer = session({ runPause: { at: now, reason: 'TRAINER', simSeconds: 100 }, scenarioMode: 'PAUSED' })

  assert.deepEqual(view(byTrainer, 'primary'), {
    connection: 'All 3 monitors connected',
    detail: PAUSED_BY_TRAINER_TEXT,
    heading: 'Manual train launch',
    lessonMeta: 'AM peak · Practice',
    message: 'Lesson paused',
    state: 'PAUSED',
  })
  assert.deepEqual(view(byTrainer, 'secondary'), { detail: PAUSED_BY_TRAINER_TEXT, message: 'Lesson paused', state: 'PAUSED' })

  // The Line Map closed: no trainee window runs the trains.
  const mapClosed = session({ runPause: { at: now, reason: 'LINE_MAP_LOST', simSeconds: 100 }, scenarioMode: 'PAUSED', sessionMeta: { ...base.sessionMeta, screens: allScreens } })

  assert.equal(view(mapClosed, 'secondary')?.detail, LINE_MAP_LOST_TRAINEE_NOTE)

  // The trainee signed out.
  const signedOut = session({ runPause: { at: now, reason: 'TRAINEE_SIGNED_OUT', simSeconds: 100 }, scenarioMode: 'PAUSED', trainees: [{ ...trainee, signedOutAt: new Date(now).toISOString() }] })

  assert.equal(view(signedOut, 'secondary')?.detail, SIGNED_OUT_TRAINEE_TEXT)

  const restarted = session({ runPause: { at: now, reason: 'SERVER_RESTART', simSeconds: 100 }, scenarioMode: 'PAUSED' })

  assert.equal(view(restarted, 'secondary')?.detail, RESTART_PAUSED_TEXT)
}

// Connection lost wins over every state but connecting.
for (const mode of ['IDLE', 'READY', 'RUNNING', 'PAUSED', 'COMPLETE'] as const) {
  assert.deepEqual(view(session({ scenarioMode: mode }), 'primary', { linkLost: true }), { message: 'Connection lost. Reconnecting…', state: 'LINK_LOST' }, mode)
  assert.deepEqual(view(session({ scenarioMode: mode }), 'secondary', { linkLost: true }), { message: 'Connection lost. Reconnecting…', state: 'LINK_LOST' }, mode)
}

// Completed: the result the server recorded (Pass, Fail or Stopped), then how
// it ended.
{
  const ended = (outcome: NonNullable<RunLedger['outcome']>) => session({ runLedger: ledger(outcome), scenarioMode: 'COMPLETE' })
  const pass = ended({ openStepIds: [], reason: 'COMPLETED', result: 'PASS' })

  assert.deepEqual(view(pass, 'primary'), {
    detail: 'Every step done.',
    heading: 'Manual train launch',
    lessonMeta: 'AM peak · Practice',
    message: 'Lesson ended',
    result: 'Pass',
    state: 'ENDED',
  })
  assert.deepEqual(view(pass, 'secondary'), { detail: 'Every step done.', message: 'Lesson ended', result: 'Pass', state: 'ENDED' })

  // The timed deadline: the Fail line as the lesson recorded it.
  const deadline = ended({ openStepIds: [], reason: 'DEADLINE_MISSED', result: 'FAIL', text: '313 late: 314 held' })

  assert.deepEqual(view(deadline, 'secondary'), { detail: '313 late: 314 held.', message: 'Lesson ended', result: 'Fail', state: 'ENDED' })

  // Assessment's first wrong command.
  assert.equal(view(ended({ openStepIds: [], reason: 'WRONG_COMMAND', result: 'FAIL', text: 'Wrong train held' }), 'secondary')?.detail, 'Wrong train held.')

  // The trainer's Complete with steps open.
  assert.deepEqual(view(ended({ openStepIds: ['a'], reason: 'STOPPED', result: 'STOPPED' }), 'secondary'), { detail: 'Ended by the trainer.', message: 'Lesson ended', result: 'Stopped', state: 'ENDED' })

  // A Pass with a step not done: as History says it.
  const task = getTrainingScenarioDefinition('train-launch').tasks.find((item) => item.monitor !== 'IOS')!

  assert.equal(view(ended({ openStepIds: [task.id], reason: 'COMPLETED', result: 'PASS' }), 'secondary')?.detail, `Missed: ${task.label}${task.critical ? ' (critical)' : ''}`)
}
