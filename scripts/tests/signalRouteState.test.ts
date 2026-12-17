import assert from 'node:assert/strict'
import type { LineMapRouteSegmentStatus, LineMapRuntimeState } from '../../src/types'
import {
  getSignalRouteCommandLabels,
  getSignalRouteCommandStateSegmentIds,
  getSignalRouteLampTone,
  getSignalRouteLabels,
  getSignalRouteSetLabels,
  isSignalRouteCommandState,
} from '../../src/screens/line-map/signalRouteState'

function lineMap(routeSegments: LineMapRuntimeState['routeSegments'] = {}): LineMapRuntimeState {
  return {
    layoutVersion: 10,
    routeSegments,
  }
}

function routeState(
  segmentId: string,
  status: LineMapRouteSegmentStatus,
  updatedAt = 1,
) {
  return {
    segmentId,
    status,
    trainId: '',
    updatedAt,
  }
}

assert.deepEqual(getSignalRouteLabels('S700'), ['Route R700_608', 'Route R700_610'])
assert.deepEqual(getSignalRouteLabels('S702'), ['Route R702_608'])
assert.deepEqual(getSignalRouteLabels('S704'), ['Route R704_700'])
assert.deepEqual(getSignalRouteLabels('S709'), [])
assert.deepEqual(getSignalRouteLabels('S608'), ['Route R608_600', 'Route R608_602', 'Route R608_803'])
assert.deepEqual(getSignalRouteCommandLabels('S608'), ['Route R608_600', 'Route R608_602', 'Route R608_803'])
assert.deepEqual(getSignalRouteCommandLabels('S709'), [])

assert.deepEqual(
  getSignalRouteCommandStateSegmentIds('S700', 'Route R700_608'),
  ['route-r700-608-command'],
)
assert.deepEqual(
  getSignalRouteCommandStateSegmentIds('S704', 'Route R704_700'),
  ['route-r704-700-command'],
)
assert.deepEqual(
  getSignalRouteCommandStateSegmentIds('S702', 'Route R702_608'),
  ['route-r702-608-command'],
)
assert.deepEqual(
  getSignalRouteCommandStateSegmentIds('S608', 'Route R608_803'),
  ['route-r608-803-command'],
)

assert.equal(isSignalRouteCommandState(routeState('route-r700-608-command', 'SET')), true)
assert.equal(isSignalRouteCommandState(routeState('route-r700-608-command', 'UNSET')), false)
assert.equal(isSignalRouteCommandState(routeState('route-r700-608-command', 'SET', 0)), false)

{
  const map = lineMap({
    'route-r704-700-command': routeState('route-r704-700-command', 'SET'),
  })

  assert.deepEqual(getSignalRouteSetLabels('S700', map), [])
  assert.deepEqual(getSignalRouteSetLabels('S704', map), ['Route R704_700'])
  assert.equal(getSignalRouteLampTone({ label: 'S700', x: 0 }, map), 'white', 'no route, no train: white')
  assert.equal(getSignalRouteLampTone({ label: 'S704', x: 0 }, map), 'white')
}

{
  const map = lineMap({
    'route-r700-608-command': routeState('route-r700-608-command', 'SET'),
  })

  assert.deepEqual(getSignalRouteSetLabels('S700', map), ['Route R700_608'])
  assert.deepEqual(getSignalRouteSetLabels('S709', map), [])
  assert.equal(getSignalRouteLampTone({ label: 'S700', x: 0 }, map), 'white')
  assert.equal(getSignalRouteLampTone({ label: 'S709', x: 0 }, map), 'white', 'a signal with no routes is white')
}

