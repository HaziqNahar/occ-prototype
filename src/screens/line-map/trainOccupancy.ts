import type { TrainState } from '../../types'
import { EXCLUSIVE_LINE_MAP_ROUTE_SEGMENT_GROUPS } from './model'
import { TRAIN_ROUTE_RENDER_STEPS } from './trainMovementRoutes'

// One train per block. Steps are about 35 px apart, so a train within 25 px
// of a step stands on it and a follower waits one step behind. Timetable
// traffic and the server's commanded moves (training-scenarios/trainMovement.ts)
// use this same rule, so no train moves into an occupied section.
const BLOCK_RADIUS = 25
const LANE_RADIUS = 100

// The blocks a step's block shares track with: itself, and both legs of a
// point (model.ts: a crossover and the straight block it lies in, e.g. P606
// and 612 at BGK, are never set or occupied together).
const SHARED_TRACK_SEGMENT_IDS = new Map<string, ReadonlySet<string>>()

EXCLUSIVE_LINE_MAP_ROUTE_SEGMENT_GROUPS.forEach((group) => {
  const ids = group.sides.flat()

  ids.forEach((segmentId) => {
    SHARED_TRACK_SEGMENT_IDS.set(segmentId, new Set([...(SHARED_TRACK_SEGMENT_IDS.get(segmentId) ?? []), ...ids]))
  })
})

export function getSharedTrackSegmentIds(segmentId: string): ReadonlySet<string> {
  return SHARED_TRACK_SEGMENT_IDS.get(segmentId) ?? new Set([segmentId])
}

// Whether a step is taken: another visible train stands on its point, on the
// same block (any point of it), or on the other leg of the same point.
export function isTrainPointOccupied(
  trains: readonly TrainState[],
  trainId: string,
  point: { x: number; y: number },
  segmentId?: string,
) {
  const shared = segmentId ? getSharedTrackSegmentIds(segmentId) : undefined

  return trains.some((train) => (
    train.id !== trainId
    && train.lineMapVisible === true
    && (
      (Math.abs(train.x - point.x) <= BLOCK_RADIUS && Math.abs(train.y - point.y) <= LANE_RADIUS)
      || Boolean(shared && train.occupancySegmentId && shared.has(train.occupancySegmentId))
    )
  ))
}

// The block a train stands on, from the train itself: its occupied block, or,
// for a train put down by position only (a Door Fault train at its platform),
// the block whose step point it stands on. Rail colours and route owners are
// not read: two trains can share a block whatever the rails show.
const POSITION_BLOCK_RADIUS = 20

export function getTrainOccupiedSegmentId(train: Pick<TrainState, 'occupancySegmentId' | 'x' | 'y'>): string | undefined {
  if (train.occupancySegmentId) {
    return train.occupancySegmentId
  }

  let nearest: { distance: number; segmentId: string } | undefined

  TRAIN_ROUTE_RENDER_STEPS.forEach((step) => {
    const dx = Math.abs(train.x - step.point.x)
    const dy = Math.abs(train.y - step.point.y)

    if (dx > POSITION_BLOCK_RADIUS || dy > POSITION_BLOCK_RADIUS) {
      return
    }

    const distance = Math.hypot(dx, dy)

    if (!nearest || distance < nearest.distance) {
      nearest = { distance, segmentId: step.segmentId }
    }
  })

  return nearest?.segmentId
}

export type BlockClash = {
  segmentIds: [string, string]
  trainIds: [string, string]
}

// Every pair of trains on the map that share a block: the same block, or the
// two legs of one point (P606 and 612). Empty when each block has at most
// one train.
export function findBlockClashes(trains: readonly TrainState[]): BlockClash[] {
  const placed = trains
    .filter((train) => train.lineMapVisible === true)
    .flatMap((train) => {
      const segmentId = getTrainOccupiedSegmentId(train)

      return segmentId ? [{ segmentId, trainId: train.id }] : []
    })
  const clashes: BlockClash[] = []

  placed.forEach((left, index) => {
    const shared = getSharedTrackSegmentIds(left.segmentId)

    placed.slice(index + 1).forEach((right) => {
      if (shared.has(right.segmentId)) {
        clashes.push({ segmentIds: [left.segmentId, right.segmentId], trainIds: [left.trainId, right.trainId] })
      }
    })
  })

  return clashes
}

export function formatBlockClashes(clashes: readonly BlockClash[]) {
  return clashes.map(({ segmentIds, trainIds }) => (
    segmentIds[0] === segmentIds[1]
      ? `${trainIds[0]}+${trainIds[1]} on ${segmentIds[0]}`
      : `${trainIds[0]} on ${segmentIds[0]} + ${trainIds[1]} on ${segmentIds[1]}`
  )).join(', ')
}
