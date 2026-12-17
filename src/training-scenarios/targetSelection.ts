import type { OccSessionState, TrainState } from '../types'
import { getTrainingScenarioDefinition } from './definitions'
import { isLaunchLesson, isLaunchLessonTrainInPlay } from './launchLesson'
import {
  revealTrainingScenarioTargetTrain,
  stageTrainLaunchScenarioAtSignal,
  stageTrainWithdrawalScenarioAtPlatform,
} from './runtimeState'
import { isWithdrawalLesson, isWithdrawalLessonTrainInPlay } from './withdrawalLesson'
import type { TrainingScenarioRuntimeEvent } from './types'

export function getActiveTrainingScenarioTargetTrainId(session: OccSessionState) {
  const definition = getTrainingScenarioDefinition(session.activeScenario.id)

  if (definition.noTargetTrain) {
    return ''
  }

  if (
    (definition.kind === 'TRAIN_WITHDRAWAL' || definition.kind === 'TRAIN_LAUNCH')
    && !session.activeScenario.targetTrainId
  ) {
    return ''
  }

  return session.activeScenario.targetTrainId ?? definition.defaultTargetTrainId
}

// In a launch lesson every lesson train on the map and not yet handed over is
// a scenario train: the trainee may get the next one ready while the one before
// runs to SKG NB. In a withdrawal lesson every lesson train on the map is: the
// one at PGC NB and the one before on its way to the depot.
export function isActiveTrainingScenarioTargetTrain(session: OccSessionState, trainId: string) {
  if (isLaunchLesson(session)) {
    return isLaunchLessonTrainInPlay(session, trainId)
  }

  if (isWithdrawalLesson(session)) {
    return isWithdrawalLessonTrainInPlay(session, trainId)
  }

  return trainId === getActiveTrainingScenarioTargetTrainId(session)
}

export function getTrainingScenarioTrainActionDetail(
  session: OccSessionState,
  trainId: string,
  actionLabel: string,
  activeFollowUp = '',
) {
  const definition = getTrainingScenarioDefinition(session.activeScenario.id)

  if (definition.id === 'idle') {
    return `${actionLabel}.`
  }

  const targetTrainId = session.activeScenario.targetTrainId
  const selectionWillBindTarget = (
    !targetTrainId
    && (definition.kind === 'TRAIN_LAUNCH' || definition.kind === 'TRAIN_WITHDRAWAL')
  )

  if (selectionWillBindTarget || isActiveTrainingScenarioTargetTrain(session, trainId)) {
    return `${actionLabel} for ${session.activeScenario.title}.${activeFollowUp ? ` ${activeFollowUp}` : ''}`
  }

  return `${actionLabel}. Active scenario target remains Train ${getActiveTrainingScenarioTargetTrainId(session)}.`
}

export function bindScenarioTargetForRuntimeEvent(
  current: OccSessionState,
  event: TrainingScenarioRuntimeEvent,
): { allowed: boolean; next: OccSessionState } {
  const definition = getTrainingScenarioDefinition(current.activeScenario.id)

  if (definition.kind === 'TRAIN_LAUNCH') {
    return bindTrainLaunchScenarioTargetForRuntimeEvent(current, event)
  }

  if (definition.kind === 'TRAIN_WITHDRAWAL') {
    return bindTrainWithdrawalScenarioTargetForRuntimeEvent(current, event)
  }

  return { allowed: true, next: current }
}

function isEligibleWithdrawalScenarioTarget(train: TrainState | undefined) {
  return Boolean(
    train
      && train.lineMapVisible !== false
      && train.timetablePlayback === true
      && train.status !== 'HOLD',
  )
}

// The launch lesson's trains come from the timetable (launchLesson.ts); nobody
// picks one. Setting R655_617 for the current train puts it at signal S655.
function bindTrainLaunchScenarioTargetForRuntimeEvent(
  current: OccSessionState,
  event: TrainingScenarioRuntimeEvent,
): { allowed: boolean; next: OccSessionState } {
  if (
    event.type === 'ROUTE_SET'
    && event.routeLabel === 'Route R655_617'
    && current.activeScenario.targetTrainId === event.trainId
    && isActiveTrainingScenarioTargetTrain(current, event.trainId)
  ) {
    return {
      allowed: true,
      next: stageTrainLaunchScenarioAtSignal(current, event.trainId),
    }
  }

  return { allowed: true, next: current }
}

function bindTrainWithdrawalScenarioTargetForRuntimeEvent(
  current: OccSessionState,
  event: TrainingScenarioRuntimeEvent,
): { allowed: boolean; next: OccSessionState } {
  if (!('trainId' in event) || current.activeScenario.targetTrainId) {
    return { allowed: true, next: current }
  }

  if (event.type !== 'TRAIN_SELECTED') {
    return { allowed: true, next: current }
  }

  const train = current.trains.find((item) => item.id === event.trainId)

  if (!isEligibleWithdrawalScenarioTarget(train)) {
    return {
      allowed: false,
      next: {
        ...current,
        scenarioNotice: {
          text: 'Select a visible live timetable train to withdraw.',
          tone: 'warning' as const,
        },
      },
    }
  }

  // Withdrawal step 1: the chosen train is at PGC NB, doors open, ends changed.
  return {
    allowed: true,
    next: stageTrainWithdrawalScenarioAtPlatform({
      ...current,
      activeScenario: {
        ...current.activeScenario,
        targetTrainId: event.trainId,
      },
      scenarioNotice: {
        text: `Train ${event.trainId} selected for withdrawal.`,
        tone: 'info' as const,
      },
      selectedTrainId: event.trainId,
      trains: revealTrainingScenarioTargetTrain(current.trains, event.trainId),
    }, event.trainId),
  }
}