// Lamp rule (Haziq, 17 Dec 2026): red only while a train's head block is
// the first section past the signal; white otherwise, route set or not.
// Train 017 southbound through PGL (714 > 712 > 710 > 708 > 706), R704_700 and
// R700_608 set. First section past S704 is 712, past S700 is 708.
{
  const { getTrainHeadSegmentIds } = await import('../../src/screens/line-map/lineMapRouteState')
  const { updateTrainRouteStepState } = await import('../../src/screens/line-map/trainRoutePlaybackState')
  const { setFleetRoute } = await import('../../src/training-scenarios/fleetRoutes')
  const { createLineMapRuntimeState } = await import('../../src/screens/line-map/lineMapRuntimeState')
  const { S700_R700_608_ROUTE_COMMAND_SEGMENT_IDS } = await import('../../src/screens/line-map/routeDefinitions')
  const rails = ['rail-716', 'rail-714', 'rail-712', 'rail-710', 'rail-708', 'rail-706', 'rail-704']
  const steps = rails.map((segmentId, index) => ({ point: { x: 1000 - (index * 50), y: 508 }, segmentId }))
  const grant = (segmentIds: readonly string[]) => Object.fromEntries(segmentIds.map((segmentId) => [
    segmentId,
    { segmentId, status: 'SET' as const, trainId: '017', updatedAt: 1 },
  ]))
  const set = lineMap({
    ...grant(['route-r704-700-command', 'rail-714', 'rail-712', 'rail-710', 'rail-708']),
    ...grant(S700_R700_608_ROUTE_COMMAND_SEGMENT_IDS),
  })
  const s700 = { label: 'S700', x: 0 }
  const s704 = { label: 'S704', x: 0 }
  // The train's own position: its head block (lineMapRouteState
  // getTrainHeadSegmentIds reads the train's occupied block first).
  let head = ''
  const train = () => ({ direction: 'left' as const, id: '017', lineMapVisible: true, occupancySegmentId: head, service: '017', status: 'RUN' as const, x: 0, y: 0 })
  const at = (stepIndex: number, map = set) => {
    head = rails[stepIndex]!
    return updateTrainRouteStepState(map, '017', steps, stepIndex)
  }
  const tone = (signal: { label: string; x: number }, map: LineMapRuntimeState, fleet?: Record<string, 'Fleet' | 'Not Fleet'>) => (
    getSignalRouteLampTone(signal, map, fleet, new Set(getTrainHeadSegmentIds([train()], map).values()))
  )

  const approaching = at(1)

  assert.deepEqual([...getTrainHeadSegmentIds([train()], approaching).values()], ['rail-714'])
  assert.equal(tone(s704, at(1)), 'white', 'approaching S704: white')
  assert.equal(tone(s704, at(2)), 'red', 'head in 712, past S704: red')
  assert.equal(tone(s700, at(2)), 'white', 'S700 ahead of the train: white')
  assert.equal(tone(s704, at(3)), 'white', 'head on to 710: S704 white again')
  assert.equal(tone(s700, at(3)), 'white', 'standing at 710, short of S700: white')
  assert.equal(tone(s700, at(4)), 'red', 'head in 708, past S700: red')
  assert.equal(tone(s700, at(5)), 'white', 'head on to 706: S700 white')
  assert.equal(tone(s704, at(5)), 'white')

  // Same with no route set at all: the lamp follows the train only.
  assert.equal(tone(s704, at(2, lineMap())), 'red', 'red behind the train, no route set')
  assert.equal(tone(s704, at(4, lineMap())), 'white')

  // A train standing in rear of the signal, or no train: white.
  assert.equal(getSignalRouteLampTone(s704, set, undefined, new Set(['rail-714'])), 'white')
  assert.equal(getSignalRouteLampTone(s704, set), 'white', 'no trains passed: white')

  // A Set + Fleet route keeps S700 white, also with a train in 708. SBST
  // 150031 05:14: 013 in 619, S619 white on fleeted R619_701.
  const fleetMap = setFleetRoute(createLineMapRuntimeState(), 'Route R700_608')

  assert.equal(tone(s700, at(4, fleetMap), { 'Route R700_608': 'Fleet' }), 'white', 'fleeted: white with a train in 708')
  assert.equal(tone(s700, at(4, fleetMap), { 'Route R700_608': 'Not Fleet' }), 'red', 'not fleeted: red with a train in 708')
}

// A train on a point leg shares the track of the straight past the signal:
// a head block in the same exclusive group counts as in the section.
{
  const { getSharedTrackSegmentIds } = await import('../../src/screens/line-map/trainOccupancy')
  const { getDefinedSignalRoutes } = await import('../../src/screens/line-map/routeDefinitions')
  const route = getDefinedSignalRoutes('S700')[0]!
  const firstPast = route.firstSectionPastSignalId ?? route.realSegmentIds[1]!
  const shared = [...getSharedTrackSegmentIds(firstPast)]

  shared.forEach((segmentId) => {
    assert.equal(getSignalRouteLampTone({ label: 'S700', x: 0 }, lineMap(), undefined, new Set([segmentId])), 'red', segmentId)
  })
}
