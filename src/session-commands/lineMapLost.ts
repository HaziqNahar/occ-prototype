import { isDoorFaultLesson } from '../training-scenarios/doorFaultLesson'
import { isTimedLesson } from '../training-scenarios/timedLesson'
import type { OccSessionState } from '../types'
import { appendRunControlEvidence, transitionRun } from './runState'
import { isTraineeLineMapLost, SIMULATION_OWNER_STALE_MS } from './simulationOwner'

// A timed lesson cannot run without the trainee's Line Map: it is the window
// that moves the timetable trains. When it is lost the server pauses the lesson
// at once (the clock stops, so no Fail line passes while the trains stand
// still) and tells the trainer; the trainer resumes once the Line Map is back.

export const LINE_MAP_LOST_NOTE = 'Line Map closed: lesson paused. Ask the trainee to click Open my monitors.'
export const LINE_MAP_STILL_LOST_REASON = 'The Line Map is still closed. Ask the trainee to click Open my monitors.'
// The same instruction on the trainee's side (OCC-08): their page and monitors.
export const LINE_MAP_LOST_TRAINEE_NOTE = 'Line Map closed: lesson paused. Click Open my monitors.'
// The trainee's Line Map fell silent (no heartbeat): their network, not a closed window.
export const CONNECTION_LOST_NOTE = 'Trainee connection lost: lesson paused. Wait for their Line Map to reconnect.'

// Right after Start the trainee's Line Map may still be connecting.
export const LINE_MAP_START_GRACE_MS = 8000

let checksOn = true

// Tests only: a test with a trainee but no Line Map window switches the
// automatic pause off (and back on at its end).
export function setLineMapLostChecksForTests(on: boolean) {
  checksOn = on
}

export function isLineMapLessonRun(session: Pick<OccSessionState, 'activeScenario'>) {
  return isTimedLesson(session) || isDoorFaultLesson(session)
}

// A lesson that needs the trainee's Line Map is without it now: the server
// pauses it (below) and refuses Resume until it is back (trainerCommands.ts).
export function isLessonLineMapMissing(session: Pick<OccSessionState, 'activeScenario' | 'scenarioMode' | 'sessionMeta' | 'trainees'>, now: number) {
  return checksOn && isLineMapLessonRun(session) && isTraineeLineMapLost(session, now)
}

// The trainee's Line Map is needed before the lesson goes on: a lesson that
// runs on it, or a run the server paused because it was lost.
export function isLineMapNeededToResume(session: Pick<OccSessionState, 'activeScenario' | 'runPause' | 'scenarioMode' | 'sessionMeta' | 'trainees'>, now: number) {
  const pausedForIt = session.runPause !== undefined && session.runPause.reason !== 'TRAINER' && session.runPause.reason !== 'SERVER_RESTART'

  return isLessonLineMapMissing(session, now) || (pausedForIt && isTraineeLineMapLost(session, now))
}

// Why the Line Map is missing: the trainee's window that ran the trains is
// still named but has gone quiet (its network), or no trainee window runs them
// (it closed, or was never opened).
export function getLineMapLossReason(session: Pick<OccSessionState, 'sessionMeta' | 'trainees'>, now: number): 'CONNECTION_LOST' | 'LINE_MAP_LOST' {
  const owner = session.sessionMeta.simulationOwner
  const lastSeen = owner ? Date.parse(owner.lastSeenAt) : Number.NaN
  const traineeWindow = owner?.userRole === 'trainee' && session.trainees.some((trainee) => trainee.email === owner.userId)

  return traineeWindow && Number.isFinite(lastSeen) && now - lastSeen > SIMULATION_OWNER_STALE_MS ? 'CONNECTION_LOST' : 'LINE_MAP_LOST'
}

// The lesson paused for a lost Line Map; unchanged when nothing is lost.
export function pauseIfLineMapLost(session: OccSessionState, now: number): OccSessionState {
  if (session.scenarioMode !== 'RUNNING' || !isLessonLineMapMissing(session, now)) {
    return session
  }

  const startedAt = session.sessionMeta.startedAt ? Date.parse(session.sessionMeta.startedAt) : Number.NaN

  if (Number.isFinite(startedAt) && now - startedAt < LINE_MAP_START_GRACE_MS) {
    return session
  }

  // A window that fell silent (not closed) lost the trains when it last
  // reported: the lesson is held there, not at the later moment found out.
  const owner = session.sessionMeta.simulationOwner
  const lastSeen = owner ? Date.parse(owner.lastSeenAt) : Number.NaN
  const silentSince = Number.isFinite(lastSeen) && now - lastSeen > SIMULATION_OWNER_STALE_MS ? lastSeen : Number.NaN
  const heldAt = Number.isFinite(silentSince) && silentSince > (Number.isFinite(startedAt) ? startedAt : 0) ? silentSince : now

  const reason = getLineMapLossReason(session, now)
  const lost = reason === 'CONNECTION_LOST'

  return {
    ...transitionRun(
      appendRunControlEvidence(
        session,
        lost ? 'Run paused: trainee connection lost' : 'Run paused: Line Map closed',
        lost
          ? 'The trainee\'s Line Map stopped reporting. The lesson clock is held until the trainer resumes.'
          : 'The trainee\'s Line Map was lost. The lesson clock is held until the trainer resumes.',
      ),
      { reason, type: 'PAUSE' },
      { now: heldAt },
    ),
    scenarioNotice: { text: lost ? CONNECTION_LOST_NOTE : LINE_MAP_LOST_NOTE, tone: 'warning' },
  }
}
