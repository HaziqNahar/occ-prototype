import type { LineMapRuntimeState, RouteFleetStatus } from '../../types'
import type { LineMapSignalData } from './model'
import {
  getDefinedSignalRoute,
  getDefinedSignalRoutes,
  type SignalRouteDefinition,
} from './routeDefinitions'
import { getSharedTrackSegmentIds } from './trainOccupancy'

export function getSignalTrackSegmentId(signal: Pick<LineMapSignalData, 'x'>) {
  return `track:${Math.round(signal.x)}`
}

export function getSignalRouteLabels(signalLabel: string) {
  return getDefinedSignalRoutes(signalLabel).map((route) => route.routeLabel)
}

export function getSignalRouteCommandLabels(signalLabel: string) {
  return getDefinedSignalRoutes(signalLabel)
    .filter(isSignalRouteDefinitionCommandable)
    .map((route) => route.routeLabel)
}

export function getSignalRouteFleetControlDisabledLabels(signalLabel: string) {
  return getDefinedSignalRoutes(signalLabel)
    .filter((route) => route.fleetControlDisabled)
    .map((route) => route.routeLabel)
}

export function getSignalRouteDefinition(signalLabel: string, routeLabel: string): SignalRouteDefinition | undefined {
  return getDefinedSignalRoute(signalLabel, routeLabel)
}

export function isSignalRouteDefinitionCommandable(
  routeDefinition: SignalRouteDefinition | undefined,
): routeDefinition is SignalRouteDefinition {
  return Boolean(
    routeDefinition
    && !routeDefinition.pendingImplementation
    && routeDefinition.commandSegmentIds.length > 0
    && routeDefinition.commandStateSegmentIds.length > 0
    && routeDefinition.realSegmentIds.length > 0,
  )
}

export function getSignalRouteCommandStateSegmentIds(signalLabel: string, routeLabel: string) {
  return getSignalRouteDefinition(signalLabel, routeLabel)?.commandStateSegmentIds ?? []
}

export function getSignalRouteStateIds(signal: Pick<LineMapSignalData, 'label' | 'x'>) {
  return [
    getSignalTrackSegmentId(signal),
    ...getDefinedSignalRoutes(signal.label).flatMap((route) => route.commandStateSegmentIds),
  ]
}

export function getSignalRouteSetLabels(signalLabel: string, lineMap: LineMapRuntimeState) {
  return getSignalRouteLabels(signalLabel).filter((routeLabel) => (
    getSignalRouteCommandStateSegmentIds(signalLabel, routeLabel)
      .some((segmentId) => isSignalRouteCommandState(lineMap.routeSegments[segmentId]))
  ))
}

export function isLineMapRouteSegmentActive(state: LineMapRuntimeState['routeSegments'][string] | undefined) {
  return Boolean(state && ['DISPATCHED', 'HELD', 'SET'].includes(state.status))
}

export function isSignalRouteCommandState(state: LineMapRuntimeState['routeSegments'][string] | undefined) {
  return Boolean(isLineMapRouteSegmentActive(state) && state && (state.trainId || state.updatedAt > 0))
}

// A signal lamp is red only while a train has passed it and is still in the
// section it protects: a train's head block (the one block drawn red for it,
// lineMapRouteState.ts getTrainHeadSegmentIds) is the first section past the
// signal on one of its routes. Otherwise the lamp is white, route set or not
// (Haziq, 17 Dec 2026: "it should only be red when the train pass").
// A Set + Fleet route keeps its signal white, also while a train is in the
// first block past it. SBST 150031 05:14 (clock about 14:48:19): train 013 in
// 617 and 619, S619 white on R619_701 (fleeted from 02:20).
// Display only: no rule, check or movement reads the lamp.
export function getSignalRouteLampTone(
  signal: Pick<LineMapSignalData, 'label' | 'x'>,
  lineMap: LineMapRuntimeState,
  routeFleetStatuses?: Readonly<Record<string, RouteFleetStatus>>,
  trainHeadSegmentIds: ReadonlySet<string> = new Set(),
): 'red' | 'white' {
  const routes = getDefinedSignalRoutes(signal.label)

  if (routes.some((route) => isSignalRouteFleetSet(route, lineMap, routeFleetStatuses))) {
    return 'white'
  }

  return routes.some((route) => isFirstSectionPastSignalOccupied(route, trainHeadSegmentIds)) ? 'red' : 'white'
}

function isFirstSectionPastSignalOccupied(route: SignalRouteDefinition, trainHeadSegmentIds: ReadonlySet<string>) {
  const [firstSegmentIdPast] = getRealSegmentIdsPastSignal(route)

  return Boolean(firstSegmentIdPast)
    && [...getSharedTrackSegmentIds(firstSegmentIdPast!)].some((segmentId) => trainHeadSegmentIds.has(segmentId))
}

function isSignalRouteFleetSet(
  route: SignalRouteDefinition,
  lineMap: LineMapRuntimeState,
  routeFleetStatuses: Readonly<Record<string, RouteFleetStatus>> | undefined,
) {
  return routeFleetStatuses?.[route.routeLabel] === 'Fleet' && Boolean(getSignalRouteMarkerGrant(route, lineMap))
}

// A route set by command (its route marker).
function getSignalRouteMarkerGrant(route: SignalRouteDefinition, lineMap: LineMapRuntimeState) {
  return getSignalRouteMarkerIds(route)
    .map((segmentId) => lineMap.routeSegments[segmentId])
    .find(isSignalRouteCommandState)
}

function getSignalRouteMarkerIds(route: SignalRouteDefinition) {
  const realSegmentIds = new Set<string>(route.realSegmentIds)

  return route.commandStateSegmentIds.filter((segmentId) => !realSegmentIds.has(segmentId))
}

// realSegmentIds mostly start with the section in rear of the signal (where
// the train stands), then the first section past it. A route whose list
// starts past the signal names that section (R704_700: 712).
function getRealSegmentIdsPastSignal(route: SignalRouteDefinition): readonly string[] {
  const firstPastIndex = route.firstSectionPastSignalId
    ? route.realSegmentIds.indexOf(route.firstSectionPastSignalId)
    : 1

  return firstPastIndex < 0 ? [] : route.realSegmentIds.slice(firstPastIndex)
}
