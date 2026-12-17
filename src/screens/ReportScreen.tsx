import { useState } from 'react'
import type { PublicUser } from '../accounts'
import AppShell from '../components/AppShell'
import PrintHeader from '../components/PrintHeader'
import RunNotes from '../components/RunNotes'
import RunRecord from '../components/RunRecord'
import type { RunRecordPoint, RunRecordStep } from '../components/RunRecord'
import { useDocumentTitle } from '../components/useDocumentTitle'
import { formatDateTime, formatDuration, getRunId, toClockTime } from '../history'
import { formatRunTime } from '../historyClient'
import { getEvidenceWhoLabel } from '../iosEvidenceTrail'
import { discussNotDoneLine, notDoneLine } from '../notDoneLine'
import { getRunOutcomeView } from '../runRecord'
import { clearNotesDraft, listNotesDrafts } from '../runNotesDraft'
import { isWrongAction } from '../scenario'
import { getScenarioTaskPlaceTag } from '../iosScenarioRoles'
import { getSessionId } from '../sessionCode'
import { buildScenarioReport, getFailReason } from '../scenarioReport'
import { buildRunStepTable } from '../stepTable'
import { getActiveTrainingScenarioTargetTrainId, getTrainingScenarioDefinition } from '../trainingScenarios'
import { isDoorFaultLesson } from '../training-scenarios/doorFaultLesson'
import type { AppRoute, OccSessionState } from '../types'

type ReportScreenProps = {
  onNavigate: (route: AppRoute, search?: string) => void
  onSignOut?: () => void
  session: OccSessionState
  // The signed-in trainer, who writes and signs the notes.
  user?: PublicUser | null
}

const modeLabels = {
  ASSESSMENT: 'Assessment',
  PLAYER: 'Player',
  PRACTICE: 'Practice',
}

const formatSeconds = (seconds: number) => formatDuration(Math.round(seconds))

function targetSeconds(duration: string) {
  const [minutes, seconds] = duration.split(':').map(Number)

  return Number.isFinite(minutes) && Number.isFinite(seconds) ? minutes * 60 + seconds : 0
}

