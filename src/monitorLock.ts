import { notDoneLine } from './notDoneLine'
import { getPauseView, RESTART_PAUSED_TEXT } from './session-commands/pauseReason'
import { isTraineeLineMapLost } from './session-commands/simulationOwner'
import { getScreenPresence, occMonitors } from './sessionPresence'
import { trainingModeDetails } from './sessionState'
import { getTrainingScenarioDefinition } from './training-scenarios/definitions'
import type { OccSessionState, RunOutcome } from './types'

// What locks a trainee monitor, and the one line its banner shows: the link
// to the training server lost, the run paused, or the run ended with its
// result. The picture under the lock stays fully readable (the trainer
// reviews over the trainee's screens); only input is blocked.

export type MonitorLockState = {
  kind: 'LINK_LOST' | 'PAUSED' | 'ENDED'
  // The result for an ended run, for the banner's colour.
  result?: RunOutcome['result']
  text: string
}

export { RESTART_PAUSED_TEXT }

// A console exercise, or a page checking its sign-in, waiting for the
// server (it shows nothing of the session until then).
export const CONNECTING_TEXT = 'Connecting to the training server…'
// A trainee monitor waiting for its first copy of the session (its overlay).
export const MONITOR_CONNECTING_TEXT = 'Connecting to training session…'
export const LINK_LOST_TEXT = 'Connection lost. Reconnecting…'
// No event stream reaches this computer: the window asks the server for the
// session every second or two instead (sessionClient.ts).
export const SLOW_LINK_TEXT = 'Slow connection on this computer'

// The slow-connection note, while the window shows the server's session and
// the link is not lost (that says more).
export function getSlowLinkNote(slowLink: boolean, synced: boolean, linkLost: boolean) {
  return slowLink && synced && !linkLost ? SLOW_LINK_TEXT : undefined
}

const RESULT_WORDS: Record<RunOutcome['result'], string> = {
  FAIL: 'Fail',
  PASS: 'Pass',
  STOPPED: 'Stopped',
}

export function getRunResultWord(result: RunOutcome['result']) {
  return RESULT_WORDS[result]
}

// "Lesson ended: Fail. 313 late: 314 held."
export function getLessonEndedText(outcome: RunOutcome) {
  return `Lesson ended: ${RESULT_WORDS[outcome.result]}.${outcome.text ? ` ${outcome.text}.` : ''}`
}

// nowMs: when given, a pause for a lost Line Map says how to get it back
// while it is still closed (the same words as on the trainee's page).
export function getMonitorLockState(
  session: Pick<OccSessionState, 'runLedger' | 'runPause' | 'scenarioMode'> & Partial<Pick<OccSessionState, 'activeScenario' | 'sessionMeta' | 'trainees'>>,
  linkLost: boolean,
  nowMs?: number,
): MonitorLockState | undefined {
  // Without the link nothing the trainee does is saved, whatever the run.
  if (linkLost) {
    return { kind: 'LINK_LOST', text: LINK_LOST_TEXT }
  }

  // The actual cause, as on the trainee's page and the coach (R9, R11).
  const pause = getPauseView(session, nowMs)

  if (pause) {
    return { kind: 'PAUSED', text: pause.trainee }
  }

  const outcome = session.runLedger?.outcome

  if (session.scenarioMode === 'COMPLETE' && outcome) {
    return { kind: 'ENDED', result: outcome.result, text: getLessonEndedText(outcome) }
  }

  return undefined
}

// On the trainee's other monitors while the run goes on without the trainee's
// Line Map: a note only, input stays (Haziq, 11 Dec: no auto-pause).
export function getMonitorLinkNote(
  session: Pick<OccSessionState, 'runLedger' | 'runPause' | 'scenarioMode' | 'sessionMeta' | 'trainees'>,
  monitor: 'ALARMS' | 'LINE_MAP' | 'TIMETABLE',
  linkLost: boolean,
  nowMs: number,
) {
  if (monitor === 'LINE_MAP' || getMonitorLockState(session, linkLost)) {
    return undefined
  }

  return isTraineeLineMapLost(session, nowMs) ? 'Line Map not connected' : undefined
}

// The one overlay on the trainee's three monitors (MonitorLock.tsx): what it
// says for each session state. Monitor 02 (Line Map) has the primary variant,
// with the lesson and the monitors connected; Monitors 01 and 03 the
// secondary one. Every window reads the same server session, so all three
// show the same state. A running lesson has no overlay.

export type MonitorOverlayState = 'CONNECTING' | 'NO_LESSON' | 'READY' | 'PAUSED' | 'LINK_LOST' | 'ENDED'
export type MonitorOverlayVariant = 'primary' | 'secondary'
export type MonitorName = 'ALARMS' | 'LINE_MAP' | 'TIMETABLE'

// Monitor 02 (Line Map) carries the lesson; Monitors 01 and 03 say Standby.
export function getMonitorOverlayVariant(monitor: MonitorName): MonitorOverlayVariant {
  return monitor === 'LINE_MAP' ? 'primary' : 'secondary'
}

export type MonitorOverlayView = {
  // Primary: the monitors connected, as on the trainee's My session list.
  connection?: string
  // Why the lesson is paused, or how it ended.
  detail?: string
  // Primary: the loaded lesson's name. Secondary, before the run: Standby.
  heading?: string
  // Primary: "AM peak · Practice" (the peak only where the lesson has one).
  lessonMeta?: string
  message: string
  // An ended lesson's result: Pass, Fail or Stopped, as the server recorded it.
  result?: string
  state: MonitorOverlayState
}

