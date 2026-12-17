import assert from 'node:assert/strict'
import type { LineMapRuntimeState } from '../../src/types'
import {
  S700_REAL_ROUTE_SEGMENT_IDS,
  S700_ROUTE_STATE_SEGMENT_ID,
} from '../../src/screens/line-map/routeDefinitions'
import {
  completeTrainRoutePlaybackState,
  updateTrainRouteStepState,
} from '../../src/screens/line-map/trainRoutePlaybackState'
import type { TrainRouteAnimationStep } from '../../src/screens/line-map/trainMovementRoutes'

function lineMap(routeSegments: LineMapRuntimeState['routeSegments'] = {}): LineMapRuntimeState {
  return {
    layoutVersion: 10,
    routeSegments,
  }
}

function routeState(segmentId: string, status: 'DISPATCHED' | 'SET' | 'UNSET', trainId = '312') {
  return {
    segmentId,
    status,
    trainId,
    updatedAt: 1,
  }
}

function steps(segmentIds: readonly string[]): readonly TrainRouteAnimationStep[] {
  return segmentIds.map((segmentId, index) => ({
    point: { x: index, y: 0 },
    segmentId,
  }))
}

{
  const updated = updateTrainRouteStepState(
    lineMap(),
    '312',
    steps(['rail-a', 'rail-b', 'rail-c', 'rail-d']),
    1,
  )

  // Head and tail red, the blocks ahead white (144457 06:20, 152808 03:50).
  assert.equal(updated.routeSegments['rail-a'].status, 'DISPATCHED', 'the tail block')
  assert.equal(updated.routeSegments['rail-b'].status, 'DISPATCHED', 'the head block')
  assert.equal(updated.routeSegments['rail-c'].status, 'SET', 'the block ahead is not red')
  assert.equal(updated.routeSegments['rail-d'].status, 'SET')
}

{
  const updated = updateTrainRouteStepState(lineMap(), '312', steps(['rail-a', 'rail-b', 'rail-c', 'rail-d']), 2)

  assert.equal(updated.routeSegments['rail-a'].status, 'UNSET', 'released once the tail leaves')
  assert.equal(updated.routeSegments['rail-b'].status, 'DISPATCHED')
  assert.equal(updated.routeSegments['rail-c'].status, 'DISPATCHED')
  assert.equal(updated.routeSegments['rail-d'].status, 'SET')

  // Stopped at a platform the train fits the platform block (144457 06:16).
  const stopped = updateTrainRouteStepState(lineMap(), '312', steps(['rail-a', 'rail-b', 'rail-c', 'rail-d']), 2, true)

  assert.equal(stopped.routeSegments['rail-b'].status, 'UNSET')
  assert.equal(stopped.routeSegments['rail-c'].status, 'DISPATCHED')

  // Two steps on one block: the block stays red while the head is on it.
  const shared = updateTrainRouteStepState(lineMap(), '312', steps(['rail-a', 'rail-b', 'rail-b', 'rail-c']), 2)

  assert.equal(shared.routeSegments['rail-a'].status, 'DISPATCHED', 'the tail is the block before the head block')
  assert.equal(shared.routeSegments['rail-b'].status, 'DISPATCHED')
  assert.equal(shared.routeSegments['rail-c'].status, 'SET')
}

{
  const updated = updateTrainRouteStepState(
    lineMap({
      'rail-b': routeState('rail-b', 'DISPATCHED', '999'),
    }),
    '312',
    steps(['rail-a', 'rail-b', 'rail-c']),
    0,
  )

  assert.equal(updated.routeSegments['rail-a'].status, 'DISPATCHED')
  assert.equal(updated.routeSegments['rail-a'].trainId, '312')
  assert.equal(updated.routeSegments['rail-b'].status, 'DISPATCHED')
  assert.equal(updated.routeSegments['rail-b'].trainId, '999')
  assert.equal(updated.routeSegments['rail-c'].status, 'SET')
  assert.equal(updated.routeSegments['rail-c'].trainId, '312')
}

{
  const completed = completeTrainRoutePlaybackState(
    lineMap({
      [S700_ROUTE_STATE_SEGMENT_ID]: routeState(S700_ROUTE_STATE_SEGMENT_ID, 'SET'),
      ...Object.fromEntries(S700_REAL_ROUTE_SEGMENT_IDS.map((segmentId) => [
        segmentId,
        routeState(segmentId, 'SET'),
      ])),
    }),
    '312',
    steps(S700_REAL_ROUTE_SEGMENT_IDS),
  )

  assert.equal(completed.routeSegments[S700_ROUTE_STATE_SEGMENT_ID], undefined)
  S700_REAL_ROUTE_SEGMENT_IDS.forEach((segmentId) => {
    assert.equal(completed.routeSegments[segmentId].status, 'UNSET')
    assert.equal(completed.routeSegments[segmentId].trainId, '312')
  })
}

{
  const completed = completeTrainRoutePlaybackState(
    lineMap({
      'rail-a': routeState('rail-a', 'DISPATCHED', '312'),
      'rail-b': routeState('rail-b', 'DISPATCHED', '999'),
      'rail-c': routeState('rail-c', 'SET', '999'),
    }),
    '312',
    steps(['rail-a', 'rail-b', 'rail-c']),
  )

  assert.equal(completed.routeSegments['rail-a'].status, 'UNSET')
  assert.equal(completed.routeSegments['rail-a'].trainId, '312')
  assert.equal(completed.routeSegments['rail-b'].status, 'DISPATCHED')
  assert.equal(completed.routeSegments['rail-b'].trainId, '999')
  assert.equal(completed.routeSegments['rail-c'].status, 'SET')
  assert.equal(completed.routeSegments['rail-c'].trainId, '999')
}

// B6: two trains whose routes need the PGC point P1101 / 1105 opposite ways.
// The first to set it keeps it until its train has passed; the other's route
// ahead does not throw it each time that train moves (the rails flashed).
{
  const toPgcs = steps(['rail-707', 'rail-713', 'rail-1103', 'rail-P1101', 'rail-1115'])
  const toPgcn = steps(['rail-1103', 'rail-1105', 'rail-1107', 'rail-1109'])
  let map = updateTrainRouteStepState(lineMap(), '337', toPgcs, 0)
  const history: string[] = []

  for (let step = 0; step < 3; step += 1) {
    map = updateTrainRouteStepState(map, '333', toPgcn, step === 0 ? 0 : 0)
    history.push(`${map.routeSegments['rail-P1101']?.status ?? '-'} ${map.routeSegments['rail-1105']?.status ?? '-'}`)
    map = updateTrainRouteStepState(map, '337', toPgcs, Math.min(step + 1, 1))
    history.push(`${map.routeSegments['rail-P1101']?.status ?? '-'} ${map.routeSegments['rail-1105']?.status ?? '-'}`)
  }

  assert.deepEqual([...new Set(history)], ['SET -'], 'P1101 stays set for 337; 1105 is not drawn set over it')

  // An occupied rail always shows: 333 standing on 1105 takes the point.
  map = updateTrainRouteStepState(map, '333', toPgcn, 1)
  assert.equal(map.routeSegments['rail-1105']?.status, 'DISPATCHED')
  assert.equal(map.routeSegments['rail-P1101'], undefined)

  // Once 333 has passed, 337's route takes the point on its next step.
  map = updateTrainRouteStepState(map, '333', toPgcn, 3)
  map = updateTrainRouteStepState(map, '337', toPgcs, 1)
  assert.equal(map.routeSegments['rail-P1101']?.status, 'SET')
}
