import { getRunId } from './history'
import { getSessionId } from './sessionCode'
import type { OccSessionState } from './types'

// Three lifetimes (OCC-06): the exercise (its session id), the lesson loaded
// in it, and one run of that lesson (from Start). A screen's action belongs to
// all three as the screen showed them when the operator acted.

// The loaded lesson: the exercise, the lesson's revision (scenarioRevision:
// every Load, Retry, Stop and session reset makes a new one) and its
// trainees. It does not change on Start, Pause or Resume.
export function getLessonKey(session: Pick<OccSessionState, 'scenarioRevision' | 'sessionMeta' | 'trainees'>) {
  const trainees = session.trainees.map((trainee) => trainee.email).sort().join(',')

  return `${getSessionId(session)}|${session.scenarioRevision ?? 0}|${trainees}`
}

// Which lesson a screen's open windows belong to. When it changes, a screen
// closes its train windows, dialogs, selections and pending confirmations, so
// nothing from the last lesson acts on the next one.
export const getRunWindowsKey = getLessonKey

// The run a command is meant for (history.ts getRunId: its session and when
// it started; "not-started" before Start). History keeps this id.
export function getSessionRunId(session: Pick<OccSessionState, 'sessionMeta'>) {
  return getRunId(getSessionId(session), session.sessionMeta.startedAt)
}

// What every command, train-movement patch and simulation claim carries: the
// lesson and run the sender's screen showed at the moment it acted. The server
// refuses it, before any change, when either has moved on.
export type LessonIdentity = {
  lessonKey: string
  runId: string
}

export function getLessonIdentity(session: Pick<OccSessionState, 'scenarioRevision' | 'sessionMeta' | 'trainees'>): LessonIdentity {
  return { lessonKey: getLessonKey(session), runId: getSessionRunId(session) }
}

export function isSameLesson(left: LessonIdentity, right: LessonIdentity) {
  return left.lessonKey === right.lessonKey && left.runId === right.runId
}
