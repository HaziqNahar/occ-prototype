import type { TimetableRow, TrainState } from '../../types'
import { getForwardTimetableDurationSeconds, parseTimetableSeconds } from './timetableServiceState'

// PGC turnbacks (B3). A train that ends its northbound trip at a PGC platform
// stands there, on the same platform, until its next southbound trip leaves
// it: the Weekday_03 PDFs pair every PGC arrival with the same train's next
// departure from the same platform, 60 to 374 s later. Photo 20260226_102309
// (Line 04, 10:23:08): trains stand at PGCN and PGCS together.

export const PGC_PLATFORM_SEGMENT_IDS: Readonly<Record<'PGCN' | 'PGCS', string>> = {
  PGCN: 'rail-1109',
  PGCS: 'rail-1108',
}

// The arrival and the next departure are one turnback only if the departure
// is the train's next trip; half an hour is far above the longest planned
// turnback (374 s) and well below the gap to any later trip.
const TURNBACK_SEARCH_SECONDS = 30 * 60

function getPgcPlatformAtSegment(segmentId: string | undefined) {
  return (Object.keys(PGC_PLATFORM_SEGMENT_IDS) as ('PGCN' | 'PGCS')[])
    .find((platform) => PGC_PLATFORM_SEGMENT_IDS[platform] === segmentId)
}

// The southbound row a train at a PGC platform turns back on, or undefined:
// its current trip (schedule number) ended at this platform, and the same
// train's next southbound trip from this platform starts within the search.
export function getPgcTurnbackDepartureRow(
  rows: readonly TimetableRow[],
  train: Pick<TrainState, 'id' | 'occupancySegmentId' | 'scheduleNumber'>,
): TimetableRow | undefined {
  const platform = getPgcPlatformAtSegment(train.occupancySegmentId)

  if (!platform || !train.scheduleNumber) {
    return undefined
  }

  const arrival = rows.find((row) => (
    row.train === train.id
    && row.sched === train.scheduleNumber
    && row.run === 'NB'
    && row.destinationPoint.trim().toUpperCase() === platform
  ))
  const arrivalSeconds = arrival ? parseTimetableSeconds(arrival.destinationTime) : undefined

  if (arrivalSeconds === undefined) {
    return undefined
  }

  return rows
    .filter((row) => row.train === train.id && row.run === 'SB' && row.originPoint.trim().toUpperCase() === platform)
    .map((row) => ({ row, seconds: parseTimetableSeconds(row.originTime) }))
    .filter((entry): entry is { row: TimetableRow; seconds: number } => entry.seconds !== undefined)
    .map((entry) => ({ ...entry, wait: getForwardTimetableDurationSeconds(arrivalSeconds, entry.seconds) }))
    .filter((entry) => entry.wait <= TURNBACK_SEARCH_SECONDS)
    .sort((left, right) => left.wait - right.wait)[0]?.row
}

// Whether a train stands at a PGC platform waiting for its turnback trip: it
// stays on the map and on its platform through the dwell.
export function isTrainAtPgcTurnback(rows: readonly TimetableRow[], train: TrainState) {
  return train.lineMapVisible === true
    && train.isMoving !== true
    && Boolean(getPgcTurnbackDepartureRow(rows, train))
}

// Trains standing at a PGC platform at a time of day: their northbound trip
// has ended there and the same train's southbound trip from that platform has
// not left yet (the pairing above). Used wherever the timetable is put on the
// map part-way through the day, so a lesson starts with them in place.
export function getPgcTurnbackStandingTrains(rows: readonly TimetableRow[], nowSeconds: number) {
  return rows.flatMap((arrival) => {
    const platform = arrival.destinationPoint.trim().toUpperCase()

    if (arrival.run !== 'NB' || (platform !== 'PGCN' && platform !== 'PGCS')) {
      return []
    }

    const segmentId = PGC_PLATFORM_SEGMENT_IDS[platform]
    const arrivalSeconds = parseTimetableSeconds(arrival.destinationTime)
    const departure = getPgcTurnbackDepartureRow(rows, { id: arrival.train, occupancySegmentId: segmentId, scheduleNumber: arrival.sched })
    const departureSeconds = departure ? parseTimetableSeconds(departure.originTime) : undefined

    if (arrivalSeconds === undefined || departureSeconds === undefined) {
      return []
    }

    const sinceArrival = getForwardTimetableDurationSeconds(arrivalSeconds, nowSeconds % 86400)
    const turnback = getForwardTimetableDurationSeconds(arrivalSeconds, departureSeconds)

    return sinceArrival < turnback
      ? [{ scheduleNumber: arrival.sched, segmentId, trainId: arrival.train }]
      : []
  })
}
