import { lowerSignals, upperSignals } from '../screens/line-map/model'
import {
  clearLineMapSignalTrackState,
  updateLineMapSignalTrackState,
} from '../screens/line-map/lineMapRouteState'
import { getDefinedSignalRouteByLabel } from '../screens/line-map/routeDefinitions'
import { getSignalRouteSetLabels } from '../screens/line-map/signalRouteState'
import type { LineMapRuntimeState, OccSessionState, RouteFleetStatus } from '../types'
import type { TrainingScenarioKind } from './types'

// Fleet routes are session state, so every monitor shows the same Fleet status
// and a new run or a reset clears them.

// Client pre-condition: "All respective routes are FLEET". These routes start
// Set + Fleet when the scenario loads, so the trainee can Unfleet then Unset them
// (Train Launch steps 7-8, Train Withdrawal steps 9-10).
export const SCENARIO_START_FLEET_ROUTES: Partial<Record<TrainingScenarioKind, readonly string[]>> = {
  TRAIN_LAUNCH: ['Route R613_617'],
  TRAIN_WITHDRAWAL: ['Route R608_600'],
}

function findRouteSignal(routeLabel: string) {
  const signalLabel = getDefinedSignalRouteByLabel(routeLabel)?.signalLabel

  return signalLabel
    ? [...upperSignals, ...lowerSignals].find((signal) => signal.label === signalLabel)
    : undefined
}

function isRouteSet(lineMap: LineMapRuntimeState, routeLabel: string) {
  const signal = findRouteSignal(routeLabel)

  return Boolean(signal && getSignalRouteSetLabels(signal.label, lineMap).includes(routeLabel))
}

function getFleetRouteLabels(statuses: OccSessionState['routeFleetStatuses']) {
  return Object.entries(statuses ?? {})
    .filter(([, status]) => status === 'Fleet')
    .map(([routeLabel]) => routeLabel)
}

// A fleeted route belongs to no train.
export function setFleetRoute(lineMap: LineMapRuntimeState, routeLabel: string): LineMapRuntimeState {
  const signal = findRouteSignal(routeLabel)

  return signal ? updateLineMapSignalTrackState(lineMap, signal, { id: '' }, 'SET', routeLabel) : lineMap
}

export function isFleetControlAvailable(signalLabel: string, routeLabel: string) {
  const routeDefinition = getDefinedSignalRouteByLabel(routeLabel)

  return Boolean(routeDefinition && routeDefinition.signalLabel === signalLabel && !routeDefinition.fleetControlDisabled)
}

export function setRouteFleetStatus(
  current: OccSessionState,
  routeLabel: string,
  status: RouteFleetStatus,
): OccSessionState {
  return {
    ...current,
    routeFleetStatuses: {
      ...current.routeFleetStatuses,
      [routeLabel]: status,
    },
  }
}

// A new run starts without the previous run's fleeted routes.
export function clearRunFleetRoutes(current: OccSessionState): OccSessionState {
  const lineMap = getFleetRouteLabels(current.routeFleetStatuses).reduce((nextLineMap, routeLabel) => {
    const signal = findRouteSignal(routeLabel)

    return signal && isRouteSet(nextLineMap, routeLabel)
      ? clearLineMapSignalTrackState(nextLineMap, signal, routeLabel)
      : nextLineMap
  }, current.lineMap)

  return {
    ...current,
    lineMap,
    routeFleetStatuses: {},
  }
}

export function applyScenarioStartFleetRoutes(current: OccSessionState, kind: TrainingScenarioKind): OccSessionState {
  const routeLabels = SCENARIO_START_FLEET_ROUTES[kind] ?? []

  return routeLabels.reduce((next, routeLabel) => setRouteFleetStatus({
    ...next,
    lineMap: setFleetRoute(next.lineMap, routeLabel),
  }, routeLabel, 'Fleet'), current)
}

// The server clears signal routes when it restarts; a route that was Set and
// Fleet before stays set.
export function keepFleetedRoutesSet(
  before: LineMapRuntimeState,
  after: LineMapRuntimeState,
  statuses: OccSessionState['routeFleetStatuses'],
): LineMapRuntimeState {
  return getFleetRouteLabels(statuses)
    .filter((routeLabel) => isRouteSet(before, routeLabel))
    .reduce((lineMap, routeLabel) => setFleetRoute(lineMap, routeLabel), after)
}