// The run now going, or just ended, as one record (RunRecord, the same as a
// run in History): result and reason, the trainer's notes, what to debrief,
// then the steps and every action. Notes belong to the run: a new run gets
// its own; words left unsaved on an earlier run are kept for it (R20).
function ReportScreen({ onNavigate, onSignOut, session, user }: ReportScreenProps) {
  const started = Boolean(session.sessionMeta.startedAt)
  const runId = getRunId(getSessionId(session), session.sessionMeta.startedAt)
  const userId = user?.id ?? 'local'
  // Unsaved notes kept for other runs, read when the run changes.
  const [drafts, setDrafts] = useState(() => ({ list: listNotesDrafts(userId).filter((draft) => draft.runId !== runId), runId }))

  if (drafts.runId !== runId) {
    setDrafts({ list: listNotesDrafts(userId).filter((draft) => draft.runId !== runId), runId })
  }

  useDocumentTitle('Report')

  const scenarioReport = buildScenarioReport(session)
  // No run time before Start (the report's own fallback counts from the
  // session's creation).
  const runSeconds = started ? scenarioReport.durationSeconds : 0
  const score = scenarioReport.scenarioScore
  const definition = getTrainingScenarioDefinition(session.activeScenario.id)
  const metrics = session.assessmentMetrics
  // Sessions from a server older than 1.0.0 have no aid counts: read them as none.
  const aidsUsed = metrics.aidsUsed ?? { locate: 0, showMe: 0 }
  const aidsTotal = aidsUsed.showMe + aidsUsed.locate
  const hasScenario = score.totalTasks > 0
  const isComplete = session.scenarioMode === 'COMPLETE'
  const trainId = getActiveTrainingScenarioTargetTrainId(session)
  const traineeNames = session.trainees.map((trainee) => trainee.name).join(', ')
  const target = targetSeconds(session.activeScenario.duration)
  const stepLabels = new Set(definition.tasks.map((task) => task.label))
  const actions = scenarioReport.timeline.filter((event) => event.result === 'rejected' || !stepLabels.has(event.title))
  const openSteps = score.taskResults.filter((task) => !task.complete && task.mappedTaskId !== 'completeScenario')
  const notDone = notDoneLine(isComplete ? 'Missed' : 'Still open', openSteps)
  const failReason = getFailReason(session, score.result)
  const outcome = getRunOutcomeView({
    completed: isComplete,
    done: score.completedTasks,
    failReason,
    missedLine: notDone,
    result: isComplete ? score.result : started ? 'IN PROGRESS' : 'READY',
    total: score.totalTasks,
  })

  const steps: RunRecordStep[] = score.taskResults.map((task) => ({
    complete: task.complete,
    critical: task.critical,
    id: task.id,
    key: task.id,
    label: task.label,
    monitor: task.monitor,
    place: getScenarioTaskPlaceTag(task.monitor),
    trainId: task.trainId,
  }))
  const stepTable = buildRunStepTable(steps, { result: score.result, scenarioId: session.activeScenario.id })

  // The run as History shows it.
  const runDate = session.sessionMeta.startedAt ?? session.sessionMeta.completedAt
  const facts = [
    runDate ? formatRunTime(runDate) : 'Not started',
    modeLabels[session.trainingMode],
    `${formatSeconds(runSeconds)} of ${session.activeScenario.duration}`,
    session.trainingMode === 'PRACTICE' ? `${aidsTotal} ${aidsTotal === 1 ? 'tip' : 'tips'}` : '',
    trainId ? `Train ${trainId}` : '',
    session.sessionMeta.exercise ? `Exercise ${session.sessionMeta.exercise}` : '',
  ].filter(Boolean)

  // What to debrief: why the run failed first, then mistakes, then what was
  // missed or slow. Only the trainee's refusals.
  const discuss: RunRecordPoint[] = []
  const refusals = new Map<string, number>()

  if (failReason) {
    discuss.push({ text: failReason, tone: 'bad' })
  }

  scenarioReport.timeline
    .filter(isWrongAction)
    .forEach((event) => refusals.set(event.detail || event.title, (refusals.get(event.detail || event.title) ?? 0) + 1))
  refusals.forEach((count, text) => discuss.push({ text: `Refused: ${text}${count > 1 ? ` (×${count})` : ''}`, tone: 'bad' }))

  if (discussNotDoneLine(score.result, notDone)) {
    discuss.push({ text: notDone, tone: isComplete ? 'bad' : 'info' })
  }
  definition.tasks.forEach((task) => {
    const metric = task.mappedTaskId ? metrics.tasks?.[task.mappedTaskId] : undefined

    if (metric?.status === 'LATE') {
      discuss.push({ text: `Slow: ${task.label} took ${formatSeconds(metric.responseSeconds ?? 0)} (target ${formatSeconds(metric.thresholdSeconds)})`, tone: 'warn' })
    }
  })

  // The Train Door Fault's 2 minutes are its result (the fail reason says so).
  if (target > 0 && runSeconds > target && !isDoorFaultLesson(session)) {
    discuss.push({ text: `Over time: ${formatSeconds(runSeconds)} against a ${session.activeScenario.duration} target`, tone: 'warn' })
  }

  if (session.trainingMode === 'PRACTICE' && aidsTotal > 0) {
    discuss.push({ text: `Used tips ${aidsTotal} ${aidsTotal === 1 ? 'time' : 'times'} (Show me ${aidsUsed.showMe} · Locate ${aidsUsed.locate})`, tone: 'info' })
  }

  const discardDraft = (draftRunId: string) => {
    clearNotesDraft(userId, draftRunId)
    setDrafts((current) => ({ ...current, list: current.list.filter((draft) => draft.runId !== draftRunId) }))
  }
  const notice = drafts.list.length > 0 && (
    <div className="run-record-notice" role="status">
      {drafts.list.map((draft) => (
        <p key={draft.runId}>
          <span>Unsaved notes kept for an earlier run{draft.title ? `: ${draft.title}` : ''}.</span>
          <button type="button" onClick={() => onNavigate('/history', `?run=${encodeURIComponent(draft.runId)}`)}>Open</button>
          <button type="button" onClick={() => discardDraft(draft.runId)}>Discard</button>
        </p>
      ))}
    </div>
  )

  return (
    <AppShell
      actions={<button type="button" onClick={() => window.print()}>Print</button>}
      active="console"
      onNavigate={onNavigate}
      onSignOut={onSignOut}
      pageClassName="report-shell"
      title="Report"
      user={user ?? null}
    >
      <PrintHeader />

      {!hasScenario ? (
        <>
          {notice}
          <section className="report-card report-scorecard" aria-labelledby="report-title">
            <div>
              <h2 id="report-title">No run yet</h2>
              <p className="report-copy">Load a scenario from the Trainer Console. Its result appears here.</p>
            </div>
            <button type="button" className="report-hero-action" onClick={() => onNavigate('/ios/modules')}>Open Trainer Console</button>
          </section>
        </>
      ) : (
        <RunRecord
          actions={actions.map((event) => ({
            key: event.id,
            refused: event.result === 'rejected',
            result: event.result === 'rejected' ? `Refused${event.detail ? `: ${event.detail}` : ''}` : 'Done',
            text: event.title,
            time: toClockTime(event.time),
            who: getEvidenceWhoLabel(event),
          }))}
          discuss={discuss}
          discussEmpty={isComplete ? 'Nothing to flag: a clean run.' : 'Nothing to flag so far.'}
          ended={isComplete}
          facts={facts}
          heading={<h2 className="run-record-title" id="report-title">{traineeNames || 'No trainee'} · {session.activeScenario.title}</h2>}
          notes={(
            <RunNotes
              key={runId}
              open={started}
              refreshKey={session.scenarioMode}
              runId={runId}
              title={`${session.activeScenario.title}, ${formatDateTime(runDate)}`}
              userId={userId}
            />
          )}
          notice={notice}
          outcome={outcome}
          stepTable={stepTable}
          steps={steps}
        />
      )}
    </AppShell>
  )
}

export default ReportScreen
