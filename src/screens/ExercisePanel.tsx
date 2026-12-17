import { useEffect, useId, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import ConfirmDialog from '../components/ConfirmDialog'
import type { ConfirmRequest } from '../components/ConfirmDialog'
import SelectField from '../components/SelectField'
import StepTable from '../components/StepTable'
import { nelTimetableOptions } from '../data/nelTimetable'
import type { NelTimetableName } from '../data/nelTimetable'
import type { ExerciseSummary, TraineeAccount } from '../exerciseClient'
import { formatDuration, getRunId, toClockTime } from '../history'
import { CONNECTING_TEXT, SLOW_LINK_TEXT } from '../monitorLock'
import { getRunWindowsKey } from '../runWindows'
import { categoriseScenarioEvidence } from '../iosEvidenceTrail'
import { getScenarioTaskOwner, getScenarioTaskPlaceTag } from '../iosScenarioRoles'
import { openOccMonitors } from '../occMonitors'
import { isWrongAction } from '../scenario'
import { getNotFinishedLine } from '../training-scenarios/notFinished'
import { buildRunStepTable } from '../stepTable'
import { getUatTemplates, scenarioTemplates } from '../scenarioLibrary'
import { isRunActive, NO_TRAINEE_REASON, TRAINER_END_RUN_REASON } from '../session-commands/runGuards'
import type { SessionActor, SessionCommand } from '../session-commands/types'
import { getSessionId } from '../sessionCode'
import { getRunResultWord } from '../monitorLock'
import TrainerPopups from '../components/TrainerPopups'
import { getPauseView } from '../session-commands/pauseReason'
import { isTraineeLineMapLost } from '../session-commands/simulationOwner'
import { isTraineeSignedOut, TRAINEE_SIGNED_OUT_NOTE } from '../session-commands/traineeSignOut'
import { getDoorFaultReleaseWait } from '../training-scenarios/hints'
import { formatSecondsOfDay, serverNowMs } from '../serverTime'
import { getOnlineMonitors, getReconnectingMonitors, occMonitors } from '../sessionPresence'
import { getRunElapsedSeconds } from '../sessionState'
import {
  findTrainingScenarioDefinition,
  getActiveTrainingScenarioTargetTrainId,
  getTrainingScenarioArmNotice,
  getTrainingScenarioDefinition,
  resolveFaultText,
  scoreTrainingScenario,
} from '../trainingScenarios'
import { getCurrentLessonTrainId, getLessonPlan, isLessonScenario } from '../training-scenarios/lessons'
import { LESSON_TIMETABLE } from '../training-scenarios/launchLessonTrains'
import { DOOR_FAULT_AWAY_SECONDS, isDoorFaultLesson } from '../training-scenarios/doorFaultLesson'
import { formatLessonDeadline, getLessonStatus, hasFixedLessonTime } from '../training-scenarios/timedLesson'
import { areTrainingAidsOn } from '../trainingAids'
import type { TrainingMode } from '../types'
import { useOccSession } from '../useOccSession'

type ExercisePanelProps = {
  // Null without a training server: one exercise, kept in this page.
  exercise: ExerciseSummary | null
  exercises: ExerciseSummary[]
  getActor: () => SessionActor
  // Hidden behind another exercise's tab: it keeps following its session.
  hidden?: boolean
  onAssign: (traineeId: string, sessionId: string) => void
  // Whether this exercise is waiting on the trainer (a step to confirm, a run to complete).
  onAttention?: (needsTrainer: boolean) => void
  onClose: (sessionId: string) => void
  onOpenReport: (sessionCode: string) => void
  // Opens a saved run in History (for notes on a stopped run); needs the server.
  onOpenRun?: (runId: string) => void
  onSignedOut: () => void
  token: string | null
  trainees: TraineeAccount[]
}

const trainingModeOptions: Array<{ label: string; value: TrainingMode }> = [
  { label: 'Practice', value: 'PRACTICE' },
  { label: 'Assessment', value: 'ASSESSMENT' },
  { label: 'Player', value: 'PLAYER' },
]
// Player (playback for review) has nothing to play back yet, so it is not
// offered; its code stays for when it returns.
const offeredModeOptions = trainingModeOptions.filter((option) => option.value !== 'PLAYER')
const offeredMode = (mode: TrainingMode): TrainingMode => (mode === 'PLAYER' ? 'PRACTICE' : mode)

// One line under each scenario card: what it trains.
const scenarioBlurbs: Record<string, string> = {
  'door-fault': 'Train door fault at a platform',
  'psd-fault': 'Platform screen door faults',
  'service-disruption': 'Disruption calls and notices',
  'train-launch': 'Timed RT1 launches',
  'train-withdrawal': 'Mainline train back to depot',
  'unscheduled-withdrawal': 'CC-ordered withdrawal at a station',
}

// Small line icons for the scenario cards (24 × 24, stroked).
const scenarioIconPaths: Record<string, string> = {
  'door-fault': 'M5 3h14v18H5zM12 3v18M9 12h1M14 12h1',
  'psd-fault': 'M3 4h18M5 4v16M19 4v16M9 8v12M15 8v12M12 13l-2-2m2 2l2-2',
  'service-disruption': 'M4 12a8 8 0 0 1 14-5.3M20 12a8 8 0 0 1-14 5.3M18 3v4h-4M6 21v-4h4',
  'train-launch': 'M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4M16 17l5-5-5-5M21 12H9',
  'train-withdrawal': 'M15 3h4a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2h-4M10 17l5-5-5-5M15 12H3',
  'unscheduled-withdrawal': 'M12 3l10 18H2zM12 10v5M12 18v.5',
}

function ScenarioIcon({ id }: { id: string }) {
  return (
    <svg aria-hidden="true" className="tc-scenario-icon" fill="none" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.7} viewBox="0 0 24 24">
      <path d={scenarioIconPaths[id] ?? 'M4 12h16M12 4v16'} />
    </svg>
  )
}

