import assert from 'node:assert/strict'
import { createNelTimetableRows } from '../../src/data/nelTimetable'
import { getPgcTurnbackDepartureRow, PGC_PLATFORM_SEGMENT_IDS } from '../../src/screens/line-map/pgcTurnback'
import { parseTimetableSeconds, getForwardTimetableDurationSeconds } from '../../src/screens/line-map/timetableServiceState'
import { createInitialSession, clearInactiveTimetablePlaybackTrains } from '../../src/sessionState'

// B3: a train that ends its NB trip at a PGC platform stays there, on the same
// platform, until its SB trip leaves it (photo 20260226_102309, Line 04).
const rows = createNelTimetableRows()
const arrivals = rows.filter((row) => row.run === 'NB' && /^PGC[NS]$/.test(row.destinationPoint.trim().toUpperCase()))
let paired = 0
const waits: number[] = []

arrivals.forEach((arrival) => {
  const platform = arrival.destinationPoint.trim().toUpperCase() as 'PGCN' | 'PGCS'
  const departure = getPgcTurnbackDepartureRow(rows, {
    id: arrival.train,
    occupancySegmentId: PGC_PLATFORM_SEGMENT_IDS[platform],
    scheduleNumber: arrival.sched,
  })

  if (!departure) {
    return
  }

  paired += 1
  assert.equal(departure.originPoint.trim().toUpperCase(), platform, `${arrival.train} leaves from the platform it reached`)
  waits.push(getForwardTimetableDurationSeconds(parseTimetableSeconds(arrival.destinationTime)!, parseTimetableSeconds(departure.originTime)!))
})

console.log(`pgcTurnback: ${paired} of ${arrivals.length} PGC arrivals pair with a departure; wait ${Math.min(...waits)}-${Math.max(...waits)} s`)
assert.ok(paired >= arrivals.length - 5, 'nearly every PGC arrival turns back on the same platform')

// The wrong platform does not pair.
{
  const arrival = arrivals[0]
  const platform = arrival.destinationPoint.trim().toUpperCase() === 'PGCN' ? 'PGCS' : 'PGCN'

  assert.equal(getPgcTurnbackDepartureRow(rows, { id: arrival.train, occupancySegmentId: PGC_PLATFORM_SEGMENT_IDS[platform], scheduleNumber: arrival.sched }), undefined)
}

// The run-start cleanup leaves a turnback train on its platform.
{
  const arrival = arrivals.find((row) => getPgcTurnbackDepartureRow(rows, {
    id: row.train,
    occupancySegmentId: PGC_PLATFORM_SEGMENT_IDS[row.destinationPoint.trim().toUpperCase() as 'PGCN' | 'PGCS'],
    scheduleNumber: row.sched,
  }))!
  const segmentId = PGC_PLATFORM_SEGMENT_IDS[arrival.destinationPoint.trim().toUpperCase() as 'PGCN' | 'PGCS']
  const base = createInitialSession()
  const standing = {
    ...base,
    timetableRows: rows,
    trains: [
      ...base.trains.filter((train) => train.id !== arrival.train),
      { direction: 'right' as const, id: arrival.train, isMoving: false, lineMapVisible: true, occupancySegmentId: segmentId, scheduleNumber: arrival.sched, service: 'NB', status: 'WAIT' as const, timetablePlayback: true, x: 0, y: 0 },
    ],
  }
  const cleaned = clearInactiveTimetablePlaybackTrains(standing, new Set())
  const train = cleaned.trains.find((item) => item.id === arrival.train)

  assert.equal(train?.lineMapVisible, true, 'stays on the map through the turnback')
  assert.equal(train?.occupancySegmentId, segmentId, 'stays on its platform')

  const gone = clearInactiveTimetablePlaybackTrains({
    ...standing,
    trains: standing.trains.map((item) => item.id === arrival.train ? { ...item, occupancySegmentId: 'rail-1107' } : item),
  }, new Set())

  assert.equal(gone.trains.find((item) => item.id === arrival.train)?.lineMapVisible, false, 'a finished train elsewhere still leaves the map')
}