export const STANDBY_HEADING = 'Standby'
export const NO_LESSON_TEXT = 'Waiting for your trainer to select a lesson'
export const READY_TEXT = 'Waiting for your trainer to start'
export const PAUSED_HEADING_TEXT = 'Lesson paused'
export const ENDED_HEADING_TEXT = 'Lesson ended'
// The trainer's Complete with steps open (trainerCommands.ts).
export const ENDED_BY_TRAINER_TEXT = 'Ended by the trainer.'
// A Pass with nothing left open (trainerCommands.ts, lessonEnd.ts).
export const EVERY_STEP_DONE_TEXT = 'Every step done.'

// The overlay is up in every state but a running lesson with the link.
export function isMonitorOverlayShown(session: Pick<OccSessionState, 'scenarioMode'>, linkLost: boolean) {
  return linkLost || session.scenarioMode !== 'RUNNING'
}

// "Manual train launch" and "AM peak · Practice": the lesson's title without
// its peak, which goes on the line under it with the mode.
export function getOverlayLesson(session: Pick<OccSessionState, 'activeScenario' | 'trainingMode'>) {
  const { incident, title } = session.activeScenario
  const peak = /^(AM|PM) peak$/i.test(incident) ? incident : ''
  const suffix = ` – ${incident}`
  const name = peak && title.endsWith(suffix) ? title.slice(0, -suffix.length) : title

  return { meta: [peak, trainingModeDetails[session.trainingMode].label].filter(Boolean).join(' · '), name }
}

// "All 3 monitors connected", or "2 of 3 monitors connected": the presence
// the trainee's My session list shows.
export function getMonitorsConnectedText(session: OccSessionState, nowMs: number) {
  const online = occMonitors.filter((monitor) => getScreenPresence(session, monitor.role, nowMs) === 'ONLINE').length

  return online === occMonitors.length
    ? `All ${occMonitors.length} monitors connected`
    : `${online} of ${occMonitors.length} monitors connected`
}

// How the lesson ended, in the words the app already has: the Fail line (or
// the wrong command), the trainer's Complete with steps open, or a Pass with
// its missed steps as History gives them.
export function getLessonEndedHow(session: Pick<OccSessionState, 'activeScenario'>, outcome: RunOutcome) {
  if (outcome.result === 'FAIL') {
    return outcome.text ? `${outcome.text}.` : undefined
  }

  if (outcome.result === 'STOPPED') {
    return ENDED_BY_TRAINER_TEXT
  }

  const open = new Set(outcome.openStepIds)
  const missed = getTrainingScenarioDefinition(session.activeScenario.id).tasks
    .filter((task) => open.has(task.id) && task.monitor !== 'IOS')

  return missed.length === 0 ? EVERY_STEP_DONE_TEXT : notDoneLine('Missed', missed)
}

export function getMonitorOverlayView({
  linkLost,
  nowMs,
  session,
  synced,
  unavailable,
  variant,
}: {
  linkLost: boolean
  // For the monitors connected and a lost Line Map's pause; without it, no
  // connection line.
  nowMs?: number
  session: OccSessionState
  // The window has the server's session (false: still connecting).
  synced: boolean
  // The server's reason it has no session for this window.
  unavailable?: string | null
  variant: MonitorOverlayVariant
}): MonitorOverlayView | undefined {
  const standby = variant === 'secondary' ? { heading: STANDBY_HEADING } : {}

  if (!synced) {
    return { ...standby, message: unavailable ?? MONITOR_CONNECTING_TEXT, state: 'CONNECTING' }
  }

  // Without the link nothing the trainee does is saved, whatever the run.
  if (linkLost) {
    return { message: LINK_LOST_TEXT, state: 'LINK_LOST' }
  }

  if (session.scenarioMode === 'RUNNING') {
    return undefined
  }

  const primary = variant === 'primary'
  const lesson = getOverlayLesson(session)
  const lessonLines = primary ? { heading: lesson.name, lessonMeta: lesson.meta } : {}
  const connection = primary && nowMs !== undefined ? { connection: getMonitorsConnectedText(session, nowMs) } : {}

  switch (session.scenarioMode) {
    case 'IDLE':
      return { ...standby, ...connection, message: NO_LESSON_TEXT, state: 'NO_LESSON' }
    case 'READY':
      return { ...standby, ...lessonLines, ...connection, message: READY_TEXT, state: 'READY' }
    case 'PAUSED':
      // The actual cause, as on the trainee's page and the coach (R9, R11).
      return { ...lessonLines, ...connection, detail: getPauseView(session, nowMs)?.trainee, message: PAUSED_HEADING_TEXT, state: 'PAUSED' }
    case 'COMPLETE': {
      // The result the server recorded for the run (as the console and
      // History show it), then how it ended.
      const outcome = session.runLedger?.outcome

      return {
        ...lessonLines,
        ...(outcome ? { detail: getLessonEndedHow(session, outcome), result: getRunResultWord(outcome.result) } : {}),
        message: ENDED_HEADING_TEXT,
        state: 'ENDED',
      }
    }
  }
}
