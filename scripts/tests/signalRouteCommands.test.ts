import assert from 'node:assert/strict'
import { createInitialSession } from '../../src/sessionState'
import type { TrainState } from '../../src/types'
import {
  lowerSignals,
  upperSignals,
} from '../../src/screens/line-map/model'
import type { LineMapSignalData } from '../../src/screens/line-map/model'
import {
  S702_R702_608_REAL_ROUTE_SEGMENT_IDS,
  S702_R702_608_ROUTE_STATE_SEGMENT_ID,
  S704_REAL_ROUTE_SEGMENT_IDS,
  S704_ROUTE_STATE_SEGMENT_ID,
} from '../../src/screens/line-map/routeDefinitions'
import { getSignalRouteSetLabels } from '../../src/screens/line-map/signalRouteState'
import {
  applySignalRouteSetSession,
  applySignalRouteUnsetSession,
  getSignalRouteTargetTrain,
  getSignalRouteStatusText,
  getSignalRouteTargetTrainForSession,
  hasSignalRouteCommand,
} from '../../src/screens/line-map/signalRouteCommands'

function signal(label: string): LineMapSignalData {
  const found = [...upperSignals, ...lowerSignals].find((item) => item.label === label)

  assert.ok(found, `Expected signal ${label} to exist`)

  return found as LineMapSignalData
}

function train(id: string, overrides: Partial<TrainState> = {}): TrainState {
  return {
    direction: 'left',
    id,
    service: 'SB',
    status: 'WAIT',
    x: 0,
    y: 0,
    ...overrides,
  }
}

{
  const trains = [train('312'), train('314'), train('317')]

  assert.equal(getSignalRouteTargetTrain(trains, '312')?.id, '312')
  assert.equal(getSignalRouteTargetTrain(trains, 'missing')?.id, '312')
  assert.equal(getSignalRouteTargetTrain([train('312'), train('317')], 'missing')?.id, '312')
  assert.equal(getSignalRouteTargetTrain([train('312')], 'missing')?.id, '312')
}

{
  const session = {
    ...createInitialSession(),
    activeScenario: {
      ...createInitialSession().activeScenario,
      targetTrainId: '325',
    },
    scenarioMode: 'RUNNING' as const,
    selectedTrainId: '314',
    trains: [train('314'), train('325')],
  }

  assert.equal(getSignalRouteTargetTrainForSession(session)?.id, '325')

  const setSession = applySignalRouteSetSession(session, signal('S702'), 'Route R702_608')

  assert.equal(setSession.selectedTrainId, '325')
  assert.equal(setSession.timetableRows.find((row) => row.train === '325')?.state, 'R')
  assert.equal(setSession.eventRows[0].asset.includes('325'), true)
  assert.equal(setSession.eventRows[0].message.includes('Route R702_608 set from S702'), true)
}

{
  assert.equal(hasSignalRouteCommand(signal('S700'), 'Route R700_608'), true)
  assert.equal(hasSignalRouteCommand(signal('S702'), 'Route R702_608'), true)
  assert.equal(hasSignalRouteCommand(signal('S709'), 'Route R700_608'), false)
}

// Define Route → Set and Unset on the session: the route's own rails.
{
  const setSession = applySignalRouteSetSession({ ...createInitialSession(), selectedTrainId: '312' }, signal('S704'), 'Route R704_700')
  const setSegments = setSession.lineMap.routeSegments

  assert.equal(setSegments[S704_ROUTE_STATE_SEGMENT_ID].status, 'SET')
  S704_REAL_ROUTE_SEGMENT_IDS.forEach((segmentId) => {
    assert.equal(setSegments[segmentId].status, 'SET')
  })

  const unsetSegments = applySignalRouteUnsetSession(setSession, signal('S704'), 'Route R704_700').lineMap.routeSegments

  assert.notEqual(unsetSegments[S704_ROUTE_STATE_SEGMENT_ID]?.status, 'SET')
  S704_REAL_ROUTE_SEGMENT_IDS.forEach((segmentId) => {
    assert.notEqual(unsetSegments[segmentId]?.status, 'SET')
  })
}

{
  const setSegments = applySignalRouteSetSession({ ...createInitialSession(), selectedTrainId: '312' }, signal('S702'), 'Route R702_608').lineMap.routeSegments

  assert.equal(setSegments[S702_R702_608_ROUTE_STATE_SEGMENT_ID].status, 'SET')
  S702_R702_608_REAL_ROUTE_SEGMENT_IDS.forEach((segmentId) => {
    assert.equal(setSegments[segmentId].status, 'SET')
  })
}

