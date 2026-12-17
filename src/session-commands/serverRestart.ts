import { formatSecondsOfDay } from '../serverTime'
import { getTimetableClockSeconds, holdTimetableClock } from '../timetableClockState'
import type { OccSessionState } from '../types'
import { appendRunControlEvidence, transitionRun } from './runState'

// After the server stops (a restart, a crash, a power cut, or a clean stop),
// a running lesson comes back paused with its clock held where it was when
// the server was last alive. The trainer looks, then presses Resume; nobody
// fails because the server was down (design C.1).

export const SERVER_RESTART_PAUSE_ACTION = 'Run paused: the server restarted'

// The server ticks four times a second. A longer gap than this (the host PC
// slept, or the server stalled) is treated as a stop: the run is held where
// the clock last ran, the same way (server/sessionStore.ts).
export const SERVER_STALL_MS = 5000

// lastAliveMs: the server's last "alive at" reading (or the session's
// updatedAt when there is none). Unchanged when nothing was running.
export function holdSessionAfterServerStop(session: OccSessionState, lastAliveMs: number): OccSessionState {
  if (session.timetableClock.mode !== 'PLAYBACK') {
    return session
  }

  const seconds = getTimetableClockSeconds(session.timetableClock, lastAliveMs)
  const held: OccSessionState = { ...session, timetableClock: holdTimetableClock(seconds) }

  if (session.scenarioMode !== 'RUNNING') {
    return held
  }

  const recorded = appendRunControlEvidence(held, SERVER_RESTART_PAUSE_ACTION, `Lesson time held at ${formatSecondsOfDay(seconds)}.`)

  return {
    ...transitionRun(recorded, { reason: 'SERVER_RESTART', type: 'PAUSE' }, { now: lastAliveMs }),
    scenarioNotice: { text: 'Paused. The system restarted.', tone: 'info' },
  }
}

// The console's line for a run the server paused on restart.
export function getServerRestartNotice(session: Pick<OccSessionState, 'runPause' | 'scenarioMode'>) {
  if (session.scenarioMode !== 'PAUSED' || session.runPause?.reason !== 'SERVER_RESTART') {
    return null
  }

  return `The server restarted. Lesson time held at ${formatSecondsOfDay(session.runPause.simSeconds)}. Press Resume.`
}
