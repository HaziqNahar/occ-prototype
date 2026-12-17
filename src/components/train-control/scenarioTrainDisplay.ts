import type { TrainState } from '../../types'
import { getTrainDoorFailureState, isTrainDoorFaultKeepingDoorsOpen } from './trainCommandState'

// Saloon doors and speed for the Train Launch / Train Withdrawal scenario
// train, as in the client's procedure document. Door faults keep their own
// state (trainCommandState.ts); timetable trains keep CLOSED/LOCKED.

// Withdrawal step 3: the doors close a short while (lesson time) after Mainline Off Service.
export const SCENARIO_SALOON_DOORS_CLOSE_DELAY_SECONDS = 3

// The train stands at a platform with its saloon doors open (Withdrawal step 1
// at PGC NB, Launch step 13 at SKG NB). They count as open only while the train
// is stopped on that rail.
export function openScenarioTrainSaloonDoors(train: TrainState, segmentId: string): TrainState {
  const next: TrainState = { ...train, saloonDoorsOpenAt: segmentId }

  delete next.saloonDoorsCloseAt
  return next
}

// Mainline Off Service: open doors close after the short delay.
export function closeScenarioTrainSaloonDoors(train: TrainState, lessonSeconds: number): TrainState {
  if (!train.saloonDoorsOpenAt || train.saloonDoorsCloseAt !== undefined) {
    return train
  }

  return { ...train, saloonDoorsCloseAt: lessonSeconds + SCENARIO_SALOON_DOORS_CLOSE_DELAY_SECONDS }
}

export function areScenarioTrainSaloonDoorsOpen(
  train: Pick<TrainState, 'isMoving' | 'occupancySegmentId' | 'saloonDoorsCloseAt' | 'saloonDoorsOpenAt'>,
  lessonSeconds: number,
) {
  return Boolean(
    train.saloonDoorsOpenAt
    && train.occupancySegmentId === train.saloonDoorsOpenAt
    && !train.isMoving
    && (train.saloonDoorsCloseAt === undefined || lessonSeconds < train.saloonDoorsCloseAt),
  )
}

// Doors that are open now but will close by themselves: the inspector keeps
// its clock running until then.
export function areScenarioTrainSaloonDoorsClosing(
  train: Pick<TrainState, 'isMoving' | 'occupancySegmentId' | 'saloonDoorsCloseAt' | 'saloonDoorsOpenAt'>,
  lessonSeconds: number,
) {
  return train.saloonDoorsCloseAt !== undefined && areScenarioTrainSaloonDoorsOpen(train, lessonSeconds)
}

// A stopped train with its doors open, from its scenario doors or a door fault
// they cannot close from: the platform door bar shows them open.
export function areTrainDoorsStandingOpen(
  train: Pick<TrainState, 'doorFailureState' | 'isMoving' | 'occupancySegmentId' | 'saloonDoorsCloseAt' | 'saloonDoorsOpenAt'>,
  lessonSeconds: number,
) {
  return !train.isMoving && (
    areScenarioTrainSaloonDoorsOpen(train, lessonSeconds)
    || isTrainDoorFaultKeepingDoorsOpen(getTrainDoorFailureState(train))
  )
}

export const SCENARIO_SALOON_DOORS_OPEN_STATUS = 'NOT CLOSED/LOCKED'

// "Speed of the train (Kph)": 0 when stopped, "0-65 when the train is
// moving". The train is stepped rail by rail, so the shown speed is derived
// from how long it has been moving: it builds up to the 65 km/h running speed
// and drops to 0 when the train stops.
export const TRAIN_RUNNING_SPEED_KPH = 65
const TRAIN_START_SPEED_KPH = 5
const TRAIN_ACCELERATION_MS = 10_000

export function getTrainDisplaySpeedKph(isMoving: boolean | undefined, movingForMs: number) {
  if (!isMoving) {
    return 0
  }

  const progress = Math.min(1, Math.max(0, movingForMs) / TRAIN_ACCELERATION_MS)

  return Math.round(TRAIN_START_SPEED_KPH + (TRAIN_RUNNING_SPEED_KPH - TRAIN_START_SPEED_KPH) * progress)
}
