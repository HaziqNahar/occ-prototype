import { MAP_SECTION_OFFSETS, platformData } from '../screens/line-map/model'
import { findBlockClashes } from '../screens/line-map/trainOccupancy'
import type { OccSessionState, TrainState } from '../types'

// Where a fault scenario happens: the train held at a station platform, on one bound.
// Trainers get a random location each run so trainees cannot learn the answer.
export type FaultLocation = {
  station: string
  track: 'NB' | 'SB'
  trainId: string
}

// Fault scenarios happen in the training area, Sengkang to Punggol.
export const FAULT_STATIONS = ['SKG', 'PGL', 'PGC'] as const

// Train 317 already sits at BGK northbound on the line map; used when no location is chosen.
export const DEFAULT_FAULT_LOCATION: FaultLocation = { station: 'BGK', track: 'NB', trainId: '317' }

// Train marker rows on the line map: northbound runs along the top track,
// southbound along the bottom track, which sits slightly lower in the middle sections.
const NORTHBOUND_TRAIN_Y = 205

function getSouthboundTrainY(x: number) {
  return x >= MAP_SECTION_OFFSETS.section02 && x < MAP_SECTION_OFFSETS.section04 ? 512 : 508
}

export function resolveFaultText(text: string, location?: Partial<FaultLocation>) {
  return text
    .replaceAll('{train}', location?.trainId ?? 'the train')
    .replaceAll('{station}', location?.station ?? 'the station')
    .replaceAll(' {bound}', location?.track ? ` ${location.track}` : '')
    .replaceAll('{bound}', location?.track ?? '')
}

export function pickRandomFaultLocation(session: OccSessionState, random: () => number = Math.random): FaultLocation {
  const pick = <T,>(items: readonly T[]) => items[Math.min(items.length - 1, Math.floor(random() * items.length))]
  // Prefer a train that is not already running on the map, so nothing jumps across it.
  const idleTrains = session.trains.filter((train) => train.lineMapVisible !== true && !train.isMoving)
  const train = pick(idleTrains.length > 0 ? idleTrains : session.trains)

  return {
    station: pick(FAULT_STATIONS),
    track: random() < 0.5 ? 'NB' : 'SB',
    trainId: train?.id ?? DEFAULT_FAULT_LOCATION.trainId,
  }
}

// now: the server instant the fault happens (the run's Start).
function getFaultTrainPoint(location: Pick<FaultLocation, 'station' | 'track'>) {
  const platform = platformData.find((item) => item.code === location.station)

  if (!platform) {
    return undefined
  }

  const x = platform.x + 4

  return { x, y: location.track === 'NB' ? NORTHBOUND_TRAIN_Y : getSouthboundTrainY(x) }
}

// The train already standing on the fault platform's block, if any. One train
// per block: the fault then happens to that train where it stands, rather than
// a second train being put down on top of it.
export function findFaultPlatformTrain(trains: readonly TrainState[], location: FaultLocation): string | undefined {
  const point = getFaultTrainPoint(location)

  if (!point) {
    return undefined
  }

  const probe: TrainState = { direction: 'right', id: `fault:${location.trainId}`, lineMapVisible: true, service: location.track, status: 'HOLD', x: point.x, y: point.y }
  const others = trains.filter((train) => train.id !== location.trainId)

  return findBlockClashes([probe, ...others]).find((clash) => clash.trainIds[0] === probe.id)?.trainIds[1]
}

export function placeFaultTrain(trains: TrainState[], location: FaultLocation, now: number): TrainState[] {
  const point = getFaultTrainPoint(location)

  if (!point) {
    return trains
  }

  const { x } = point

  return trains.map((train) => (
    train.id === location.trainId
      ? {
          ...train,
          direction: location.track === 'NB' ? 'right' as const : 'left' as const,
          // The fault stops the train at the platform: it runs late from now.
          heldSince: now,
          isMoving: false,
          lateSeconds: undefined,
          lineMapVisible: true,
          occupancySegmentId: undefined,
          service: location.track,
          status: 'HOLD' as const,
          timetablePlayback: false,
          x,
          y: location.track === 'NB' ? NORTHBOUND_TRAIN_Y : getSouthboundTrainY(x),
        }
      : train
  ))
}
