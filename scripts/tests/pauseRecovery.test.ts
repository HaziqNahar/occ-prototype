import assert from 'node:assert/strict'
import { getMonitorLockState } from '../../src/monitorLock'
import { applySessionCommand, tickSessionClock } from '../../src/session-commands/applySessionCommand'
import { CONNECTION_LOST_NOTE, LINE_MAP_LOST_NOTE, LINE_MAP_LOST_TRAINEE_NOTE } from '../../src/session-commands/lineMapLost'
import {
  getPauseView,
  LINE_MAP_BACK_NOTE,
  LINE_MAP_CLOSED_NOTE,
  PAUSED_BY_TRAINER_TEXT,
  RESTART_PAUSED_TEXT,
  SIGNED_OUT_TRAINEE_TEXT,
  WAITING_FOR_TRAINER_TEXT,
} from '../../src/session-commands/pauseReason'
import { checkRunGuard, PAUSED_LESSON_REASON } from '../../src/session-commands/runGuards'
import { SIMULATION_OWNER_STALE_MS } from '../../src/session-commands/simulationOwner'
import { clearTraineeSignedOut, isTraineeSignedOut, signOutTrainee, TRAINEE_SIGNED_OUT_NOTE } from '../../src/session-commands/traineeSignOut'
import type { SessionActor } from '../../src/session-commands/types'
import { createInitialSession } from '../../src/sessionState'
import { getTrainingScenarioDefinition } from '../../src/training-scenarios/definitions'
import { FAULT_STATIONS } from '../../src/training-scenarios/faultLocation'
import { getCoachState, getDoorFaultReleaseWait, getSignalAheadOfTrain, getStepHint } from '../../src/training-scenarios/hints'
import type { OccSessionState } from '../../src/types'
import { startRun } from './support/lesson'

// Why a run is paused, who acts, and when it can go on (R9-R11), the same on
// every screen; the trainee's own sign-out (R10); Door Fault's release (R12).

const trainer: SessionActor = { name: 'Trainer', role: 'trainer' }
const trainee: SessionActor = { name: 'Alex Tan', role: 'trainee', userId: 'alex.tan' }

function lesson(kind: 'TRAIN_LAUNCH' | 'DOOR_FAULT' = 'TRAIN_LAUNCH', incident = 'AM peak') {
  const base: OccSessionState = {
    ...createInitialSession(),
    trainees: [{ email: 'alex.tan', joinedAt: '09:00', monitor: 'Line Map', name: 'Alex Tan', role: 'Traffic Controller', status: 'Joined' }],
  }
  const loaded = applySessionCommand(base, {
    duration: '06:00',
    ...(kind === 'DOOR_FAULT' ? { faultLocation: { station: 'PGL', track: 'SB' as const, trainId: '345' } } : {}),
    incident,
    kind,
    timetableName: base.timetableName,
    trainingMode: 'PRACTICE',
    type: 'LOAD_SCENARIO',
  }, { actor: trainer })

  assert.equal(loaded.accepted, true, loaded.reason)
  return startRun(loaded.session)
}

function doorFaultAt(station: string, track: 'NB' | 'SB') {
  const base: OccSessionState = {
    ...createInitialSession(),
    trainees: [{ email: 'alex.tan', joinedAt: '09:00', monitor: 'Line Map', name: 'Alex Tan', role: 'Traffic Controller', status: 'Joined' }],
  }
  const loaded = applySessionCommand(base, {
    duration: '06:00',
    faultLocation: { station, track, trainId: '345' },
    incident: 'Door fault',
    kind: 'DOOR_FAULT',
    timetableName: base.timetableName,
    trainingMode: 'PRACTICE',
    type: 'LOAD_SCENARIO',
  }, { actor: trainer })

  assert.equal(loaded.accepted, true, loaded.reason)
  return startRun(loaded.session)
}

const withOwner = (session: OccSessionState, lastSeenMs: number | null): OccSessionState => {
  const meta = { ...session.sessionMeta }

  if (lastSeenMs === null) {
    delete meta.simulationOwner
  } else {
    meta.simulationOwner = {
      label: 'Monitor 02 - Line Map',
      lastSeenAt: new Date(lastSeenMs).toISOString(),
      since: new Date(lastSeenMs).toISOString(),
      sourceId: 'trainee-window',
      userId: 'alex.tan',
      userRole: 'trainee',
    }
  }

  return { ...session, sessionMeta: meta }
}
const resume = (session: OccSessionState, now: number) => applySessionCommand(session, { state: 'RESUME', type: 'SET_SCENARIO_STATE' }, { actor: trainer, now })