// Copies text, also on a LAN page (plain http), where the clipboard API is off.
async function copyText(text: string) {
  try {
    await navigator.clipboard.writeText(text)
  } catch {
    const field = document.createElement('textarea')

    field.value = text
    document.body.append(field)
    field.select()
    document.execCommand('copy')
    field.remove()
  }
}

// The main run button changes in place (Start, then Pause, then Resume...).
// A click this soon after it changed is the same click again (a double click,
// or a held Enter key) and is ignored.
const PRIMARY_CLICK_GUARD_MS = 700

// The lesson's place in its life, as the console shows it (R8). The result
// (Pass, Fail, Stopped) is shown apart from it.
type Lifecycle = 'IDLE' | 'READY' | 'RUNNING' | 'PAUSED' | 'ENDED'

// Confirmations are kept as what was asked, for which lesson; their text and
// whether they still apply are worked out from the session as it is now, so
// one left open cannot act on a later state (R8).
type ConfirmKind = 'complete' | 'load' | 'reset' | 'retry' | 'stop'

// Upcoming steps shown under the current one; the rest fold behind "+N more".
const UPCOMING_SHOWN = 2

// Scenario families the console can arm; fault families pick their SOP variant by incident.
// Only those shown for UAT (src/scenarioLibrary.ts).
const consoleTemplates = getUatTemplates(scenarioTemplates.filter((template) => template.trainingScenarioKind))

// mm:ss, or h:mm:ss once a run passes an hour (a run left open overnight
// would otherwise read 1378:49).
const formatElapsed = formatDuration

function durationSeconds(duration: string) {
  const [minutes, seconds] = duration.split(':').map(Number)

  return Number.isFinite(minutes) && Number.isFinite(seconds) ? minutes * 60 + seconds : 0
}

// A new session offers Train Launch first (the idle scenario's own kind is a door fault).
const DEFAULT_TEMPLATE_ID = 'train-launch'

function getTemplateIdForScenario(scenarioId: string) {
  const definition = getTrainingScenarioDefinition(scenarioId)

  if (definition.id === 'idle' && consoleTemplates.some((template) => template.id === DEFAULT_TEMPLATE_ID)) {
    return DEFAULT_TEMPLATE_ID
  }

  return consoleTemplates.find((template) => template.trainingScenarioKind === definition.kind)?.id ?? consoleTemplates[0].id
}

