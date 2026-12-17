import { upsertTimetableRow } from '../scenarioWorkflow'
import { normalizeLineMapRuntimeState } from '../screens/line-map/lineMapRuntimeState'
import { SIGNAL_ROUTE_DEFINITIONS } from '../screens/line-map/routeDefinitions'
import { getSignalRouteCommandMarkerSegmentIds } from '../screens/line-map/scadaRouteState'
import { getLessonIdentity, isSameLesson } from '../runWindows'
import type { LessonIdentity } from '../runWindows'
import { findBlockClashes, getTrainOccupiedSegmentId } from '../screens/line-map/trainOccupancy'
import type { LineMapRouteSegmentState, OccSessionState, TrainState } from '../types'
import type { SimKeyedPatch, SimPatch, SimTrainPatch } from './types'

// The Line Map window runs the train simulation and reports what moved as a
// SimPatch. Only the fields listed here can travel in a patch; everything that
// is scored (tasks, evidence, door faults, ITAMA, holds by command) cannot.

const SIM_TRAIN_FIELDS = [
  'direction',
  'isMoving',
  'lineMapVisible',
  'occupancySegmentId',
  'scheduleNumber',
  'service',
  'status',
  'timetablePlayback',
  'trainNumber',
  'x',
  'y',
] as const satisfies ReadonlyArray<keyof TrainState>

type SimTrainField = (typeof SIM_TRAIN_FIELDS)[number]

function diffKeyed<T>(before: Record<string, T>, after: Record<string, T>): SimKeyedPatch<T> | undefined {
  const set: Record<string, T> = {}
  const remove: string[] = []

  Object.entries(after).forEach(([key, value]) => {
    if (before[key] !== value && JSON.stringify(before[key]) !== JSON.stringify(value)) {
      set[key] = value
    }
  })
  Object.keys(before).forEach((key) => {
    if (!(key in after)) {
      remove.push(key)
    }
  })

  if (Object.keys(set).length === 0 && remove.length === 0) {
    return undefined
  }

  return {
    ...(Object.keys(set).length > 0 ? { set } : {}),
    ...(remove.length > 0 ? { remove } : {}),
  }
}

function diffTrain(before: TrainState | undefined, after: TrainState): SimTrainPatch | undefined {
  if (before === after) {
    return undefined
  }

  const patch: SimTrainPatch = { id: after.id }
  const cleared: SimTrainPatch['cleared'] = []
  let changed = false

  SIM_TRAIN_FIELDS.forEach((field) => {
    if (before?.[field] === after[field]) {
      return
    }

    if (after[field] === undefined) {
      if (field === 'occupancySegmentId' && before?.[field] !== undefined) {
        cleared.push(field)
        changed = true
      }

      return
    }

    ;(patch as Record<SimTrainField, unknown>)[field] = after[field]
    changed = true
  })

  if (cleared.length > 0) {
    patch.cleared = cleared
  }

  return changed ? patch : undefined
}

export function createSimPatch(before: OccSessionState, after: OccSessionState): SimPatch | undefined {
  const patch: SimPatch = {}

  if (before.trains !== after.trains) {
    const beforeById = new Map(before.trains.map((train) => [train.id, train]))
    const trains = after.trains
      .map((train) => diffTrain(beforeById.get(train.id), train))
      .filter((train): train is SimTrainPatch => Boolean(train))

    if (trains.length > 0) {
      patch.trains = trains
    }
  }

  if (before.lineMap !== after.lineMap) {
    const beforeLineMap = normalizeLineMapRuntimeState(before.lineMap)
    const afterLineMap = normalizeLineMapRuntimeState(after.lineMap)
    const routeSegments = diffKeyed(beforeLineMap.routeSegments, afterLineMap.routeSegments)
    const platformDoorStates = diffKeyed(beforeLineMap.platformDoorStates, afterLineMap.platformDoorStates)

    if (routeSegments) {
      patch.routeSegments = routeSegments
    }

    if (platformDoorStates) {
      patch.platformDoorStates = platformDoorStates
    }
  }

  if (before.timetableRows !== after.timetableRows) {
    const rows = after.timetableRows.flatMap((row, index) => (
      before.timetableRows[index] !== row && before.timetableRows[index]?.state !== row.state
        ? [{ index, state: row.state, train: row.train }]
        : []
    ))

    if (rows.length > 0) {
      patch.timetableRows = rows
    }
  }


  return Object.keys(patch).length > 0 ? patch : undefined
}

