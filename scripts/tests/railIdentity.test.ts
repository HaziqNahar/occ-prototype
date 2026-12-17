import assert from 'node:assert/strict'
import * as routes from '../../src/screens/line-map/trainMovementRoutes'
import type { TrainRouteAnimationStep } from '../../src/screens/line-map/trainMovementRoutes'
import { lowerTrackPieces, upperTrackPieces } from '../../src/screens/line-map/model'

// One block, one id (B7). Every route step with the same block id stands on
// the same track: a block id never names both an NB (upper) and an SB (lower)
// block. HGN: the upper block under the 525 label (Line 03, SER to SKG) was
// rail-522, the SB block below it, so SB trains were drawn on the NB track.
{
  const lanes = new Map<string, Set<number>>()

  Object.values(routes)
    .filter((value): value is readonly TrainRouteAnimationStep[] => Array.isArray(value) && value.every((step) => step && typeof step === 'object' && 'segmentId' in step && 'point' in step))
    .flat()
    .forEach((step) => {
      const set = lanes.get(step.segmentId) ?? new Set<number>()

      set.add(step.point.y)
      lanes.set(step.segmentId, set)
    })

  const both = [...lanes].filter(([, ys]) => ys.size > 1).map(([segmentId, ys]) => `${segmentId} ${[...ys].join('/')}`)

  assert.deepEqual(both, [], 'a block id on one track only')
  assert.equal(lanes.has('rail-525'), true, 'NB at HGN runs over 525')
}

{
  const ids = (pieces: readonly { railId?: string; railIds?: readonly string[] }[]) => new Set(pieces.flatMap((piece) => [piece.railId, ...(piece.railIds ?? [])]).filter(Boolean))
  const upper = ids(upperTrackPieces as never)
  const lower = ids(lowerTrackPieces as never)
  const shared = [...upper].filter((id) => lower.has(id))

  assert.equal(upper.has('rail-525') && !lower.has('rail-525'), true, '525 is the upper block')
  assert.equal(lower.has('rail-522') && !upper.has('rail-522'), true, '522 is the lower block')
  console.log('railIdentity: rail ids on both tracks:', shared.join(' ') || 'none')
}

// One train per block on shared track (B8). At BGK the depot path runs 614 →
// P606 and a southbound train stands on 612, the straight block the P606
// point lies in (model.ts: P606 and 612 are one point section). The two are
// 75 px apart, outside the 25 px point check, so both were drawn on the
// junction at once (am10r 09:07:27: 335 on 612, 336 onto P606).
{
  const { isTrainPointOccupied } = await import('../../src/screens/line-map/trainOccupancy')
  const depot = routes.TRAIN_S608_TO_RT2_DEPOT_ROUTE_STEPS
  const southbound = routes.SKG_TO_HGN_SB_DEPARTURE_ROUTE_STEPS
  const p606 = depot.find((step) => step.segmentId === 'rail-P606')!
  const on612 = southbound.find((step) => step.segmentId === 'rail-612')!
  const train = (id: string, step: TrainRouteAnimationStep) => ({ direction: 'left' as const, id, lineMapVisible: true, occupancySegmentId: step.segmentId, service: 'SB', status: 'RUN' as const, x: step.point.x, y: step.point.y })

  assert.ok(Math.abs(p606.point.x - on612.point.x) > 25, 'the points are apart')
  assert.equal(isTrainPointOccupied([train('335', on612)], '336', p606.point), false, 'the point check alone misses it')
  assert.equal(isTrainPointOccupied([train('335', on612)], '336', p606.point, 'rail-P606'), true, 'P606 waits while 612 is occupied')
  assert.equal(isTrainPointOccupied([train('336', p606)], '335', on612.point, 'rail-612'), true, '612 waits while P606 is occupied')
  // Same block id, another point on it.
  assert.equal(isTrainPointOccupied([{ ...train('335', on612), x: on612.point.x + 60 }], '336', on612.point, 'rail-612'), true, 'one train per block id')
  assert.equal(isTrainPointOccupied([train('335', on612)], '336', depot[0].point, depot[0].segmentId), false, 'other blocks are free')
}