{
  const session = {
    ...createInitialSession(),
    selectedTrainId: '314',
  }
  const setSession = applySignalRouteSetSession(session, signal('S700'), 'Route R700_608')

  assert.deepEqual(getSignalRouteSetLabels('S700', setSession.lineMap), ['Route R700_608'])
  assert.deepEqual(getSignalRouteSetLabels('S709', setSession.lineMap), [])
  assert.equal(setSession.selectedTrainId, '314')
  assert.equal(setSession.timetableRows.find((row) => row.train === '314')?.state, 'R')
  assert.equal(setSession.eventRows[0].message.includes('Route R700_608 set from S700'), true)

  const unsetSession = applySignalRouteUnsetSession(setSession, signal('S700'), 'Route R700_608')

  assert.deepEqual(getSignalRouteSetLabels('S700', unsetSession.lineMap), [])
  assert.deepEqual(getSignalRouteSetLabels('S709', unsetSession.lineMap), [])
  assert.equal(unsetSession.selectedTrainId, '314')
}

// Define Route Status box: about the selected row only, worded as on the client's
// window, and only once that row's command has taken effect.
{
  const row = { commandAvailable: true, fleetStatus: 'Not Fleet' as const, lastCommand: null, routeLabel: 'Route R613_621', routeSet: false }

  assert.equal(getSignalRouteStatusText({ ...row, routeLabel: '' }), '')
  assert.equal(getSignalRouteStatusText(row), '', 'no command yet: blank, even if another route at the signal is set')
  assert.equal(getSignalRouteStatusText({ ...row, commandAvailable: false }), 'Route command unavailable')
  assert.equal(getSignalRouteStatusText({ ...row, lastCommand: { kind: 'Set', routeLabel: 'Route R613_617' } }), '', 'a command on another row')
  assert.equal(getSignalRouteStatusText({ ...row, lastCommand: { kind: 'Set', routeLabel: 'Route R613_621' } }), '', 'refused or not yet set')
  assert.equal(getSignalRouteStatusText({ ...row, lastCommand: { kind: 'Set', routeLabel: 'Route R613_621' }, routeSet: true }), 'Route Set\nCommand successful')
  assert.equal(getSignalRouteStatusText({ ...row, lastCommand: { kind: 'Unset', routeLabel: 'Route R613_621' } }), 'Route Unset\nCommand successful')
  assert.equal(getSignalRouteStatusText({ ...row, lastCommand: { kind: 'Unfleet', routeLabel: 'Route R613_621' }, routeSet: true }), 'Route Unfleet\nCommand successful')
  assert.equal(getSignalRouteStatusText({ ...row, fleetStatus: 'Fleet', lastCommand: { kind: 'Fleet', routeLabel: 'Route R613_621' }, routeSet: true }), 'Route Fleet\nCommand successful')
  assert.equal(getSignalRouteStatusText({ ...row, lastCommand: { kind: 'Fleet', routeLabel: 'Route R613_621' }, routeSet: true }), '', 'fleet not yet shown')
}

// After Unset, a route's crossover legs read unset (yellow), not set (white) and
// not blank; Unset of the S700 and S701 routes leaves no S610 legs set.
{
  const setSession = applySignalRouteSetSession({ ...createInitialSession(), selectedTrainId: '312' }, signal('S608'), 'Route R608_602')

  assert.equal(setSession.lineMap.routeSegments['rail-P606']?.status, 'SET')
  assert.equal(applySignalRouteUnsetSession(setSession, signal('S608'), 'Route R608_602').lineMap.routeSegments['rail-P606']?.status, 'UNSET')
}

for (const [signalLabel, routeLabel] of [['S700', 'Route R700_610'], ['S701', 'Route R701_709']]) {
  const setSession = applySignalRouteSetSession({ ...createInitialSession(), selectedTrainId: '312' }, signal(signalLabel), routeLabel)
  const unset = applySignalRouteUnsetSession(setSession, signal(signalLabel), routeLabel).lineMap.routeSegments

  ;['rail-652', 'rail-650', 'rail-P606', 'rail-614', 'rail-P610', 'rail-P615'].forEach((segmentId) => {
    assert.notEqual(unset[segmentId]?.status, 'SET', `${routeLabel}: ${segmentId} stays set after Unset`)
  })
  if (routeLabel === 'Route R700_610') {
    ;['rail-P700', 'rail-P701'].forEach((segmentId) => {
      assert.equal(unset[segmentId]?.status, 'UNSET', `${routeLabel}: ${segmentId} reads unset`)
    })
  }
}
