import { formatSecondsOfDay } from '../serverTime'
import type { OccSessionState } from '../types'
import { CONNECTION_LOST_NOTE, isLineMapNeededToResume, LINE_MAP_LOST_NOTE, LINE_MAP_LOST_TRAINEE_NOTE } from './lineMapLost'
import { isTraineeSignedOut, TRAINEE_SIGNED_OUT_NOTE } from './traineeSignOut'

// Why a run is paused and who acts next, in one place for every screen (R9,
// R11): the Trainer Console, the trainee's page, the Practice coach and the
// lock on the trainee's monitors. The saved reason (RunPause) says what paused
// it; the trainee's Line Map and sign-in now say whether it can go on.

export type PauseCause =
  | 'TRAINER'
  | 'SERVER_RESTART'
  | 'LINE_MAP_LOST'
  | 'CONNECTION_LOST'
  | 'TRAINEE_SIGNED_OUT'
  // Paused for a lost Line Map (or sign-out, or the connection) that is back now.
  | 'LINE_MAP_BACK'

export type PauseView = {
  // Who has to act before the lesson can go on.
  actor: 'TRAINER' | 'TRAINEE'
  canResume: boolean
  cause: PauseCause
  // The console's line; empty when the screen already says it (the trainer's own Pause).
  trainer: string
  // The trainee's page, monitor lock and coach.
  trainee: string
}

export const LINE_MAP_BACK_NOTE = 'Line Map is back. Select Resume.'
export const PAUSED_BY_TRAINER_TEXT = 'Paused by your trainer'
export const WAITING_FOR_TRAINER_TEXT = 'Paused. Waiting for your trainer to resume.'
export const RESTART_PAUSED_TEXT = 'Paused. The system restarted.'
export const SIGNED_OUT_TRAINEE_TEXT = 'Paused. Sign in again, then click Open my monitors.'
// The trainer paused, then the trainee's Line Map closed.
export const LINE_MAP_CLOSED_NOTE = 'Line Map closed. Ask the trainee to click Open my monitors.'

function restartLine(simSeconds: number, mapBack: boolean) {
  return `The server restarted. Lesson time held at ${formatSecondsOfDay(simSeconds)}. ${mapBack ? 'Select Resume.' : 'Waiting for the trainee\'s Line Map.'}`
}

type PausedSession = Pick<OccSessionState, 'runPause' | 'scenarioMode'> & Partial<Pick<OccSessionState, 'activeScenario' | 'sessionMeta' | 'trainees'>>

// nowMs: without it (a screen with no clock), the Line Map is taken as there.
export function getPauseView(session: PausedSession, nowMs?: number): PauseView | undefined {
  if (session.scenarioMode !== 'PAUSED') {
    return undefined
  }

  const reason = session.runPause?.reason ?? 'TRAINER'
  const { activeScenario, sessionMeta, trainees } = session
  const mapMissing = nowMs !== undefined && activeScenario !== undefined && sessionMeta !== undefined && trainees !== undefined
    && isLineMapNeededToResume({ activeScenario, runPause: session.runPause, scenarioMode: session.scenarioMode, sessionMeta, trainees }, nowMs)

  if (trainees && isTraineeSignedOut({ trainees })) {
    return { actor: 'TRAINEE', canResume: false, cause: 'TRAINEE_SIGNED_OUT', trainee: SIGNED_OUT_TRAINEE_TEXT, trainer: TRAINEE_SIGNED_OUT_NOTE }
  }

  if (reason === 'SERVER_RESTART') {
    return {
      actor: mapMissing ? 'TRAINEE' : 'TRAINER',
      canResume: !mapMissing,
      cause: 'SERVER_RESTART',
      trainee: RESTART_PAUSED_TEXT,
      trainer: restartLine(session.runPause?.simSeconds ?? 0, !mapMissing),
    }
  }

  if (mapMissing) {
    return reason === 'CONNECTION_LOST'
      ? { actor: 'TRAINEE', canResume: false, cause: 'CONNECTION_LOST', trainee: LINE_MAP_LOST_TRAINEE_NOTE, trainer: CONNECTION_LOST_NOTE }
      : {
          actor: 'TRAINEE',
          canResume: false,
          cause: 'LINE_MAP_LOST',
          trainee: LINE_MAP_LOST_TRAINEE_NOTE,
          trainer: reason === 'TRAINER' ? LINE_MAP_CLOSED_NOTE : LINE_MAP_LOST_NOTE,
        }
  }

  if (reason === 'TRAINER') {
    return { actor: 'TRAINER', canResume: true, cause: 'TRAINER', trainee: PAUSED_BY_TRAINER_TEXT, trainer: '' }
  }

  // LINE_MAP_LOST, CONNECTION_LOST or TRAINEE_SIGNED_OUT, and the Line Map is back.
  return { actor: 'TRAINER', canResume: true, cause: 'LINE_MAP_BACK', trainee: WAITING_FOR_TRAINER_TEXT, trainer: LINE_MAP_BACK_NOTE }
}