function applyKeyed<T>(current: Record<string, T>, patch: SimKeyedPatch<T> | undefined) {
  if (!patch) {
    return current
  }

  const next = { ...current, ...(patch.set ?? {}) }

  ;(patch.remove ?? []).forEach((key) => {
    delete next[key]
  })

  return next
}

// Route grants (the Define Route markers) are set and unset by commands on
// the server only: no window's timetable update can take one away or add one.
const ROUTE_GRANT_MARKER_IDS: ReadonlySet<string> = new Set(SIGNAL_ROUTE_DEFINITIONS.flatMap((route) => getSignalRouteCommandMarkerSegmentIds(route)))

// Route rails held by a server-run train are not the window's to set or clear.
function withoutServerTrainSegments(
  current: Record<string, LineMapRouteSegmentState>,
  patch: SimKeyedPatch<LineMapRouteSegmentState> | undefined,
  serverTrainIds: ReadonlySet<string>,
): SimKeyedPatch<LineMapRouteSegmentState> | undefined {
  if (!patch) {
    return patch
  }

  const isServerTrain = (segment: LineMapRouteSegmentState | undefined) => Boolean(segment && serverTrainIds.has(segment.trainId))
  const isWindowKey = (key: string) => !ROUTE_GRANT_MARKER_IDS.has(key) && !isServerTrain(current[key])

  return {
    remove: (patch.remove ?? []).filter(isWindowKey),
    set: Object.fromEntries(Object.entries(patch.set ?? {}).filter(([key, value]) => isWindowKey(key) && !isServerTrain(value))),
  }
}

function pickSimTrainFields(patch: SimTrainPatch) {
  const fields: Partial<Pick<TrainState, SimTrainField>> = {}

  SIM_TRAIN_FIELDS.forEach((field) => {
    if (patch[field] !== undefined) {
      ;(fields as Record<SimTrainField, unknown>)[field] = patch[field]
    }
  })

  return fields
}

// serverTrainIds: trains the server runs (training-scenarios/trainMovement.ts,
// getServerControlledTrainIds). A patch never moves them or their routes: the
// server's own state wins, so a late or stale window cannot undo a move.
export function applySimPatch(session: OccSessionState, patch: SimPatch, serverTrainIds: ReadonlySet<string> = new Set()): OccSessionState {
  let next = session
  const trainPatches = (patch.trains ?? []).filter((train) => !serverTrainIds.has(train.id))

  if (trainPatches.length) {
    const patches = new Map(trainPatches.map((train) => [train.id, train]))
    const knownIds = new Set(session.trains.map((train) => train.id))
    const trains = session.trains.map((train) => {
      const trainPatch = patches.get(train.id)

      if (!trainPatch) {
        return train
      }

      const updated: TrainState = { ...train, ...pickSimTrainFields(trainPatch) }

      if (trainPatch.cleared?.includes('occupancySegmentId')) {
        updated.occupancySegmentId = undefined
      }

      return updated
    })
    // A scenario workflow can put a train on the map that the roster lacks.
    const added = trainPatches
      .filter((train) => !knownIds.has(train.id) && typeof train.x === 'number' && typeof train.y === 'number')
      .map((train): TrainState => ({
        direction: 'right',
        service: '',
        status: 'WAIT',
        x: 0,
        y: 0,
        ...pickSimTrainFields(train),
        id: train.id,
      }))

    next = { ...next, trains: [...trains, ...added] }
  }

  if (patch.routeSegments || patch.platformDoorStates) {
    const lineMap = normalizeLineMapRuntimeState(next.lineMap)

    next = {
      ...next,
      lineMap: {
        ...lineMap,
        platformDoorStates: applyKeyed(lineMap.platformDoorStates, patch.platformDoorStates),
        routeSegments: applyKeyed(lineMap.routeSegments, withoutServerTrainSegments(lineMap.routeSegments, patch.routeSegments, serverTrainIds)),
      },
    }
  }

  if (patch.timetableRows?.length) {
    let rows = [...next.timetableRows]

    patch.timetableRows.forEach(({ index, state, train }) => {
      if (typeof state !== 'string' || typeof train !== 'string') {
        return
      }

      const rowIndex = rows[index]?.train === train ? index : rows.findIndex((row) => row.train === train)

      if (rowIndex >= 0) {
        rows[rowIndex] = { ...rows[rowIndex], state }
      } else {
        rows = upsertTimetableRow(rows, train, state)
      }
    })
    next = { ...next, timetableRows: rows }
  }


  return next
}

