import type { OccSessionState } from '../types'
import { appendRunControlEvidence, transitionRun } from './runState'

// The trainee pressed Sign out (R10). The server is told by the sign-out
// itself (POST /api/auth/logout), so it knows this from a lost connection:
// the trainee is marked signed out, their windows close at once (none of them
// can run the trains any more), and a running lesson pauses with that reason.
// The mark clears when one of their windows reports in again.

export const TRAINEE_SIGNED_OUT_NOTE = 'Trainee signed out. Ask them to sign in and reopen their monitors.'
export const TRAINEE_SIGNED_OUT_PAUSE_ACTION = 'Run paused: trainee signed out'

export function isTraineeSignedOut(session: Pick<OccSessionState, 'trainees'>) {
  return session.trainees.some((trainee) => Boolean(trainee.signedOutAt))
}

// Unchanged when the user is not this exercise's trainee. `closedSourceIds`
// gets the windows closed here (the server keeps them from taking the trains back).
export function signOutTrainee(session: OccSessionState, userId: string, now: number, closedSourceIds: string[] = []): OccSessionState {
  if (!session.trainees.some((trainee) => trainee.email === userId)) {
    return session
  }

  const at = new Date(now).toISOString()
  const screens = Object.fromEntries(Object.entries(session.sessionMeta.screens).map(([role, screen]) => {
    if (screen && screen.userId === userId && screen.status !== 'OFFLINE') {
      if (screen.sourceId) {
        closedSourceIds.push(screen.sourceId)
      }

      return [role, { ...screen, status: 'OFFLINE' as const }]
    }

    return [role, screen]
  }))
  const sessionMeta = { ...session.sessionMeta, screens }

  if (sessionMeta.simulationOwner?.userId === userId) {
    if (!closedSourceIds.includes(sessionMeta.simulationOwner.sourceId)) {
      closedSourceIds.push(sessionMeta.simulationOwner.sourceId)
    }

    delete sessionMeta.simulationOwner
  }

  const marked: OccSessionState = {
    ...session,
    sessionMeta,
    trainees: session.trainees.map((trainee) => (trainee.email === userId ? { ...trainee, signedOutAt: at } : trainee)),
  }

  if (session.scenarioMode === 'RUNNING') {
    return {
      ...transitionRun(
        appendRunControlEvidence(marked, TRAINEE_SIGNED_OUT_PAUSE_ACTION, 'The trainee signed out. The lesson clock is held until the trainer resumes.'),
        { reason: 'TRAINEE_SIGNED_OUT', type: 'PAUSE' },
        { now },
      ),
      scenarioNotice: { text: TRAINEE_SIGNED_OUT_NOTE, tone: 'warning' },
    }
  }

  return session.scenarioMode === 'PAUSED'
    ? appendRunControlEvidence(marked, 'Trainee signed out', 'The trainee signed out during the paused lesson.')
    : marked
}

// One of the trainee's windows reported in: they are signed in again.
export function clearTraineeSignedOut(session: OccSessionState, userId: string | undefined): OccSessionState {
  if (!userId || !session.trainees.some((trainee) => trainee.email === userId && trainee.signedOutAt)) {
    return session
  }

  return {
    ...session,
    trainees: session.trainees.map((trainee) => {
      if (trainee.email !== userId) {
        return trainee
      }

      const back = { ...trainee }

      delete back.signedOutAt

      return back
    }),
  }
}
