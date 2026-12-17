import type { OccSessionState } from '../types'

// A launch lesson's progress, read from the lesson time each train stopped at
// SKG NB (the ledger's lessonStops). A train not stopped by its Fail line ends
// the lesson (timedLesson.ts); the third train stopped ends it with Pass.

// Why a launch train that was not at SKG NB in time fails the lesson:
// "313 late: 314 held".
export function getHeldLaunchText(trainId: string, deadlineTrainId: string) {
  return `${trainId} late: ${deadlineTrainId} held`
}

// The lesson time a launch train stopped at SKG NB (the first record stands).
export function recordLessonStop(session: OccSessionState, trainId: string, seconds: number): OccSessionState {
  const stops = session.runLedger.lessonStops ?? {}

  return stops[trainId] === undefined
    ? { ...session, runLedger: { ...session.runLedger, lessonStops: { ...stops, [trainId]: seconds } } }
    : session
}

export function hasLaunchTrainStopped(session: Pick<OccSessionState, 'runLedger'>, trainId: string) {
  return session.runLedger?.lessonStops?.[trainId] !== undefined
}
