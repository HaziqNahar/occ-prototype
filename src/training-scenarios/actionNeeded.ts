import { isTrainItamaGranted } from '../screens/line-map/model'
import type { OccSessionState, TrainState } from '../types'
import type { TrainingScenarioKind } from './types'

// "Action Needed (from operator for recovery)" for the Train Launch and Train
// Withdrawal scenario train, as agreed with the client lead: YES until ITAMA is
// granted and both an Arrival Time and a Departure Time have been issued after
// that grant, then NO. Launch starts with it YES; Withdrawal turns it YES when
// ITAMA is removed. Every other train keeps the HOLD / door-fault rule.

export function isRecoveryScenarioKind(kind: TrainingScenarioKind) {
  return kind === 'TRAIN_LAUNCH' || kind === 'TRAIN_WITHDRAWAL'
}

export function startTrainRecovery(train: TrainState): TrainState {
  return {
    ...train,
    recoveryArrivalIssued: false,
    recoveryDepartureIssued: false,
    recoveryPending: true,
  }
}

// ITAMA granted: only times issued from now on count.
export function restartTrainRecoveryTimes(train: TrainState): TrainState {
  return train.recoveryPending
    ? { ...train, recoveryArrivalIssued: false, recoveryDepartureIssued: false }
    : train
}

export function recordTrainRecoveryTime(train: TrainState, time: 'arrival' | 'departure'): TrainState {
  if (!train.recoveryPending) {
    return train
  }

  const next = {
    ...train,
    ...(time === 'arrival' ? { recoveryArrivalIssued: true } : { recoveryDepartureIssued: true }),
  }

  return next.recoveryArrivalIssued && next.recoveryDepartureIssued && isTrainItamaGranted(next)
    ? { ...next, recoveryPending: false }
    : next
}

export function clearTrainRecovery(train: TrainState): TrainState {
  const next = { ...train }

  delete next.recoveryArrivalIssued
  delete next.recoveryDepartureIssued
  delete next.recoveryPending

  return next
}

export function updateSessionTrain(
  session: OccSessionState,
  trainId: string,
  update: (train: TrainState) => TrainState,
): OccSessionState {
  return {
    ...session,
    trains: session.trains.map((train) => (train.id === trainId ? update(train) : train)),
  }
}

export function isTrainActionNeeded(train: TrainState, doorFaultActive: boolean) {
  return train.recoveryPending === true || train.status === 'HOLD' || doorFaultActive
}
