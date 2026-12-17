import type { OccSessionState, SimulationOwner } from '../types'
import { isRunActive } from './runGuards'

// Which Line Map window runs the timetable traffic (design D.5). The server
// chooses: during a run with a trainee, the trainee's own Line Map; any Line
// Map otherwise, first come. Commanded moves are the server's own and do not
// depend on it.

// Screens heartbeat every 15 s, so three missed beats free the simulation.
export const SIMULATION_OWNER_STALE_MS = 45_000

export type SimulationClaimant = {
  label: string
  sourceId: string
  userId?: string
  userRole?: 'trainer' | 'trainee'
}

function isOwnTrainee(session: Pick<OccSessionState, 'trainees'>, person: Pick<SimulationClaimant, 'userId' | 'userRole'> | undefined) {
  return Boolean(person?.userRole === 'trainee' && person.userId && session.trainees.some((trainee) => trainee.email === person.userId))
}

export function isSimulationOwnerFresh(owner: SimulationOwner | undefined, nowMs: number): owner is SimulationOwner {
  return Boolean(owner && nowMs - Date.parse(owner.lastSeenAt) <= SIMULATION_OWNER_STALE_MS)
}

// Whether this window should run the simulation now: it already does; the
// simulation is free (no owner, or the owner fell silent); or it is the
// exercise's trainee and the owner is not.
export function shouldOwnSimulation(session: Pick<OccSessionState, 'sessionMeta' | 'trainees'>, claimant: SimulationClaimant, nowMs: number) {
  const owner = session.sessionMeta.simulationOwner

  if (owner?.sourceId === claimant.sourceId) {
    return true
  }

  if (!isSimulationOwnerFresh(owner, nowMs)) {
    return true
  }

  return isOwnTrainee(session, claimant) && !isOwnTrainee(session, owner)
}

// The console's "Line Map lost" warning: a run with a trainee is going and
// the trainee's Line Map is not open and connected. The clock keeps running
// (Haziq, 11 Dec); the trainer decides.
export function isTraineeLineMapLost(session: Pick<OccSessionState, 'scenarioMode' | 'sessionMeta' | 'trainees'>, nowMs: number) {
  if (!isRunActive(session) || session.trainees.length === 0) {
    return false
  }

  const owner = session.sessionMeta.simulationOwner

  return !isSimulationOwnerFresh(owner, nowMs) || !isOwnTrainee(session, owner)
}