// The trainer's own Pause: the trainee is told it was the trainer; the console
// adds nothing (its Resume button says it all).
{
  const started = lesson()
  const now = Date.parse(started.sessionMeta.startedAt!) + 30_000
  const live = withOwner(started, now)
  const paused = applySessionCommand(live, { state: 'PAUSE', type: 'SET_SCENARIO_STATE' }, { actor: trainer, now }).session

  assert.deepEqual(getPauseView(paused, now), { actor: 'TRAINER', canResume: true, cause: 'TRAINER', trainee: PAUSED_BY_TRAINER_TEXT, trainer: '' })
  assert.deepEqual(getMonitorLockState(paused, false, now), { kind: 'PAUSED', text: PAUSED_BY_TRAINER_TEXT })

  // Then the Line Map closes: the trainee must reopen it before Resume.
  const closed = withOwner(paused, null)
  const view = getPauseView(closed, now)

  assert.equal(view?.cause, 'LINE_MAP_LOST')
  assert.equal(view?.actor, 'TRAINEE')
  assert.equal(view?.canResume, false)
  assert.equal(view?.trainer, LINE_MAP_CLOSED_NOTE)
  assert.equal(view?.trainee, LINE_MAP_LOST_TRAINEE_NOTE)
  assert.equal(resume(closed, now).accepted, false, 'Resume waits for the Line Map whatever paused the run')
  assert.equal(resume(paused, now).accepted, true)
}

// Closed (the window said so) and lost contact (fell silent) are told apart:
// the coach and console never put a lost connection down to the trainer.
{
  const started = lesson()
  const startedAt = Date.parse(started.sessionMeta.startedAt!)
  const closed = tickSessionClock(withOwner(started, null), startedAt + 30_000)

  assert.equal(closed.runPause?.reason, 'LINE_MAP_LOST')
  assert.equal(getPauseView(closed, startedAt + 30_000)?.trainer, LINE_MAP_LOST_NOTE)

  const lastSeen = startedAt + 30_000
  const silent = tickSessionClock(withOwner(started, lastSeen), lastSeen + SIMULATION_OWNER_STALE_MS + 1000)

  assert.equal(silent.runPause?.reason, 'CONNECTION_LOST')
  assert.equal(silent.scenarioNotice.text, CONNECTION_LOST_NOTE)
  assert.equal(CONNECTION_LOST_NOTE, 'Trainee connection lost: lesson paused. Wait for their Line Map to reconnect.')
  assert.ok(silent.evidenceLog.some((row) => row.kind === 'run-control' && row.action === 'Run paused: trainee connection lost'))
  assert.equal(getPauseView(silent, lastSeen + SIMULATION_OWNER_STALE_MS + 1000)?.cause, 'CONNECTION_LOST')

  // Back: the console says so, Resume stays the trainer's.
  const back = withOwner(silent, lastSeen + 120_000)
  const view = getPauseView(back, lastSeen + 120_000)

  assert.deepEqual(view, { actor: 'TRAINER', canResume: true, cause: 'LINE_MAP_BACK', trainee: WAITING_FOR_TRAINER_TEXT, trainer: LINE_MAP_BACK_NOTE })
  assert.equal(LINE_MAP_BACK_NOTE, 'Line Map is back. Select Resume.')
  assert.equal(back.scenarioMode, 'PAUSED', 'no automatic resume')
  assert.equal(resume(back, lastSeen + 120_000).accepted, true)

  // The coach while paused: the cause, never "Paused by the trainer".
  assert.equal(getCoachState(silent).kind, 'paused')
  assert.equal(getCoachState(silent, { stepWhilePaused: true }).kind, 'step', 'under the lock the step stays in view')
}

// A server restart: held, then Resume once the Line Map is back.
{
  const started = lesson()
  const now = Date.parse(started.sessionMeta.startedAt!) + 30_000
  const restarted: OccSessionState = { ...withOwner(started, null), runPause: { at: now, reason: 'SERVER_RESTART', simSeconds: 7 * 3600 + 60 }, scenarioMode: 'PAUSED' }

  assert.deepEqual(getPauseView(restarted, now), {
    actor: 'TRAINEE',
    canResume: false,
    cause: 'SERVER_RESTART',
    trainee: RESTART_PAUSED_TEXT,
    trainer: 'The server restarted. Lesson time held at 07:01:00. Waiting for the trainee\'s Line Map.',
  })
  assert.equal(getPauseView(withOwner(restarted, now), now)?.trainer, 'The server restarted. Lesson time held at 07:01:00. Select Resume.')
}