// How the Line Map window that runs the trains sends what moved
// (useOccSession.ts). One patch on its way at a time. Each train's step is
// its own update, so every update made while a patch is on its way waits, in
// order; once that patch is answered they are all worked out on what the
// window then shows and sent as one patch. None is dropped (keeping only the
// latest lost other trains' steps: departures late, blocks skipped). Updates
// made for a lesson or run the window no longer shows are not sent.
export type SimulationUpdater = (current: OccSessionState) => OccSessionState

// What became of an update: worked out now ('ran'), kept until the patch on
// its way is answered ('queued', worked out then), or not this window's to
// send ('dropped': it does not run the trains).
export type SimulationDelivery = 'dropped' | 'queued' | 'ran'

export type SimulationHost = {
  // This window runs the trains now (the session's simulation owner).
  isOwner: () => boolean
  // What the window shows now (the server's state and its own unconfirmed commands).
  getDisplay: () => OccSessionState
  // Sends one patch; settles with the server's answer.
  send: (patch: SimPatch) => Promise<unknown>
}

export function createSimulationSender(host: SimulationHost) {
  let open = false
  let waiting: Array<{ identity: LessonIdentity; updater: SimulationUpdater }> = []

  const send = (updaters: readonly SimulationUpdater[]) => {
    const current = host.getDisplay()
    const next = updaters.reduce((state, updater) => updater(state), current)
    const patch = next === current ? undefined : createSimPatch(current, next)

    if (!patch) {
      return
    }

    open = true

    const answered = () => {
      const shown = getLessonIdentity(host.getDisplay())
      const due = waiting.filter((item) => isSameLesson(item.identity, shown)).map((item) => item.updater)

      open = false
      waiting = []

      if (due.length > 0 && host.isOwner()) {
        send(due)
      }
    }

    void host.send(patch).then(answered, answered)
  }

  return (updater: SimulationUpdater): SimulationDelivery => {
    if (!host.isOwner()) {
      return 'dropped'
    }

    if (open) {
      waiting.push({ identity: getLessonIdentity(host.getDisplay()), updater })
      return 'queued'
    }

    send([updater])
    return 'ran'
  }
}

// One train per block, checked on the server for every window update (the
// window's own playback waits for a clear block; this catches an update
// worked out on an older picture, or two windows). A train the update would
// put on a block another train holds stays where it was, with its rails; the
// rest of the update stands. Nothing is hidden or removed.
export function keepOneTrainPerBlock(before: OccSessionState, after: OccSessionState): OccSessionState {
  const known = new Set(findBlockClashes(before.trains).map((clash) => clash.trainIds.join('|')))
  const beforeById = new Map(before.trains.map((train) => [train.id, train]))
  const moved = (train: TrainState) => {
    const was = beforeById.get(train.id)

    return !was
      || was.lineMapVisible !== train.lineMapVisible
      || getTrainOccupiedSegmentId(was) !== getTrainOccupiedSegmentId(train)
  }
  const kept = new Set<string>()
  let trains = after.trains

  for (;;) {
    const byId = new Map(trains.map((train) => [train.id, train]))
    const stay = findBlockClashes(trains)
      .filter((clash) => !known.has(clash.trainIds.join('|')))
      .flatMap((clash) => clash.trainIds.filter((trainId) => !kept.has(trainId) && beforeById.has(trainId) && moved(byId.get(trainId)!)).slice(-1))

    if (stay.length === 0) {
      break
    }

    stay.forEach((trainId) => kept.add(trainId))
    trains = trains.map((train) => (kept.has(train.id) ? beforeById.get(train.id)! : train))
  }

  if (kept.size === 0) {
    return after
  }

  const beforeLineMap = normalizeLineMapRuntimeState(before.lineMap)
  const afterLineMap = normalizeLineMapRuntimeState(after.lineMap)
  const routeSegments = { ...afterLineMap.routeSegments }

  new Set([...Object.keys(beforeLineMap.routeSegments), ...Object.keys(afterLineMap.routeSegments)]).forEach((segmentId) => {
    const was = beforeLineMap.routeSegments[segmentId]
    const now = afterLineMap.routeSegments[segmentId]

    if (was === now || !(kept.has(was?.trainId ?? '') || kept.has(now?.trainId ?? ''))) {
      return
    }

    if (was) {
      routeSegments[segmentId] = was
    } else {
      delete routeSegments[segmentId]
    }
  })

  return { ...after, lineMap: { ...afterLineMap, routeSegments }, trains }
}
