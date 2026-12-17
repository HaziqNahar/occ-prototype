import { serverNowMs } from './serverTime'
import {
  getScenarioAssessmentRows,
  getScenarioAssessmentSummary,
  type ScenarioAssessmentRow,
} from './iosScenarioAssessment'
import {
  categoriseScenarioEvidence,
  groupScenarioEvidenceByCategory,
  type CategorisedScenarioEvidence,
} from './iosEvidenceTrail'
import {
  getActiveTrainingScenarioTargetTrainId,
  getTrainingScenarioDefinition,
  scoreTrainingScenario,
} from './trainingScenarios'
import { formatDuration } from './history'
import { getRunElapsedSeconds } from './sessionState'
import type { OccSessionState } from './types'
import { LESSON_TIMING_SOURCE } from './training-scenarios/launchLessonTrains'

// Why a lesson failed, as the Report's first "To discuss" line; the saved run
// keeps it for History. The reason is in the run's outcome; a lesson writes it
// under LESSON_TIMING_SOURCE too.
export function getFailReason(session: OccSessionState, result: string) {
  if (session.scenarioMode !== 'COMPLETE' || result !== 'FAIL') {
    return undefined
  }

  return session.runLedger.outcome?.text
    ?? session.evidenceLog.find((evidence) => evidence.source === LESSON_TIMING_SOURCE)?.action
}

type ScenarioReportTimelineEntry = {
  // Who did it, when the server recorded a person.
  actor?: string
  actorRole?: CategorisedScenarioEvidence['actorRole']
  categoryLabel: string
  detail: string
  id: string
  result: CategorisedScenarioEvidence['result']
  source: string
  time: string
  title: string
}

function parseTime(value: string | undefined) {
  if (!value) {
    return undefined
  }

  const time = Date.parse(value)
  return Number.isFinite(time) ? time : undefined
}

function getScenarioDurationSeconds(session: OccSessionState) {
  const startedAt = parseTime(session.assessmentMetrics.startedAt)
    ?? parseTime(session.sessionMeta.startedAt)
    ?? parseTime(session.sessionMeta.createdAt)
  const completedAt = parseTime(session.assessmentMetrics.completedAt)
    ?? parseTime(session.sessionMeta.completedAt)
  const fallbackEnd = Number.isFinite(session.updatedAt) ? session.updatedAt : serverNowMs()
  const endedAt = completedAt ?? fallbackEnd

  if (!startedAt || endedAt < startedAt) {
    return 0
  }

  // Paused time is left out.
  return Math.round(getRunElapsedSeconds(session.sessionMeta, endedAt, startedAt))
}

function buildEvidenceTimeline(evidenceLog: OccSessionState['evidenceLog']): ScenarioReportTimelineEntry[] {
  return categoriseScenarioEvidence(evidenceLog)
    .slice()
    .reverse()
    .map((evidence) => ({
      actor: evidence.actor,
      actorRole: evidence.actorRole,
      categoryLabel: evidence.categoryLabel,
      detail: evidence.detail,
      id: evidence.id,
      result: evidence.result,
      source: evidence.source,
      time: evidence.time,
      title: evidence.action,
    }))
}

function buildTaskMetric(task: ScenarioAssessmentRow) {
  return {
    complete: task.complete,
    completionRule: task.completionRule,
    completionSource: task.completionSource,
    critical: task.critical,
    evidenceCount: task.evidenceCount,
    id: task.id,
    label: task.label,
    monitor: task.monitor,
    owner: task.owner,
    stage: task.stageLabel,
    status: task.statusLabel,
    // A lesson with several trains: the train the step is for (History's step table).
    trainId: task.trainId,
    validationMode: task.validationMode,
    weight: task.weight,
  }
}

export function buildScenarioReport(session: OccSessionState) {
  const scenarioScore = scoreTrainingScenario(session)
  const assessmentRows = getScenarioAssessmentRows(session)
  const assessmentSummary = getScenarioAssessmentSummary(session)
  const categorisedEvidenceLog = categoriseScenarioEvidence(session.evidenceLog)
  const evidenceGroups = groupScenarioEvidenceByCategory(session.evidenceLog)
  const targetTrainId = getActiveTrainingScenarioTargetTrainId(session)
  const selectedTrain = session.trains.find((train) => train.id === session.selectedTrainId) ?? session.trains[0]
  const targetTrain = session.trains.find((train) => train.id === targetTrainId) ?? selectedTrain
  const targetTimetable = session.timetableRows.find((row) => row.train === targetTrainId)
  const completedTaskMetrics = Object.values(session.assessmentMetrics.tasks ?? {}).filter((task) => task.completedAt)
  const averageResponseSeconds = completedTaskMetrics.length
    ? Math.round(completedTaskMetrics.reduce((total, task) => total + (task.responseSeconds ?? 0), 0) / completedTaskMetrics.length)
    : 0
  const durationSeconds = getScenarioDurationSeconds(session)
  const completedTasks = assessmentRows.filter((task) => task.complete)
  const missedTasks = assessmentRows.filter((task) => !task.complete)
  const rejectedEvidenceCount = session.evidenceLog.filter((evidence) => evidence.result === 'rejected').length
  const timeline = buildEvidenceTimeline(session.evidenceLog)
  const definition = getTrainingScenarioDefinition(session.activeScenario.id)

  return {
    archiveSummary: {
      // Tips used in Practice.
      aidsUsed: session.assessmentMetrics.aidsUsed,
      averageResponseSeconds,
      completedTasks: scenarioScore.completedTasks,
      durationLabel: formatDuration(durationSeconds),
      durationSeconds,
      evidenceCount: session.evidenceLog.length,
      failReason: getFailReason(session, scenarioScore.result),
      lateTasks: session.assessmentMetrics.lateTasks,
      missedTasks: missedTasks.length,
      onTimeTasks: session.assessmentMetrics.onTimeTasks,
      rejectedEvidenceCount,
      // The trainee's refused actions, oldest first, from the run's ledger (the evidence log keeps only its last 400 rows).
      refusals: session.runLedger.refusals,
      result: scenarioScore.result,
      scenarioId: session.activeScenario.id,
      scenarioKind: definition.kind,
      scenarioTitle: session.activeScenario.title,
      selectedTrainId: selectedTrain?.id,
      targetTrainId: targetTrain?.id,
      taskMetrics: assessmentRows.map(buildTaskMetric),
      timeline: timeline.slice(-50),
      totalTasks: scenarioScore.totalTasks,
      traineeEvidenceCount: evidenceGroups.trainee.length,
    },
    assessmentRows,
    assessmentSummary,
    averageResponseSeconds,
    completedTasks,
    durationLabel: formatDuration(durationSeconds),
    durationSeconds,
    categorisedEvidenceLog,
    evidenceGroups,
    missedTasks,
    resultLabel: scenarioScore.result,
    scenarioKind: definition.kind,
    scenarioScore,
    selectedTrain,
    targetTimetable,
    targetTrain,
    timeline,
  }
}