// One exercise on the Trainer Console, built to read at a glance: who and
// where, the run's numbers, the step the trainee is on, and what just
// happened. Choosing a scenario is a separate "New run" card.
function ExercisePanel({
  exercise,
  exercises,
  getActor,
  hidden = false,
  onAssign,
  onAttention,
  onClose,
  onOpenReport,
  onOpenRun,
  onSignedOut,
  token,
  trainees,
}: ExercisePanelProps) {
  // By code, as the exercise's monitors and report ask for it, so this browser
  // shares one event stream for the exercise (OCC-20).
  const { dispatch: dispatchCommand, linkLost, session, slowLink, synced, unavailable } = useOccSession(getActor, token, onSignedOut, exercise?.code ?? null)
  const [commandProblem, setCommandProblem] = useState('')
  // After Stop: where the run went. (An ended run's result comes from the session.)
  const [endCue, setEndCue] = useState<{ kind: 'stopped'; runId?: string } | null>(null)
  // Say when the server refused a command or could not be reached, rather than
  // leaving the trainer to wonder why nothing happened. The next command
  // clears the warning and any end-of-run cue.
  const dispatch = (command: SessionCommand) => {
    setCommandProblem('')
    setEndCue(null)

    return dispatchCommand(command).then((outcome) => {
      setCommandProblem(outcome.accepted && !outcome.reason ? '' : outcome.reason ?? 'The training server did not accept that.')

      return outcome
    })
  }
  const headingId = useId()
  const number = session.sessionMeta.exercise ?? exercise?.exercise ?? 1
  const activeDefinition = getTrainingScenarioDefinition(session.activeScenario.id)
  const isIdle = activeDefinition.id === 'idle'
  const [templateId, setTemplateId] = useState(() => getTemplateIdForScenario(session.activeScenario.id))
  const template = consoleTemplates.find((item) => item.id === templateId) ?? consoleTemplates[0]
  const [incident, setIncident] = useState(() => (
    isIdle ? template.incidents[0] : session.activeScenario.incident
  ))
  const selectedIncident = template.incidents.includes(incident) ? incident : template.incidents[0]
  const selectedDefinition = findTrainingScenarioDefinition(template.trainingScenarioKind!, selectedIncident)
  const [trainingMode, setTrainingMode] = useState<TrainingMode>(() => offeredMode(session.trainingMode))
  const [timetableName, setTimetableName] = useState<NelTimetableName>(session.timetableName)
  // A timed lesson always runs on its own timetable (the server sets it too).
  const selectedLesson = getLessonPlan(selectedDefinition.id)
  const runTimetableName: NelTimetableName = selectedLesson ? LESSON_TIMETABLE : timetableName
  const [timeTarget, setTimeTarget] = useState('')
  const [traineeChoice, setTraineeChoice] = useState('')
  const [now, setNow] = useState(() => serverNowMs())
  const [setupOpen, setSetupOpen] = useState(false)
  const [showDone, setShowDone] = useState(false)
  const [showAllUpcoming, setShowAllUpcoming] = useState(false)

  const score = scoreTrainingScenario(session)
  const completedTasks = score.taskResults.filter((task) => task.complete).length
  const isComplete = session.scenarioMode === 'COMPLETE'
  const targetTrainId = getActiveTrainingScenarioTargetTrainId(session)
  const startedAt = session.sessionMeta?.startedAt ? Date.parse(session.sessionMeta.startedAt) : undefined
  const isRunning = session.scenarioMode === 'RUNNING'
  const isPaused = session.scenarioMode === 'PAUSED'
  const outcome = isComplete ? session.runLedger?.outcome : undefined
  const lifecycle: Lifecycle = isIdle ? 'IDLE' : isComplete ? 'ENDED' : session.scenarioMode === 'COMPLETE' ? 'ENDED' : session.scenarioMode as Lifecycle
  // Loaded and waiting for the trainer's Start.
  const isReady = session.scenarioMode === 'READY'
  const aidsOn = areTrainingAidsOn(session)
  const onlineMonitors = getOnlineMonitors(session, now)
  // Trainees type this code: never show the placeholder one.
  const sessionCode = synced ? session.sessionMeta.code : '----'
  const [copied, setCopied] = useState(false)
  const copyCode = async () => {
    await copyText(sessionCode)
    setCopied(true)
    window.setTimeout(() => setCopied(false), 2000)
  }
  // The run's guardrails (the server enforces them too; see runGuards.ts).
  const runActive = isRunActive(session)
  const [confirm, setConfirm] = useState<{ key: string; kind: ConfirmKind } | null>(null)
  const closeConfirm = () => setConfirm(null)
  const keptAsNotCompleted = session.trainees.length > 0 ? ' It is kept in History as stopped.' : ''
  const needsTrainee = trainingMode !== 'PLAYER' && session.trainees.length === 0
  const lineMapOpen = onlineMonitors.some((monitor) => monitor.role === 'LINE_MAP')
  // Only the chosen scenario's own fields count (OCC-10): a lesson with its
  // own time has no time target field, and its duration is the definition's.
  const showsTimeTarget = !hasFixedLessonTime(selectedDefinition.id)
  const timeTargetValue = showsTimeTarget ? timeTarget || selectedDefinition.duration : selectedDefinition.duration
  const timeTargetIsValid = !showsTimeTarget || (/^\d{2}:[0-5]\d$/.test(timeTargetValue) && timeTargetValue !== '00:00')
  // Train Door Fault: the clock that grades it, 2 minutes of run time (OCC-09).
  const doorFaultRun = isDoorFaultLesson(session)
  const runTimeLimit = doorFaultRun ? formatElapsed(DOOR_FAULT_AWAY_SECONDS) : session.activeScenario.duration
  // A completed run's time stops at completion.
  const completedAt = isComplete && session.sessionMeta?.completedAt ? Date.parse(session.sessionMeta.completedAt) : undefined
  // Paused time is left out, so the clock stands still while paused.
  const elapsedSeconds = !isIdle && startedAt ? getRunElapsedSeconds(session.sessionMeta, completedAt ?? now, startedAt) : 0
  const elapsed = !isIdle && startedAt ? formatElapsed(elapsedSeconds) : '--:--'
  const overTarget = !isIdle && Boolean(startedAt) && elapsedSeconds > durationSeconds(runTimeLimit)
  // A timed lesson runs on its trains' times, not a time target.
  const lessonStatus = getLessonStatus(session, now)
  // Why the lesson is paused and who acts next (R9-R11), the same reading as
  // the trainee's page, coach and monitor lock.
  const pause = getPauseView(session, now)
  const lineMapLost = isTraineeLineMapLost(session, now)
  const traineeSignedOut = isTraineeSignedOut(session) && (isReady || runActive)
  // Door Fault: the trainee's release the trainer's review waits on (R12).
  const releaseWait = runActive ? getDoorFaultReleaseWait(session) : undefined
  const brief = activeDefinition.armNotice
    ? getTrainingScenarioArmNotice(activeDefinition, session.activeScenario.faultLocation
      ? { ...session.activeScenario.faultLocation, trainId: targetTrainId }
      : undefined)
    : ''
  // Said once (M4): the incident only when the title does not already name it;
  // a timed lesson's train is in its Next figure and its start in Lesson time.
  const runIncident = session.activeScenario.incident
  const titleNamesIncident = activeDefinition.title.toLowerCase().includes(runIncident.toLowerCase())
  const subtitle = [
    titleNamesIncident ? '' : runIncident,
    lessonStatus ? '' : targetTrainId ? `Train ${targetTrainId}` : activeDefinition.noTargetTrain ? 'line-wide' : 'train not chosen yet',
  ].filter(Boolean).join(' · ')
  // "AM peak from 07:00:00. Launch 313..." loses its lead, said by the title and Lesson time.
  const briefLead = `${runIncident} from `
  const briefLeadEnd = brief.indexOf('. ', briefLead.length)
  const shownBrief = titleNamesIncident && lessonStatus && brief.startsWith(briefLead) && briefLeadEnd > 0
    ? brief.slice(briefLeadEnd + 2)
    : brief

  // Steps: the one the trainee is on, a couple ahead, and every step the
  // trainer has to confirm; finished steps fold into a count.
  const isTrainerStep = (task: (typeof score.taskResults)[number]) => getScenarioTaskOwner(task.monitor) === 'Instructor'
  const canConfirm = (task: (typeof score.taskResults)[number]) => (
    !task.complete && isTrainerStep(task) && !(task.runtimeOnly || task.commsMessageIds?.length || task.mappedTaskId)
  )
  const doneSteps = score.taskResults.filter((task) => task.complete)
  const openSteps = score.taskResults.filter((task) => !task.complete)
  // A timed lesson's current step is on the train being launched or withdrawn;
  // the train before finishes its run to SKG NB or the depot by itself.
  const lessonTrainId = isLessonScenario(session) ? getCurrentLessonTrainId(session) : undefined
  const currentStep = isComplete ? undefined : openSteps.find((task) => task.trainId === lessonTrainId) ?? openSteps[0]
  const upcoming = openSteps.filter((task) => task !== currentStep)
  // Once ended the list folds to two counts (M2); the Report has the detail.
  const upcomingShown = showAllUpcoming
    ? upcoming
    : isComplete ? [] : upcoming.filter((task, index) => index < UPCOMING_SHOWN || canConfirm(task))
  const hiddenUpcoming = upcoming.length - upcomingShown.length
  // A lesson with several trains: one table, a row per SOP step and a column
  // per train, always in full (13 or 15 rows) so it has no folds; a Fail
  // marks the step it ended on.
  const stepTable = buildRunStepTable(score.taskResults, { result: score.result, scenarioId: activeDefinition.id })
  const waitingOnTrainer = !isIdle && !isComplete && (
    isReady
    || openSteps.some(canConfirm)
    || (openSteps.length > 0 && openSteps.every((task) => task.mappedTaskId === 'completeScenario'))
  )

  // One line per thing that happened. Step-completion records repeat the action
  // that completed the step (the steps already show it), so they are left out.
  const stepLabels = new Set(activeDefinition.tasks.map((task) => task.label))
  const traineeNames = new Set(session.trainees.map((trainee) => trainee.name))
  // The trainee's refusals show as Refused, the same ones the Wrong count
  // counts; the trainer's own refusals were shown to them when they happened.
  const activity = categoriseScenarioEvidence(session.evidenceLog)
    .filter((evidence) => (evidence.result === 'rejected' ? isWrongAction(evidence) : evidence.category !== 'trainer'))
    .filter((evidence) => evidence.result === 'rejected' || !stepLabels.has(evidence.action))
    .slice(0, 14)
  // "Train selected" names the train.
  const activityLabel = (item: (typeof activity)[number]) => {
    if (item.action !== 'Train selected') {
      return item.action
    }

    const trainId = /\bTrain (\w+)/.exec(item.detail)?.[1] ?? targetTrainId

    return trainId ? `Train ${trainId} selected` : item.action
  }
  const otherExercise = exercises.find((item) => item.id !== exercise?.id)
  // One trainee per exercise: Assign hides once one is in, and a move needs
  // the other exercise to be free.
  const exerciseFull = session.trainees.length > 0
  const otherExerciseFree = otherExercise?.trainees.length === 0
  const missingMonitors = occMonitors.filter((monitor) => !onlineMonitors.some((online) => online.role === monitor.role))
  // A trainee is in one exercise at a time: assigning one from the other
  // exercise moves them, so the list says where they are and lists them last.
  const exerciseOf = (traineeId: string) => exercises.find((item) => item.id !== exercise?.id && item.trainees.some((joined) => joined.id === traineeId))
  const assignable = trainees
    .filter((trainee) => !session.trainees.some((joined) => joined.email === trainee.id))
    .map((trainee) => ({ ...trainee, elsewhere: exerciseOf(trainee.id)?.exercise }))
    .sort((left, right) => Number(Boolean(left.elsewhere)) - Number(Boolean(right.elsewhere)))
  const assignId = assignable.some((trainee) => trainee.id === traineeChoice) ? traineeChoice : assignable[0]?.id ?? ''
  const assignMoves = Boolean(assignable.find((trainee) => trainee.id === assignId)?.elsewhere)
  const assignFromActiveRun = assignMoves && isRunActive(exerciseOf(assignId) ?? { scenarioMode: 'IDLE' })

  useEffect(() => {
    // Ticks the run timer each second, and monitor presence every few seconds
    // when idle. Paused, each second too: whether the trainee's Line Map is
    // there (and Resume can go on) changes with time, not only with new snapshots.
    const timer = window.setInterval(() => setNow(serverNowMs()), isRunning || isPaused ? 1000 : 5000)

    return () => window.clearInterval(timer)
  }, [isPaused, isRunning])

  useEffect(() => {
    onAttention?.(waitingOnTrainer)
  }, [onAttention, waitingOnTrainer])

  const loadScenario = () => {
    setSetupOpen(false)
    setShowDone(false)
    setShowAllUpcoming(false)
    void dispatch({
      duration: timeTargetValue,
      incident: selectedDefinition.incident,
      kind: selectedDefinition.kind,
      timetableName: runTimetableName,
      trainingMode,
      type: 'LOAD_SCENARIO',
    })
  }

  // One run command at a time: the run buttons wait for the server's answer,
  // so a second click cannot send a second Start, Stop or Retry (R8).
  const [pending, setPending] = useState(false)
  // Without the server nothing can go through: the run buttons wait.
  const busy = pending || linkLost
  const runCommand = (command: SessionCommand) => {
    if (pending) {
      return Promise.resolve(undefined)
    }

    setPending(true)

    return dispatch(command).finally(() => setPending(false))
  }

  const startRun = () => void runCommand({ type: 'START_SCENARIO' })
  const setScenarioRuntimeState = (state: 'PAUSE' | 'RESUME' | 'COMPLETE') => void runCommand({ state, type: 'SET_SCENARIO_STATE' })

  // Retry: the same lesson (same AM/PM and format) loaded again, nothing
  // moving; the trainer presses Start. A failed run stays in History.
  const retryRun = () => {
    setShowDone(false)
    setShowAllUpcoming(false)
    void runCommand({
      duration: session.activeScenario.duration,
      ...(session.activeScenario.faultLocation && targetTrainId ? { faultLocation: { ...session.activeScenario.faultLocation, trainId: targetTrainId } } : {}),
      incident: session.activeScenario.incident,
      kind: activeDefinition.kind,
      timetableName: session.timetableName,
      trainingMode: session.trainingMode,
      type: 'LOAD_SCENARIO',
    })
  }
  // Retry after a Fail, or during a Practice run; it needs the trainee.
  const canRetry = session.trainees.length > 0 && (
    (lifecycle === 'ENDED' && outcome?.result === 'FAIL') || (session.trainingMode === 'PRACTICE' && runActive)
  )

  // Stop: a run with a trainee is kept in History as not completed.
  const stopRun = () => {
    const kept = runActive && session.trainees.length > 0
    const runId = getRunId(getSessionId(session), session.sessionMeta.startedAt)

    void runCommand({ type: 'RESET_SCENARIO' }).then((outcome) => {
      if (kept && outcome?.accepted) {
        setEndCue({ kind: 'stopped', runId })
      }
    })
  }

  // Complete ends the run; with steps open it asks first (they are recorded
  // Not done and the result is Stopped).
  const completeRun = () => {
    if (getNotFinishedLine(session)) {
      askConfirm('complete')
      return
    }

    setScenarioRuntimeState('COMPLETE')
  }

  // A confirmation is for the lesson it was asked about: a new lesson (Load,
  // Retry, Stop, Reset, another trainee) closes it, and so does a change that
  // makes it no longer apply (the run ended by itself while Stop was open).
  const runWindowsKey = getRunWindowsKey(session)
  const askConfirm = (kind: ConfirmKind) => setConfirm({ key: runWindowsKey, kind })
  const confirmRequest = ((): ConfirmRequest | null => {
    if (!confirm || confirm.key !== runWindowsKey || hidden) {
      return null
    }

    switch (confirm.kind) {
      case 'complete':
        return runActive
          ? {
              confirmLabel: 'End lesson',
              onConfirm: () => setScenarioRuntimeState('COMPLETE'),
              text: getNotFinishedLine(session) || 'Every step is done.',
              title: 'End the lesson now?',
            }
          : null
      case 'stop':
        return runActive
          ? { confirmLabel: 'Stop run', onConfirm: stopRun, text: `The run ends now.${keptAsNotCompleted}`, title: 'Stop the run?' }
          : null
      case 'retry':
        return canRetry && runActive
          ? {
              confirmLabel: 'Retry',
              onConfirm: retryRun,
              text: `The run ends now and the lesson loads again.${keptAsNotCompleted}`,
              title: 'Retry the lesson?',
            }
          : null
      case 'load':
        return setupOpen || isIdle
          ? {
              confirmLabel: 'Start new run',
              onConfirm: loadScenario,
              text: runActive ? `The current run ends.${keptAsNotCompleted}` : 'The lesson loads now.',
              title: 'Start a new run?',
            }
          : null
      case 'reset':
        return {
          confirmLabel: 'Reset session',
          onConfirm: () => void dispatch({ timetableName: session.timetableName, trainingMode: session.trainingMode, type: 'RESET_SESSION' }),
          text: `${runActive ? `The current run ends.${keptAsNotCompleted} ` : ''}The exercise gets a new code. The trainee stays joined.`,
          title: 'Reset the whole session?',
        }
    }
  })()

  // Drop a confirmation that no longer applies, so it cannot come back.
  if (confirm && !confirmRequest) {
    setConfirm(null)
  }

  // The one main action for each state (R8): Start when ready, Pause while
  // running, Resume when it can go on, Open Report once ended. While running,
  // a lesson whose only open step is the trainer's own Complete puts Complete first.
  const onlyCompleteLeft = runActive && openSteps.length > 0 && openSteps.every((task) => task.mappedTaskId === 'completeScenario') && !releaseWait
  const primary = ((): { disabled?: boolean; key: string; label: string; onClick: () => void; title?: string } | null => {
    switch (lifecycle) {
      case 'READY':
        return { key: 'start', label: 'Start', onClick: startRun }
      case 'RUNNING':
        return onlyCompleteLeft
          ? { key: 'complete', label: 'Complete', onClick: completeRun }
          : { key: 'pause', label: 'Pause', onClick: () => setScenarioRuntimeState('PAUSE') }
      case 'PAUSED':
        return {
          disabled: pause ? !pause.canResume : false,
          key: 'resume',
          label: 'Resume',
          onClick: () => setScenarioRuntimeState('RESUME'),
          title: pause && !pause.canResume ? pause.trainer : undefined,
        }
      case 'ENDED':
        return { key: 'report', label: 'Open Report', onClick: () => onOpenReport(sessionCode) }
      default:
        return null
    }
  })()
  // The last press of the main button. A second press within the guard that
  // lands on the button it turned into (Start became Pause) is the same click
  // again, a double click or a held Enter key, and is dropped (R8).
  const lastPress = useRef<{ key: string; time: number } | null>(null)

  const pressPrimary = (event: { timeStamp: number }) => {
    if (!primary) {
      return
    }

    const last = lastPress.current

    if (last && last.key !== primary.key && event.timeStamp - last.time < PRIMARY_CLICK_GUARD_MS) {
      return
    }

    lastPress.current = { key: primary.key, time: event.timeStamp }
    primary.onClick()
  }

  const confirmTask = (taskId: string, label: string) => {
    void dispatch({ label, taskId, type: 'CONFIRM_TASK' })
  }

  // The lines over the run, most pressing first. Each says what happened and,
  // where someone must act, who and how (R9, R10).
  const notices: Array<{ body: ReactNode; className?: string; id: string; tone: 'info' | 'success' | 'warning' }> = []

  if (commandProblem) {
    notices.push({ body: commandProblem, id: 'problem', tone: 'warning' })
  }

  if (linkLost) {
    notices.push({ body: 'Connection to the training server lost. Reconnecting…', id: 'link', tone: 'warning' })
  } else if (slowLink) {
    notices.push({ body: SLOW_LINK_TEXT, id: 'slow-link', tone: 'info' })
  }

  if (endCue && !commandProblem) {
    notices.push({
      body: (
        <>
          <strong>Stopped</strong>
          <span>Saved to History</span>
          {endCue.runId && onOpenRun && (
            <button type="button" onClick={() => onOpenRun(endCue.runId!)}>Add notes</button>
          )}
        </>
      ),
      className: 'tc-end-cue',
      id: 'stopped',
      tone: 'success',
    })
  }

  if (pause?.trainer) {
    notices.push({ body: pause.trainer, id: `pause-${pause.cause.toLowerCase()}`, tone: pause.actor === 'TRAINER' ? 'info' : 'warning' })
  } else if (traineeSignedOut) {
    notices.push({ body: TRAINEE_SIGNED_OUT_NOTE, id: 'signed-out', tone: 'warning' })
  } else if (lineMapLost && lifecycle === 'RUNNING') {
    notices.push({ body: <>Line Map lost. Ask the trainee to click <strong>Open my monitors</strong>.</>, id: 'line-map', tone: 'warning' })
  }

  const renderStep = (task: (typeof score.taskResults)[number], isNow = false) => (
    <li className={`${task.complete ? 'is-done' : ''} ${isNow ? 'is-next' : ''}`} key={task.id}>
      <i aria-hidden="true">{task.complete ? '✓' : isNow ? '▶' : ''}</i>
      <strong>
        {isNow && <small className="tc-now-label">Now</small>}
        {task.label}
        {task.critical && <b title="Critical SOP step"> ★</b>}
        {/* Door Fault: the trainer's review waits on the trainee's release (R12). */}
        {releaseWait && task.mappedTaskId === 'completeScenario' && !task.complete && (
          <small className="tc-step-wait">Waiting on trainee: {releaseWait.label}</small>
        )}
      </strong>
      <small
        className={`trainer-console-task-tag ${isTrainerStep(task) ? 'is-trainer' : ''}`}
        title={isTrainerStep(task)
          ? task.mappedTaskId === 'completeScenario'
            ? doorFaultRun ? 'The lesson ends when the train is released' : 'Click Complete when the trainee is done'
            : 'Click Confirm when the trainee has done it'
          : task.monitor}
      >
        {isTrainerStep(task) ? 'Trainer' : getScenarioTaskPlaceTag(task.monitor)}
      </small>
      {canConfirm(task) && (
        <button type="button" onClick={() => confirmTask(task.id, task.label)}>Confirm</button>
      )}
    </li>
  )

  // Until the server's session is here the panel says so: nothing from the
  // placeholder (no trainee, no monitors, Load unavailable) is shown or sent.
  if (!synced) {
    return (
      <section className="trainer-exercise" aria-labelledby={headingId} hidden={hidden}>
        <h2 className="tc-sr-only" id={headingId}>Exercise {number}</h2>
        <header className="tc-exercise-bar">
          <p className="tc-muted" role="status">{unavailable ?? CONNECTING_TEXT}</p>
        </header>
      </section>
    )
  }

  return (
    <section className="trainer-exercise" aria-labelledby={headingId} hidden={hidden}>
      <h2 className="tc-sr-only" id={headingId}>Exercise {number}</h2>

      <header className="tc-exercise-bar">
        <dl className="tc-facts" aria-label="Session">
          <div>
            <dt>Trainee</dt>
            <dd>
              {session.trainees.length > 0 ? session.trainees.map((trainee) => (
                <span className="trainer-exercise-trainee" key={trainee.email}>
                  <span className="trainer-exercise-trainee-name">{trainee.name}</span>
                  <span className="trainer-exercise-trainee-actions">
                    {otherExercise && otherExerciseFree && exercise && (
                      <button
                        type="button"
                        className="is-quiet"
                        disabled={runActive}
                        onClick={() => onAssign(trainee.email, otherExercise.id)}
                        title={runActive ? TRAINER_END_RUN_REASON : undefined}
                      >
                        Move to Exercise {otherExercise.exercise}
                      </button>
                    )}
                    <button
                      type="button"
                      className="is-quiet"
                      disabled={runActive}
                      onClick={() => void dispatch({ traineeId: trainee.email, type: 'TRAINEE_LEAVE' })}
                      title={runActive ? TRAINER_END_RUN_REASON : undefined}
                    >
                      Remove
                    </button>
                  </span>
                </span>
              )) : <span className="tc-muted">Waiting for a trainee</span>}
            </dd>
          </div>
          <div>
            <dt>Code</dt>
            <dd className="tc-code">
              <span className="trainer-console-code">{sessionCode}</span>
              <button type="button" className="tc-copy" aria-label="Copy session code" onClick={() => void copyCode()}>
                {copied ? '✓ Copied' : 'Copy'}
              </button>
            </dd>
          </div>
          <div>
            <dt>Monitors</dt>
            <dd
              className={onlineMonitors.length === occMonitors.length ? 'is-ok' : 'is-warn'}
              title={missingMonitors.length > 0 ? `Not open: ${missingMonitors.map((monitor) => monitor.label).join(', ')}` : undefined}
            >
              {onlineMonitors.length}/{occMonitors.length}
              {/* A late heartbeat is not a closed window (OCC-08). */}
              {missingMonitors.length > 0 && missingMonitors.length < occMonitors.length && (() => {
                const reconnecting = getReconnectingMonitors(session, now)
                const closed = missingMonitors.filter((monitor) => !reconnecting.includes(monitor))

                return (
                  <small className="tc-missing">
                    {[
                      closed.length > 0 ? `no ${closed.map((monitor) => monitor.label).join(', ')}` : '',
                      reconnecting.length > 0 ? `${reconnecting.map((monitor) => monitor.label).join(', ')} reconnecting` : '',
                    ].filter(Boolean).join(' · ')}
                  </small>
                )
              })()}
            </dd>
          </div>
        </dl>
        <nav aria-label={`Exercise ${number} tools`}>
          {exercise && !exerciseFull && assignable.length > 0 && (
            <span className="trainer-exercise-assign">
              <SelectField
                ariaLabel={`Trainee for Exercise ${number}`}
                value={assignId}
                options={assignable.map((trainee) => ({
                  label: trainee.elsewhere ? `${trainee.name} (in Exercise ${trainee.elsewhere})` : trainee.name,
                  value: trainee.id,
                }))}
                onChange={setTraineeChoice}
              />
              <button
                type="button"
                disabled={!assignId || assignFromActiveRun}
                onClick={() => onAssign(assignId, exercise.id)}
                title={assignFromActiveRun ? `Their run in Exercise ${exerciseOf(assignId)?.exercise} is still going. ${TRAINER_END_RUN_REASON}` : undefined}
              >
                {assignMoves ? 'Move here' : 'Assign'}
              </button>
            </span>
          )}
          <button type="button" onClick={() => setCommandProblem(openOccMonitors({ code: sessionCode, number }))}>Open monitors</button>
          <button type="button" onClick={() => onOpenReport(sessionCode)}>Report</button>
          {exercise && number > 1 && (
            <button type="button" className="is-quiet" onClick={() => onClose(exercise.id)}>Close exercise</button>
          )}
        </nav>
      </header>

      <TrainerPopups session={session} />
      {notices.map((notice) => (
        <p
          className={`trainer-console-notice is-${notice.tone}${notice.className ? ` ${notice.className}` : ''}`}
          data-notice={notice.id}
          data-result={notice.id === 'stopped' ? 'NOT_COMPLETED' : undefined}
          key={notice.id}
          role={notice.tone === 'warning' ? 'alert' : 'status'}
        >
          {notice.body}
        </p>
      ))}

      <section className={`tc-run trainer-console-status is-${lifecycle.toLowerCase()}${lessonStatus && !isIdle ? ' has-lesson' : ''}`} aria-label="Scenario status">
        <div className="trainer-console-status-title">
          <span className="trainer-console-chip tc-state-chip" title="Lesson state">{lifecycle}</span>
          {outcome && (
            <span className={`trainer-console-chip tc-result-chip is-${outcome.result.toLowerCase()}`} title="Result">
              {getRunResultWord(outcome.result).toUpperCase()}
            </span>
          )}
          {!isIdle && (
            <span className={`trainer-console-chip tc-mode-chip is-${session.trainingMode.toLowerCase()}`} title="Training mode">
              {session.trainingMode}
            </span>
          )}
          <div>
            <strong>{isIdle ? 'No scenario running' : activeDefinition.title}</strong>
            {(isIdle || subtitle) && <small>{isIdle ? 'Choose a scenario below.' : subtitle}</small>}
            {outcome ? (
              // The result's reason, said once (the chip gives the result).
              <small className="tc-end-cue" data-result={outcome.result}>
                {outcome.text ? `${outcome.text}. ` : ''}Saved to History.
              </small>
            ) : shownBrief && <small className="tc-brief">{shownBrief}</small>}
          </div>
        </div>
        {!isIdle && (
          <dl className="trainer-console-figures">
            {lessonStatus ? (
              <>
                <div><dt>Lesson time</dt><dd>{formatSecondsOfDay(lessonStatus.lessonSeconds)}</dd></div>
                <div><dt>Next</dt><dd>{lessonStatus.next ? formatLessonDeadline(lessonStatus.next) : '--'}</dd></div>
              </>
            ) : (
              <div>
                <dt>{doorFaultRun ? 'Release' : 'Time'}</dt>
                <dd
                  className={overTarget ? 'is-over' : undefined}
                  title={doorFaultRun ? 'Train away within 2 minutes. Pauses do not count.' : overTarget ? 'Past the time target' : undefined}
                >
                  {elapsed}<em> / {runTimeLimit}</em>
                </dd>
              </div>
            )}
            <div><dt>Steps</dt><dd>{completedTasks}<em> / {score.totalTasks}</em></dd></div>
          </dl>
        )}
        {!isIdle && (
          <div className="trainer-console-controls">
            {primary && (
              <button
                aria-describedby={primary.title ? `${headingId}-why` : undefined}
                className="is-primary"
                data-action={primary.key}
                disabled={busy || primary.disabled}
                onClick={pressPrimary}
                title={primary.title}
                type="button"
              >
                {primary.label}
              </button>
            )}
            {primary?.title && <span className="tc-sr-only" id={`${headingId}-why`}>{primary.title}</span>}
            {/* Secondary actions, quiet, and only where they apply. */}
            {runActive && primary?.key !== 'pause' && lifecycle === 'RUNNING' && (
              <button className="is-quiet" disabled={busy} onClick={() => setScenarioRuntimeState('PAUSE')} type="button">Pause</button>
            )}
            {runActive && primary?.key !== 'complete' && (
              <button className="is-quiet" disabled={busy} onClick={completeRun} type="button">Complete</button>
            )}
            {canRetry && (
              <button className="is-quiet" disabled={busy} onClick={() => (runActive ? askConfirm('retry') : retryRun())} type="button">Retry</button>
            )}
            {runActive && (
              <button className="is-quiet" disabled={busy} onClick={() => askConfirm('stop')} type="button">Stop</button>
            )}
            <button aria-expanded={setupOpen} className="is-quiet" onClick={() => setSetupOpen((open) => !open)} type="button">New lesson</button>
            {lifecycle !== 'ENDED' && (
              <button
                aria-pressed={aidsOn}
                className="trainer-console-aids is-quiet"
                disabled={session.trainingMode !== 'PRACTICE'}
                onClick={() => void dispatch({ enabled: !session.trainingAids, type: 'SET_TRAINING_AIDS' })}
                title={session.trainingMode === 'PRACTICE'
                  ? 'Tips on the trainee monitors (Practice only)'
                  : 'Tips are always off outside Practice'}
                type="button"
              >
                Tips {aidsOn ? 'on' : 'off'}
              </button>
            )}
          </div>
        )}
        {!isIdle && (
          <div className="trainer-console-progress" aria-hidden="true">
            <span style={{ width: `${score.totalTasks ? (completedTasks / score.totalTasks) * 100 : 0}%` }} />
          </div>
        )}
      </section>

      {(isIdle || setupOpen) && (
        <section className="trainer-console-panel tc-setup trainer-console-scenarios" aria-labelledby={`${headingId}-scenario`}>
          <div className="trainer-console-panel-head">
            <h2 id={`${headingId}-scenario`}>{isIdle ? 'Choose a scenario' : 'New run'}</h2>
            {!isIdle && <button type="button" className="trainer-console-picker-toggle" onClick={() => setSetupOpen(false)}>Cancel</button>}
          </div>
          <div className="trainer-console-scenario-list" role="radiogroup" aria-label="Scenario">
            {consoleTemplates.map((item) => (
              <button
                aria-checked={item.id === template.id}
                className={item.id === template.id ? 'is-selected' : undefined}
                key={item.id}
                onClick={() => {
                  setTemplateId(item.id)
                  setTimeTarget('')
                }}
                role="radio"
                type="button"
              >
                <ScenarioIcon id={item.id} />
                <span className="tc-scenario-text">
                  <strong>{item.title}</strong>
                  <small>
                    {scenarioBlurbs[item.id] ?? item.target}
                    {item.incidents.length > 1 && ` · ${item.incidents.length} incidents`}
                  </small>
                </span>
              </button>
            ))}
          </div>
          <div className="tc-setup-fields">
            {template.incidents.length > 1 && (
              <label className="trainer-console-field">
                <span>Incident</span>
                <SelectField
                  ariaLabel="Incident"
                  value={selectedIncident}
                  options={template.incidents.map((value) => ({ label: value, value }))}
                  onChange={(value) => {
                    setIncident(value)
                    setTimeTarget('')
                  }}
                />
              </label>
            )}
            <div className="trainer-console-field">
              <span>Mode</span>
              <div className="segmented is-inline" role="radiogroup" aria-label="Training mode">
                {offeredModeOptions.map((option) => (
                  <button
                    aria-checked={trainingMode === option.value}
                    className={trainingMode === option.value ? 'is-active' : undefined}
                    key={option.value}
                    onClick={() => setTrainingMode(option.value)}
                    role="radio"
                    type="button"
                  >
                    {option.label}
                  </button>
                ))}
              </div>
            </div>
            {showsTimeTarget && (
            <label className="trainer-console-field">
              <span>Time target</span>
              <input
                aria-invalid={!timeTargetIsValid}
                className="trainer-console-input"
                onChange={(event) => setTimeTarget(event.target.value)}
                placeholder="mm:ss"
                value={timeTargetValue}
              />
            </label>
            )}
            {selectedLesson ? (
              // A timed lesson's trains and times are this timetable's: shown
              // as plain text, not as a box that looks editable (M3).
              <div className="trainer-console-field">
                <span>Timetable</span>
                <strong className="trainer-console-value">
                  {nelTimetableOptions.find((option) => option.value === LESSON_TIMETABLE)?.label ?? LESSON_TIMETABLE}
                </strong>
              </div>
            ) : (
              <label className="trainer-console-field">
                <span>Timetable</span>
                <SelectField
                  ariaLabel="Timetable"
                  value={timetableName}
                  options={nelTimetableOptions.map((option) => ({ label: option.label, value: option.value }))}
                  onChange={setTimetableName}
                />
              </label>
            )}
          </div>
          <p className="trainer-console-objective">{resolveFaultText(selectedDefinition.objective)}</p>
          <div className="tc-setup-actions">
            <button
              type="button"
              className="trainer-console-load"
              disabled={!timeTargetIsValid || needsTrainee}
              onClick={() => (runActive ? askConfirm('load') : loadScenario())}
            >
              Load scenario
            </button>
            {needsTrainee ? (
              <small className="trainer-console-hint is-blocking">{NO_TRAINEE_REASON}</small>
            ) : trainingMode !== 'PLAYER' && onlineMonitors.length < occMonitors.length && (
              <small className="trainer-console-hint">
                {onlineMonitors.length} of {occMonitors.length} monitors open{lineMapOpen ? '.' : ': the Line Map must be open for trains to run.'}
              </small>
            )}
            {runTimetableName !== session.timetableName && (
              <small className="trainer-console-hint">Changing timetable resets all trains.</small>
            )}
            <button
              type="button"
              className="trainer-console-reset"
              onClick={() => askConfirm('reset')}
            >
              Reset whole session
            </button>
          </div>
        </section>
      )}

      {!isIdle && (
        <div className="tc-run-grid">
          <section className="trainer-console-panel trainer-console-checklist" aria-labelledby={`${headingId}-checklist`}>
            {/* The step count is in the run's figures above (M4). */}
            <div className="trainer-console-panel-head">
              <h2 id={`${headingId}-checklist`}>Steps</h2>
            </div>
            {stepTable ? (
              <>
                <StepTable nowTaskId={currentStep?.id} table={stepTable} variant="console" />
                {stepTable.others.length > 0 && (
                  <ol className="trainer-console-tasks">
                    {stepTable.others.map((task) => renderStep(task, task === currentStep))}
                  </ol>
                )}
              </>
            ) : (
              <>
                {doneSteps.length > 0 && (
                  <button type="button" className="tc-fold" aria-expanded={showDone} onClick={() => setShowDone((show) => !show)}>
                    ✓ {doneSteps.length} {doneSteps.length === 1 ? 'step' : 'steps'} done
                  </button>
                )}
                <ol className="trainer-console-tasks">
                  {showDone && doneSteps.map((task) => renderStep(task))}
                  {currentStep && renderStep(currentStep, true)}
                  {upcomingShown.map((task) => renderStep(task))}
                </ol>
                {hiddenUpcoming > 0 && (
                  isComplete ? (
                    <button type="button" className="tc-fold" aria-expanded={false} onClick={() => setShowAllUpcoming(true)}>
                      {hiddenUpcoming} not done
                    </button>
                  ) : (
                    <button type="button" className="tc-fold" onClick={() => setShowAllUpcoming(true)}>+{hiddenUpcoming} more</button>
                  )
                )}
                {isComplete && showAllUpcoming && upcoming.length > 0 && (
                  <button type="button" className="tc-fold" aria-expanded onClick={() => setShowAllUpcoming(false)}>Hide not done</button>
                )}
              </>
            )}
          </section>

          <section className="trainer-console-panel trainer-console-activity" aria-labelledby={`${headingId}-activity`}>
            <div className="trainer-console-panel-head">
              <h2 id={`${headingId}-activity`}>Live</h2>
            </div>
            {activity.length > 0 ? (
              <ul className="trainer-console-feed">
                {activity.map((item) => (
                  <li className={`is-${item.result}`} key={item.id} title={item.detail || undefined}>
                    <time>{toClockTime(item.time)}</time>
                    <div>
                      {item.result === 'rejected'
                        ? <strong><em className="trainer-console-feed-tag">Refused</em>{item.detail || item.action}</strong>
                        : <strong>{activityLabel(item)}</strong>}
                      {item.actor && !traineeNames.has(item.actor) && <small>{item.actor}</small>}
                    </div>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="tc-muted">The trainee's actions appear here.</p>
            )}
          </section>
        </div>
      )}

      {confirmRequest && <ConfirmDialog onCancel={closeConfirm} request={confirmRequest} />}
    </section>
  )
}

export default ExercisePanel
