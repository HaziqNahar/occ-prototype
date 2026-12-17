import assert from 'node:assert/strict'
import { createInitialSession } from '../../src/sessionState'
import {
  createAllowedTimetablePlaybackPlans,
  createTimetableMovementAuthoritiesForRows,
  createTimetableMovementAuthorities,
} from '../../src/screens/line-map/timetableMovementAuthority'
import type { OccSessionState, TimetableRow } from '../../src/types'

function timetableRow(overrides: Partial<TimetableRow> = {}): TimetableRow {
  return {
    state: 'RUN',
    train: '312',
    sched: '001',
    originPoint: 'PGC',
    originTime: '10:00:00',
    selectedStation: '',
    stationPoint: 'SKG',
    stationTime: '10:05:00',
    dwell: '',
    run: 'SB',
    destinationPoint: 'RT2D',
    destinationTime: '10:20:00',
    revision: '',
    speed: '',
    ...overrides,
  }
}

function sessionWithRows(rows: TimetableRow[]): OccSessionState {
  return {
    ...createInitialSession(),
    timetableRows: rows,
  }
}

{
  const session = sessionWithRows([timetableRow()])
  const [authority] = createTimetableMovementAuthorities(session, {}, new Date('2026-01-01T10:06:00+08:00'))

  assert.ok(authority)
  assert.equal(authority.allowed, true)
  assert.equal(authority.blockedReason, undefined)
  assert.equal(authority.trainId, '312')
  assert.equal(authority.scheduleNumber, '001')
  assert.equal(authority.stationRouteId, 'timetable-pgc-skg-to-rt2-depot')
  assert.equal(authority.routeMode, 'OCCA')
  assert.equal(authority.panelCode, 'SKG')
  assert.equal(authority.from, 'PGC')
  assert.equal(authority.to, 'RT2_DEPOT')
  assert.deepEqual(authority.via, ['SKG'])
  assert.equal(authority.firstRail, 'rail-1109')
  assert.equal(authority.lastRail, 'rail-652')
  assert.equal(authority.currentRail, authority.plan.steps[authority.currentStepIndex].segmentId)
  assert.equal(authority.nextRail, authority.plan.steps[authority.nextStepIndex ?? authority.currentStepIndex].segmentId)
  assert.deepEqual(createAllowedTimetablePlaybackPlans(session, {}, new Date('2026-01-01T10:06:00+08:00')), [authority.plan])
}

{
  const session = sessionWithRows([timetableRow()])
  const [authority] = createTimetableMovementAuthorities(session, { SKG: 'OCCM' }, new Date('2026-01-01T10:06:00+08:00'))

  assert.ok(authority)
  assert.equal(authority.allowed, false)
  assert.equal(authority.routeMode, 'OCCM')
  assert.equal(authority.blockedReason, 'SKG route mode is OCCM/manual')
  assert.deepEqual(createAllowedTimetablePlaybackPlans(session, { SKG: 'OCCM' }, new Date('2026-01-01T10:06:00+08:00')), [])
}

{
  const baseSession = sessionWithRows([timetableRow()])
  const session = {
    ...baseSession,
    trains: baseSession.trains.map((train) => (
      train.id === '312'
        ? {
            ...train,
            itamaStatus: 'NOT_GRANTED' as const,
            lineMapVisible: false,
          }
        : train
    )),
  }
  const [authority] = createTimetableMovementAuthorities(session, {}, new Date('2026-01-01T10:06:00+08:00'))

  assert.ok(authority)
  assert.equal(authority.allowed, false)
  assert.equal(authority.blockedReason, 'Train 312 ITAMA is not granted')
  assert.deepEqual(createAllowedTimetablePlaybackPlans(session, {}, new Date('2026-01-01T10:06:00+08:00')), [])
}

{
  const baseSession = sessionWithRows([timetableRow()])
  const session = {
    ...baseSession,
    trains: baseSession.trains.map((train) => (
      train.id === '312'
        ? {
            ...train,
            lineMapVisible: false,
            readinessMode: 'MAINLINE_OFF_SERVICE' as const,
          }
        : train
    )),
  }
  const [authority] = createTimetableMovementAuthorities(session, {}, new Date('2026-01-01T10:06:00+08:00'))

  assert.ok(authority)
  assert.equal(authority.allowed, false)
  assert.equal(authority.blockedReason, 'Train 312 readiness is not Mainline Service')
  assert.deepEqual(createAllowedTimetablePlaybackPlans(session, {}, new Date('2026-01-01T10:06:00+08:00')), [])
}

{
  const session = {
    ...sessionWithRows([timetableRow()]),
    trains: [
      {
        direction: 'left',
        id: '999',
        lineMapVisible: true,
        occupancySegmentId: 'rail-1109',
        service: 'SB',
        status: 'RUN',
        timetablePlayback: true,
        x: 0,
        y: 0,
      },
    ],
  }
  const [authority] = createTimetableMovementAuthorities(session, {}, new Date('2026-01-01T10:00:00+08:00'))

  assert.ok(authority)
  assert.equal(authority.allowed, true)
  assert.equal(authority.blockedReason, undefined)
  assert.deepEqual(createAllowedTimetablePlaybackPlans(session, {}, new Date('2026-01-01T10:00:00+08:00')), [authority.plan])
}

{
  const [authority] = createTimetableMovementAuthoritiesForRows([
    timetableRow({
      destinationPoint: 'HBF',
      destinationTime: '10:20:00',
      originPoint: 'PGC',
      originTime: '10:00:00',
      stationPoint: 'PGLS',
    }),
  ], {}, new Date('2026-01-01T10:02:00+08:00'))

  assert.ok(authority)
  assert.equal(authority.currentRail, 'rail-1102', 'left PGC at its 10:00 departure, not 13.5 s later (B1)')
  assert.equal(authority.allowed, true)
  assert.equal(authority.blockedReason, undefined)
}

{
  const session = {
    ...sessionWithRows([
      timetableRow({
        destinationPoint: 'PGCN',
        destinationTime: '05:38:13',
        originPoint: 'HBFN',
        originTime: '05:01:00',
        run: 'NB',
        sched: '1000',
        stationPoint: 'SKG',
        stationTime: '05:33:20',
        train: '301',
      }),
    ]),
    trains: [
      {
        direction: 'right',
        id: '314',
        lineMapVisible: true,
        occupancySegmentId: 'rail-705',
        service: 'NB',
        status: 'WAIT',
        timetablePlayback: false,
        x: 0,
        y: 0,
      },
    ],
  }
  // On time after its 05:33:20 SKG departure (B1: no 13.5 s lag added after the SKG stop).
  const [authority] = createTimetableMovementAuthorities(session, {}, new Date('2026-01-01T05:34:45+08:00'))

  assert.ok(authority)
  assert.equal(authority.trainId, '301')
  assert.equal(authority.currentRail, 'rail-703')
  assert.equal(authority.nextRail, 'rail-705')
  assert.equal(authority.allowed, true)
  assert.equal(authority.blockedReason, undefined)
}
