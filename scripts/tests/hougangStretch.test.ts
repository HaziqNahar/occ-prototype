import assert from 'node:assert/strict'
import { createNelTimetableRows } from '../../src/data/nelTimetable'
import { resolveTimetableRailPath } from '../../src/screens/line-map/timetablePathResolver'
import {
  createTimetablePlaybackPlans,
  parseTimetableSeconds,
} from '../../src/screens/line-map/timetablePlayback'
import type { TimetableRow } from '../../src/types'

// The simulated stretch runs from Hougang (HGN) to Punggol Coast: a through
// train appears where the timetable puts it between HGN and PGC, a southbound
// train runs on past SKG and BGK and leaves the map at HGN.
const rows = createNelTimetableRows({ timetable: 'NEL_OTES_Weekday_03' })
const at = (time: string) => new Date(`2026-01-01T${time}+08:00`)

function row(overrides: Partial<TimetableRow>): TimetableRow {
  return {
    destinationPoint: 'PGCN',
    destinationTime: '7:20:00',
    dwell: '0:35',
    minDwell: 'Y',
    originPoint: 'HBFS',
    originTime: '6:40:00',
    revision: 'Y',
    run: 'NB',
    runTime: '2:21',
    sched: '1',
    selectedStation: 'SKG',
    speed: 'Y',
    state: '',
    stationPoint: 'SKG',
    stationTime: '7:10:00',
    train: '999',
    ...overrides,
  }
}

// A northbound through train: HGN 258 s before its SKG time, BGK 118 s before.
{
  const northbound = row({})
  const stationSeconds = parseTimetableSeconds('7:10:00')!

  assert.equal(createTimetablePlaybackPlans([northbound], at('07:05:41')).length, 0, 'not on the map before HGN')

  const atHgn = createTimetablePlaybackPlans([northbound], at('07:05:42'))[0]

  assert.ok(atHgn)
  assert.equal(atHgn.stationRouteId, 'timetable-hgn-through-to-pgc-upper-mainline')
  assert.equal(atHgn.from, 'HGN')
  assert.equal(atHgn.steps[atHgn.firstStepIndex].segmentId, 'rail-521', 'appears on the HGN NB platform')
  assert.equal(atHgn.endSeconds, parseTimetableSeconds('7:20:00'))

  const bgkStop = atHgn.platformStops.find((stop) => stop.platformCode === 'BGK')!
  const skgStop = atHgn.platformStops.find((stop) => stop.platformCode === 'SKG')!

  assert.equal(atHgn.steps[bgkStop.stepIndex].segmentId, 'rail-607')
  assert.equal(atHgn.steps[skgStop.stepIndex].segmentId, 'rail-617')
  // Timed at BGK (arrival) and at SKG (the row's time).
  assert.equal(atHgn.stepSignedOffsetsMs[bgkStop.stepIndex], (stationSeconds - 35 - 88 - 30 - parseTimetableSeconds('7:05:42')!) * 1000)
  // The row's SKG time is the departure: it arrives the row's dwell (0:35) before.
  assert.equal(Math.round(atHgn.stepSignedOffsetsMs[skgStop.stepIndex]), (stationSeconds - 35 - parseTimetableSeconds('7:05:42')!) * 1000)

  // Between HGN and SKG a minute later: placed on the stretch, not yet at SKG.
  const between = createTimetablePlaybackPlans([northbound], at('07:08:30'))[0]

  assert.ok(between.firstStepIndex > bgkStop.stepIndex && between.firstStepIndex < skgStop.stepIndex)
}

// A southbound through train runs on past SKG and BGK and ends at HGN.
{
  const southbound = row({
    destinationPoint: 'HBFS',
    destinationTime: '7:40:00',
    originPoint: 'PGCS',
    originTime: '7:04:00',
    run: 'SB',
    runTime: '1:33',
    stationTime: '7:09:00',
  })
  const plan = createTimetablePlaybackPlans([southbound], at('07:09:30'))[0]

  assert.ok(plan)
  assert.equal(plan.stationRouteId, 'timetable-pgc-to-hgn-lower-mainline')
  assert.equal(plan.to, 'HGN')
  assert.equal(plan.steps.at(-1)?.segmentId, 'rail-518', 'leaves the map at the HGN SB platform')
  // SKG time + 93 (to BGK) + 30 (BGK dwell) + 103 (to HGN): the schedule
  // pages (2000: SKG 5:45:11, BGK 5:46:44 to 5:47:14, HGN 5:48:57).
  assert.equal(plan.endSeconds, parseTimetableSeconds('7:09:00')! + 226)
  assert.equal(createTimetablePlaybackPlans([southbound], at('07:12:47')).length, 0)
  assert.equal(createTimetablePlaybackPlans([southbound], at('07:12:46')).length, 1)
}

// A southbound service that ends at SKG still ends there.
{
  const ends = row({
    destinationPoint: 'SKG',
    destinationTime: '7:09:00',
    originPoint: 'PGCN',
    run: 'SB',
    stationTime: '7:09:00',
  })

  assert.equal(resolveTimetableRailPath(ends)?.id, 'timetable-pgcn-to-skg', 'from PGCN, the platform the timetable names (B2)')
  assert.equal(createTimetablePlaybackPlans([ends], at('07:09:01')).length, 0)
}

// The real timetable at the 07:00 lesson start: through trains are on the
// stretch HGN-SKG (northbound) and nothing is placed west of HGN.
{
  const plans = createTimetablePlaybackPlans(rows, at('07:00:05'))
  const northbound = plans.filter((plan) => plan.service === 'NB' && plan.from === 'HGN')
  const hougangToSkg = northbound.filter((plan) => {
    const skgIndex = plan.platformStops.find((stop) => stop.platformCode === 'SKG')!.stepIndex

    return plan.firstStepIndex < skgIndex
  })

  assert.deepEqual(hougangToSkg.map((plan) => plan.trainId), ['312'], '312 is between BGK and SKG at 07:00:05')
  assert.equal(hougangToSkg[0].steps[hougangToSkg[0].firstStepIndex].segmentId, 'rail-611', 'on time, no hold lag (B1)')
  const later = createTimetablePlaybackPlans(rows, at('07:02:00')).find((plan) => plan.trainId === '314')

  assert.equal(later?.steps[later.firstStepIndex].segmentId, 'rail-601', '314 comes up from HGN')
  hougangToSkg.forEach((plan) => {
    assert.ok(plan.steps[plan.firstStepIndex].segmentId !== 'rail-617')
    assert.ok(plan.stepSignedOffsetsMs[plan.firstStepIndex] <= 0)
  })
  assert.equal(new Set(plans.map((plan) => plan.trainId)).size, plans.length, 'one plan per train')
}

console.log('hougangStretch tests passed')
