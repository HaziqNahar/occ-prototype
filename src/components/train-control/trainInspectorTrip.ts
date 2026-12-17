import { formatSecondsOfDay } from '../../serverTime'
import { getManualTrainMovementAuthorityByPathId } from '../../screens/line-map/trainMovementAuthority'
import type { TrainState } from '../../types'
import type { TrainTimeSelection } from './trainTimeOptions'

// The inspector's platform and time fields (OCC-11). Location comes from the
// rail the train occupies, the planned destination from the Arrival Time the
// trainee issued, and times from what happened: a field the simulator has no
// value for stays empty instead of showing a made-up time.

// Platform rails in the training area, named as the Arrival Time options name
// them (trainTimeOptions.ts).
const PLATFORM_NAME_BY_RAIL: Readonly<Record<string, string>> = {
  'rail-617': 'SKGN',
  'rail-618': 'SKGS',
  'rail-709': 'PGLN',
  'rail-710': 'PGLS',
  'rail-1108': 'PGCS',
  'rail-1109': 'PGCN',
}

export function getPlatformNameForRail(segmentId: string | undefined) {
  return (segmentId && PLATFORM_NAME_BY_RAIL[segmentId]) || ''
}

// Where the train stands: the platform it occupies, or empty while it moves
// or stands outside a platform.
export function getTrainStationaryPlatform(train: Pick<TrainState, 'isMoving' | 'movement' | 'occupancySegmentId'>) {
  if (train.isMoving || train.movement?.state === 'MOVING') {
    return ''
  }

  return getPlatformNameForRail(train.occupancySegmentId)
}

// The platform a commanded move departed from (its path's first rail), or
// the platform the train stands at, ready to depart.
export function getTrainDeparturePlatform(train: Pick<TrainState, 'isMoving' | 'movement' | 'occupancySegmentId'>) {
  const movement = train.movement

  if (movement) {
    const authority = getManualTrainMovementAuthorityByPathId(movement.pathId)

    return getPlatformNameForRail(authority?.movementRouteSteps[0]?.segmentId)
  }

  return getTrainStationaryPlatform(train)
}

// When the commanded move left (lesson time); empty before it has left.
export function getTrainDepartureTime(train: Pick<TrainState, 'movement'>) {
  const departedAtSeconds = train.movement?.departedAtSeconds

  return departedAtSeconds === undefined ? '' : formatSecondsOfDay(departedAtSeconds)
}

// The arrival time the trainee issued with Arrival Time; empty when none.
export function getTrainPlannedArrivalTime(arrivalTimeSelection: Pick<TrainTimeSelection, 'command'> | undefined) {
  return arrivalTimeSelection?.command.split(' - ')[1]?.trim() ?? ''
}