// Sign-out (R10): the lesson pauses with that reason, the trainee's windows
// close, Resume waits until they are back; their window reporting in clears it.
{
  const started = lesson()
  const now = Date.parse(started.sessionMeta.startedAt!) + 30_000
  const live = withOwner(started, now)
  const closed: string[] = []
  const signedOut = signOutTrainee(live, 'alex.tan', now, closed)

  assert.equal(signedOut.scenarioMode, 'PAUSED')
  assert.equal(signedOut.runPause?.reason, 'TRAINEE_SIGNED_OUT')
  assert.equal(signedOut.scenarioNotice.text, TRAINEE_SIGNED_OUT_NOTE)
  assert.equal(TRAINEE_SIGNED_OUT_NOTE, 'Trainee signed out. Ask them to sign in and reopen their monitors.')
  assert.equal(signedOut.sessionMeta.simulationOwner, undefined)
  assert.deepEqual(closed, ['trainee-window'])
  assert.equal(isTraineeSignedOut(signedOut), true)

  const view = getPauseView(signedOut, now)

  assert.equal(view?.cause, 'TRAINEE_SIGNED_OUT')
  assert.equal(view?.trainee, SIGNED_OUT_TRAINEE_TEXT)
  assert.equal(view?.canResume, false)

  const refused = resume(signedOut, now)

  assert.equal(refused.accepted, false)
  assert.equal(refused.reason, TRAINEE_SIGNED_OUT_NOTE)

  // Someone else signing out changes nothing.
  assert.equal(signOutTrainee(live, 'someone.else', now), live)

  const back = withOwner(clearTraineeSignedOut(signedOut, 'alex.tan'), now + 60_000)

  assert.equal(isTraineeSignedOut(back), false)
  assert.equal(getPauseView(back, now + 60_000)?.cause, 'LINE_MAP_BACK')
  assert.equal(resume(back, now + 60_000).accepted, true)

  // The trainee cannot act while paused, and is told why.
  const readiness = { command: 'Wake Up', trainId: '313', type: 'TRAIN_READINESS' } as const

  assert.equal(checkRunGuard(signedOut, readiness, trainee), PAUSED_LESSON_REASON)
  assert.equal(PAUSED_LESSON_REASON, 'The lesson is paused.')
  assert.equal(checkRunGuard({ ...signedOut, runPause: { ...signedOut.runPause!, reason: 'TRAINER' } }, readiness, trainee), 'Paused by your trainer.')
}

// Door Fault (R12): the trainer's review waits on the trainee's release; the
// coach shows that as the trainee's part of the same step.
{
  const doorFault = lesson('DOOR_FAULT', 'Door fault')

  assert.deepEqual(getDoorFaultReleaseWait(doorFault), { label: 'Release Train 345', trainId: '345' })

  const released: OccSessionState = { ...doorFault, runLedger: { ...doorFault.runLedger, doorFaultReleasedTrainId: '345' } }

  assert.equal(getDoorFaultReleaseWait(released), undefined)
  assert.equal(getDoorFaultReleaseWait(lesson()), undefined, 'only in a Door Fault run')
}

// Show me (R13): the signal ahead of a train, on its own track and facing its way.
{
  const doorFault = lesson('DOOR_FAULT', 'Door fault')
  const faulted = doorFault.trains.find((train) => train.id === '345')!

  assert.equal(getSignalAheadOfTrain(faulted), 'S700', '345 at PGL SB')
  assert.equal(getSignalAheadOfTrain({ ...faulted, direction: 'right' }) === 'S700', false, 'the other way is another signal')
}

// Show me's route step names a signal wherever a Door Fault happens. PGC is
// the end of the line: a northbound train there has no signal ahead, and
// turns back from S1104 (pgcTurnback.ts; R1104_704 as in Withdrawal). The
// route set there completes the step.
{
  const routeTask = getTrainingScenarioDefinition('door-fault').tasks.find((task) => task.mappedTaskId === 'setRoute')!
  const expected: Record<string, string> = {
    'PGC NB': 'Right-click signal S1104 (Train 345 turns back at PGC) → Define Route → choose the route → Set → Confirm',
    'PGC SB': 'Right-click signal S1102 (ahead of Train 345) → Define Route → choose the route → Set → Confirm',
    'PGL NB': 'Right-click signal S707 (ahead of Train 345) → Define Route → choose the route → Set → Confirm',
    'PGL SB': 'Right-click signal S700 (ahead of Train 345) → Define Route → choose the route → Set → Confirm',
    'SKG NB': 'Right-click signal S619 (ahead of Train 345) → Define Route → choose the route → Set → Confirm',
    'SKG SB': 'Right-click signal S608 (ahead of Train 345) → Define Route → choose the route → Set → Confirm',
  }

  for (const station of FAULT_STATIONS) {
    for (const track of ['NB', 'SB'] as const) {
      const run = doorFaultAt(station, track)
      const hint = getStepHint(run, routeTask)

      assert.deepEqual(hint.how, [expected[`${station} ${track}`]], `${station} ${track}`)
      assert.equal(hint.target?.kind, 'signal', `${station} ${track}: Show me outlines the signal`)
    }
  }

  const atPgcNb = doorFaultAt('PGC', 'NB')
  const alarm = atPgcNb.alarmSummaryRows.find((row) => row.scenarioAlarm)!
  const steps = [
    { trainId: '345', type: 'SELECT_TRAIN', view: 'menu' },
    { rowKeys: [`${alarm.timestamp}|${alarm.asset}|${alarm.description}`], type: 'ACK_ALARMS' },
    { routeLabel: 'Route R1104_704', set: true, signalLabel: 'S1104', type: 'SIGNAL_ROUTE' },
  ] as const
  const routed = steps.reduce((current, command) => {
    const result = applySessionCommand(current, command, { actor: trainee })

    assert.equal(result.accepted, true, `${command.type}: ${result.reason}`)
    return result.session
  }, atPgcNb)

  assert.equal(routed.scenarioTasks.setRoute, true, 'R1104_704 from S1104 completes the route step at PGC NB')
}

console.log('pauseRecovery tests passed')
