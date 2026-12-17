import assert from 'node:assert/strict'
import { applySessionCommand, tickSessionClock } from '../../src/session-commands/applySessionCommand'
import { LINE_MAP_LOST_NOTE, LINE_MAP_START_GRACE_MS } from '../../src/session-commands/lineMapLost'
import { SIMULATION_OWNER_STALE_MS } from '../../src/session-commands/simulationOwner'
import type { SessionActor } from '../../src/session-commands/types'
import { createInitialSession } from '../../src/sessionState'
import { getTimetableClockSeconds } from '../../src/timetableClockState'
import type { OccSessionState } from '../../src/types'
import { getMonitorLockState } from '../../src/monitorLock'
import { atLessonTime, hms, startRun, tickTo } from './support/lesson'

// A timed lesson cannot run without the trainee's Line Map (it moves the
// timetable trains). When it is lost the server pauses the lesson at once; the
// clock stops, nothing fails, and the trainer resumes once it is back.

const trainer: SessionActor = { name: 'Trainer', role: 'trainer' }

function lesson(kind: 'TRAIN_LAUNCH' | 'TRAIN_WITHDRAWAL' | 'DOOR_FAULT' | 'PSD_FAULT' = 'TRAIN_LAUNCH', incident = 'AM peak') {
  const base: OccSessionState = {
    ...createInitialSession(),
    trainees: [{ email: 'alex.tan', joinedAt: '09:00', monitor: 'Line Map', name: 'Alex Tan', role: 'Traffic Controller', status: 'Joined' }],
  }
  const loaded = applySessionCommand(base, {
    duration: '06:00',
    incident,
    kind,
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

// The trainee's Line Map is live: the lesson runs. Closed: paused at once.
{
  const started = lesson()
  const at = (seconds: number) => atLessonTime(started, seconds)
  const live = withOwner(started, at(hms(7, 1)))

  assert.equal(tickSessionClock(live, at(hms(7, 1))).scenarioMode, 'RUNNING')
  assert.equal(tickTo(live, hms(7, 1)).scenarioMode, 'RUNNING')

  const closed = withOwner(live, null)
  const paused = tickSessionClock(closed, at(hms(7, 1, 20)))

  assert.equal(paused.scenarioMode, 'PAUSED')
  assert.equal(paused.runPause?.reason, 'LINE_MAP_LOST')
  assert.equal(paused.scenarioNotice.text, LINE_MAP_LOST_NOTE)
  assert.equal(LINE_MAP_LOST_NOTE, 'Line Map closed: lesson paused. Ask the trainee to click Open my monitors.')
  assert.equal(paused.timetableClock.mode, 'HELD', 'the clock stops')
  assert.ok(paused.evidenceLog.some((row) => row.kind === 'run-control' && row.action === 'Run paused: Line Map closed'))
  assert.deepEqual(getMonitorLockState(paused, false), { kind: 'PAUSED', text: 'Paused. Waiting for your trainer to resume.' })

  // No unfair Fail: ten minutes later (past 313's line) it is still paused.
  const reading = getTimetableClockSeconds(paused.timetableClock, at(hms(7, 1, 20)))

  assert.equal(getTimetableClockSeconds(paused.timetableClock, at(hms(7, 11))), reading)
  assert.equal(tickSessionClock(paused, at(hms(7, 11))), paused, 'nothing happens while paused')
  assert.equal(paused.runLedger.outcome, undefined, 'no Fail')

  // The trainer cannot resume while it is still closed; once it is back, Resume
  // runs the clock on from the held reading, with every train where it was.
  const stillClosed = applySessionCommand(paused, { state: 'RESUME', type: 'SET_SCENARIO_STATE' }, { actor: trainer, now: at(hms(7, 11)) })

  assert.equal(stillClosed.accepted, false)
  assert.equal(stillClosed.reason, 'The Line Map is still closed. Ask the trainee to click Open my monitors.')
  assert.equal(stillClosed.session.scenarioMode, 'PAUSED')

  const back = withOwner(paused, at(hms(7, 11)))
  const resumed = applySessionCommand(back, { state: 'RESUME', type: 'SET_SCENARIO_STATE' }, { actor: trainer, now: at(hms(7, 11)) })

  assert.equal(resumed.accepted, true)
  assert.equal(resumed.session.scenarioMode, 'RUNNING')
  assert.equal(getTimetableClockSeconds(resumed.session.timetableClock, at(hms(7, 11))), reading, 'runs on from the held reading')
  assert.equal(getTimetableClockSeconds(resumed.session.timetableClock, at(hms(7, 11)) + 5000), reading + 5)
  assert.equal(resumed.session.trains, paused.trains, 'no train jumps or doubles')
}

// A window that fell silent (not closed): held where it last reported.
{
  const started = lesson()
  const at = (seconds: number) => atLessonTime(started, seconds)
  const lastSeen = at(hms(7, 1))
  const silent = withOwner(started, lastSeen)
  const paused = tickSessionClock(silent, lastSeen + SIMULATION_OWNER_STALE_MS + 1000)

  assert.equal(paused.scenarioMode, 'PAUSED')
  assert.ok(Math.abs(getTimetableClockSeconds(paused.timetableClock, lastSeen + 600_000) - hms(7, 1)) < 0.01, 'held at the last report')
  assert.equal(tickSessionClock(silent, lastSeen + SIMULATION_OWNER_STALE_MS - 1000).scenarioMode, 'RUNNING', 'a quiet moment is not a loss')
}

// Right after Start the Line Map may still be connecting; the Withdrawal and
// the Train Door Fault lessons are paused the same way; a fault scenario that
// is not a timed lesson is not.
{
  const started = lesson()
  const startedAt = Date.parse(started.sessionMeta.startedAt!)

  assert.equal(tickSessionClock(started, startedAt + LINE_MAP_START_GRACE_MS - 1000), started, 'within the start grace')
  assert.equal(tickSessionClock(started, startedAt + LINE_MAP_START_GRACE_MS + 1000).scenarioMode, 'PAUSED')

  const withdrawal = lesson('TRAIN_WITHDRAWAL')

  assert.equal(tickSessionClock(withdrawal, Date.parse(withdrawal.sessionMeta.startedAt!) + 30_000).runPause?.reason, 'LINE_MAP_LOST')

  const doorFault = lesson('DOOR_FAULT', 'Door fault')

  assert.equal(tickSessionClock(doorFault, Date.parse(doorFault.sessionMeta.startedAt!) + 30_000).runPause?.reason, 'LINE_MAP_LOST')

  const psd = lesson('PSD_FAULT', 'PSD obstructed')

  assert.equal(tickSessionClock(psd, Date.parse(psd.sessionMeta.startedAt!) + 30_000).scenarioMode, 'RUNNING')
}

// Door Fault: the two minutes do not run while paused for a lost Line Map.
{
  const doorFault = lesson('DOOR_FAULT', 'Door fault')
  const startedAt = Date.parse(doorFault.sessionMeta.startedAt!)
  const at = (seconds: number) => startedAt + seconds * 1000
  const live = withOwner(doorFault, at(60))
  const paused = tickSessionClock(withOwner(live, null), at(60))

  assert.equal(paused.scenarioMode, 'PAUSED')

  const resumed = applySessionCommand(withOwner(paused, at(360)), { state: 'RESUME', type: 'SET_SCENARIO_STATE' }, { actor: trainer, now: at(360) }).session

  assert.equal(tickSessionClock(withOwner(resumed, at(360 + 59)), at(360 + 59)).scenarioMode, 'RUNNING', '119 s of run time')
  assert.equal(tickSessionClock(withOwner(resumed, at(360 + 60)), at(360 + 60)).scenarioMode, 'RUNNING', '120 s of run time')
  assert.equal(tickSessionClock(withOwner(resumed, at(360 + 61)), at(360 + 61)).scenarioMode, 'COMPLETE', '121 s of run time: Fail')
}

console.log('lineMapLost tests passed')
