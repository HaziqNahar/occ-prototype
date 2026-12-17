import assert from 'node:assert/strict'
import { createInitialSession } from '../../src/sessionState'
import type { OccSessionState, TimetableRow } from '../../src/types'
import {
  applyTimetablePlaybackCompletionSession,
  applyTimetablePlatformDoorPhaseSession,
  applyTimetablePlaybackRunStart,
  applyTimetablePlaybackStepSession,
  createAutomaticTimetablePlaybackPlans,
  createTimetablePlaybackPlanKey,
  createTimetablePlaybackRouteModeKey,
  createTimetablePlaybackRunKey,
  createTimetablePlaybackScopeKey,
  filterTimetableRowsForAutomaticMovement,
  pruneInactiveTimetablePlaybackPlanSchedules,
  scheduleTimetablePlaybackPlans,
  scheduleTimetablePlaybackRun,
  TIMETABLE_BLOCKED_RETRY_MS,
} from '../../src/screens/line-map/timetablePlaybackController'
import {
  SKG_TIMETABLE_LAUNCH_PLATFORM_STEP_INDEX,
} from '../../src/screens/line-map/trainMovementRoutes'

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
  const train = session.trains.find((currentTrain) => currentTrain.id === '312')

  assert.equal(train?.lineMapVisible, false)
  assert.notEqual(train?.x, 0)
}

{
  assert.equal(
    createTimetablePlaybackRouteModeKey({ SKG: 'OCCA', PGC: 'OCCM' }),
    'PGC:OCCM|SKG:OCCA',
  )
  assert.equal(
    createTimetablePlaybackRunKey('created', { SKG: 'OCCA' }, 3),
    'created:SKG:OCCA:3',
  )
  assert.equal(
    createTimetablePlaybackRunKey('created', { SKG: 'OCCA' }, 3, 'SKG:SB'),
    'created:SKG:OCCA:3:SKG:SB',
  )
  assert.equal(
    createTimetablePlaybackScopeKey('created', { SKG: 'OCCA' }),
    'created:SKG:OCCA',
  )
}

{
  const session = sessionWithRows([timetableRow()])
  const now = new Date('2026-01-01T10:06:00+08:00')

  assert.equal(createAutomaticTimetablePlaybackPlans(session, {}, now).length, 1)
  assert.equal(createAutomaticTimetablePlaybackPlans(session, { SKG: 'OCCM' }, now).length, 0)
}

{
  const rows = [
    timetableRow({ train: '312' }),
    timetableRow({ train: '314' }),
  ]

  assert.deepEqual(
    filterTimetableRowsForAutomaticMovement(rows, new Set(['312'])).map((row) => row.train),
    ['314'],
  )
  assert.equal(filterTimetableRowsForAutomaticMovement(rows, new Set()).length, 2)
}

{
  const baseSession = sessionWithRows([timetableRow()])
  const session = {
    ...baseSession,
    trains: baseSession.trains.map((train) => (
      train.id === '312'
        ? {
            ...train,
            lineMapVisible: true,
            readinessMode: 'MAINLINE_OFF_SERVICE' as const,
            timetablePlayback: true,
          }
        : train
    )),
  }
  const now = new Date('2026-01-01T10:06:00+08:00')

  assert.equal(createAutomaticTimetablePlaybackPlans(session, {}, now).length, 0)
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
            lineMapVisible: true,
            timetablePlayback: true,
          }
        : train
    )),
  }
  const now = new Date('2026-01-01T10:06:00+08:00')

  assert.equal(createAutomaticTimetablePlaybackPlans(session, {}, now).length, 0)
}

{
  const session = sessionWithRows([timetableRow()])
  const plan = createAutomaticTimetablePlaybackPlans(session, {}, new Date('2026-01-01T10:06:00+08:00'))[0]

  assert.ok(plan)

  const updated = applyTimetablePlaybackStepSession(session, plan, plan.firstStepIndex)

  assert.equal(updated.timetableRows.find((row) => row.train === '312')?.state, '>')
  assert.deepEqual(updated.eventRows, session.eventRows)
  assert.deepEqual(updated.alarmSummaryRows, session.alarmSummaryRows)
  assert.deepEqual(updated.scenarioNotice, session.scenarioNotice)
  assert.equal(updated.trains.find((train) => train.id === '312')?.timetablePlayback, true)
}

{
  const session = sessionWithRows([timetableRow()])
  const plan = createAutomaticTimetablePlaybackPlans(session, {}, new Date('2026-01-01T10:00:00+08:00'))[0]

  assert.ok(plan)
  assert.ok(plan.routeSteps)
  assert.equal(plan.steps.length > 3, true)
  assert.equal(
    plan.steps.some((step) => (
      (step.segmentId === 'rail-1115' || step.segmentId.startsWith('rail-P'))
      // The confirmed crossovers: RT1 launch, and R1104_704 from PGCN (photo 20260226_102645).
      && !['rail-P609', 'rail-P611', 'rail-P1103', 'rail-1115', 'rail-P1100'].includes(step.segmentId)
    )),
    false,
  )

  const first = applyTimetablePlaybackStepSession(session, plan, 0)
  const firstRail = plan.steps[0].segmentId
  const nextRail = plan.steps[1].segmentId

  assert.equal(first.lineMap.routeSegments[firstRail].status, 'DISPATCHED')
  assert.equal(first.lineMap.routeSegments[nextRail].status, 'SET', 'the block ahead is not red (144457 06:20)')

  const advanced = applyTimetablePlaybackStepSession(first, plan, 2)
  const currentRail = plan.steps[2].segmentId
  const nextAheadRail = plan.steps[3].segmentId

  assert.equal(advanced.lineMap.routeSegments[firstRail].status, 'UNSET')
  assert.equal(advanced.lineMap.routeSegments[nextRail].status, 'DISPATCHED', 'the tail block')
  assert.equal(advanced.lineMap.routeSegments[currentRail].status, 'DISPATCHED')
  assert.equal(advanced.lineMap.routeSegments[nextAheadRail].status, 'SET')

  const finalStepIndex = plan.steps.length - 1
  const final = applyTimetablePlaybackStepSession(advanced, plan, finalStepIndex)

  assert.equal(final.lineMap.routeSegments[firstRail].status, 'UNSET')
  assert.equal(final.trains.find((train) => train.id === '312')?.lineMapVisible, false)
}

{
  const session = sessionWithRows([timetableRow({
    destinationPoint: 'PGC',
    destinationTime: '10:10:00',
    originPoint: 'SKG',
    originTime: '10:00:00',
    run: 'NB',
    stationPoint: 'SKG',
    stationTime: '10:00:00',
  })])
  const plan = createAutomaticTimetablePlaybackPlans(session, {}, new Date('2026-01-01T10:05:00+08:00'))[0]

  assert.ok(plan)

  const finalStepIndex = plan.steps.length - 1
  const finalStep = plan.steps[finalStepIndex]
  const arrived = applyTimetablePlaybackStepSession(session, plan, finalStepIndex)

  assert.equal(arrived.lineMap.routeSegments[finalStep.segmentId].status, 'DISPATCHED')
  assert.equal(arrived.trains.find((train) => train.id === '312')?.lineMapVisible, true)

  const cleaned = applyTimetablePlaybackCompletionSession(arrived, plan)

  assert.equal(cleaned.lineMap.routeSegments[finalStep.segmentId].status, 'UNSET')
  assert.equal(cleaned.trains.find((train) => train.id === '312')?.lineMapVisible, false)
  assert.equal(cleaned.trains.find((train) => train.id === '312')?.timetablePlayback, false)
}

{
  const session = sessionWithRows([timetableRow({
    destinationPoint: 'PGC',
    destinationTime: '10:10:00',
    originPoint: 'SKG',
    originTime: '10:00:00',
    run: 'NB',
    stationPoint: 'SKG',
    stationTime: '10:00:00',
  })])
  const plan = createAutomaticTimetablePlaybackPlans(session, {}, new Date('2026-01-01T10:00:00+08:00'))[0]

  assert.ok(plan)
  assert.equal(plan.platformStops[0]?.platformCode, 'SKG')
  assert.equal(plan.platformStops[0]?.stepIndex, SKG_TIMETABLE_LAUNCH_PLATFORM_STEP_INDEX)

  const stoppedAtStation = applyTimetablePlaybackStepSession(session, plan, SKG_TIMETABLE_LAUNCH_PLATFORM_STEP_INDEX)
  const stoppedTrain = stoppedAtStation.trains.find((train) => train.id === '312')

  assert.equal(stoppedAtStation.trains.find((train) => train.id === '312')?.readinessMode, 'MAINLINE_SERVICE')
  assert.equal(stoppedTrain?.status, 'WAIT')
  assert.equal(stoppedTrain?.isMoving, false)
  assert.equal(stoppedTrain?.lineMapVisible, true)

  const unknownDoors = applyTimetablePlatformDoorPhaseSession(stoppedAtStation, plan, SKG_TIMETABLE_LAUNCH_PLATFORM_STEP_INDEX, 'UNKNOWN_BEFORE')
  assert.equal(unknownDoors.lineMap.platformDoorStates['SKG-NB']?.status, 'UNKNOWN')

  const cyclingDoors = applyTimetablePlatformDoorPhaseSession(unknownDoors, plan, SKG_TIMETABLE_LAUNCH_PLATFORM_STEP_INDEX, 'CYCLING')
  assert.equal(cyclingDoors.lineMap.platformDoorStates['SKG-NB']?.status, 'CYCLING')

  const normalDoors = applyTimetablePlatformDoorPhaseSession(cyclingDoors, plan, SKG_TIMETABLE_LAUNCH_PLATFORM_STEP_INDEX, 'NORMAL')
  assert.equal(normalDoors.lineMap.platformDoorStates['SKG-NB'], undefined)

  const resumed = applyTimetablePlaybackStepSession(normalDoors, plan, SKG_TIMETABLE_LAUNCH_PLATFORM_STEP_INDEX + 1)
  const resumedTrain = resumed.trains.find((train) => train.id === '312')

  assert.equal(resumedTrain?.status, 'RUN')
  assert.equal(resumedTrain?.isMoving, true)
  assert.equal(resumedTrain?.readinessMode, 'MAINLINE_SERVICE')
}

{
  let session = sessionWithRows([timetableRow()])
  const scheduledCallbacks: Array<{ callback: () => void; delayMs: number; id: number }> = []
  const timeoutIds = scheduleTimetablePlaybackRun({
    now: new Date('2026-01-01T10:06:00+08:00'),
    routeControlModes: {},
    scheduleTimeout: (callback, delayMs) => {
      const id = scheduledCallbacks.length + 1

      scheduledCallbacks.push({ callback, delayMs, id })

      return id
    },
    session,
    updateSession: (updater) => {
      session = updater(session)
    },
  })

  assert.equal(timeoutIds.length, scheduledCallbacks.length)
  assert.equal(timeoutIds.length > 0, true)

  scheduledCallbacks[0].callback()

  assert.equal(session.timetableRows.find((row) => row.train === '312')?.state, '>')
  assert.equal(session.trains.find((train) => train.id === '312')?.timetablePlayback, true)
}

{
  let session = sessionWithRows([timetableRow()])
  const plan = createAutomaticTimetablePlaybackPlans(session, {}, new Date('2026-01-01T10:06:00+08:00'))[0]
  const scheduledCallbacks: Array<{ callback: () => void; delayMs: number; id: number }> = []

  assert.ok(plan)
  assert.equal(
    createTimetablePlaybackPlanKey(plan),
    '312|001|timetable-pgc-skg-to-rt2-depot|36000|37200',
  )

  const timeoutIds = scheduleTimetablePlaybackPlans({
    plans: [plan],
    scheduleTimeout: (callback, delayMs) => {
      const id = scheduledCallbacks.length + 1

      scheduledCallbacks.push({ callback, delayMs, id })

      return id
    },
    updateSession: (updater) => {
      session = updater(session)
    },
  })

  assert.equal(timeoutIds.length, scheduledCallbacks.length)
  assert.equal(timeoutIds.length > 0, true)

  scheduledCallbacks[0].callback()

  assert.equal(session.trains.find((train) => train.id === '312')?.timetablePlayback, true)
}

{
  const baseSession = sessionWithRows([timetableRow()])
  const plan = createAutomaticTimetablePlaybackPlans(baseSession, {}, new Date('2026-01-01T10:06:00+08:00'))[0]
  const session = {
    ...baseSession,
    trains: baseSession.trains.map((train) => (
      train.id === '312'
        ? {
            ...train,
            isMoving: true,
            lineMapVisible: true,
            occupancySegmentId: 'rail-1109',
            readinessMode: 'MAINLINE_OFF_SERVICE' as const,
            status: 'RUN' as const,
            timetablePlayback: true,
            x: 123,
            y: 456,
          }
        : train
    )),
  }

  assert.ok(plan)

  const blocked = applyTimetablePlaybackStepSession(session, plan, plan.firstStepIndex + 1)
  const blockedTrain = blocked.trains.find((train) => train.id === '312')

  assert.equal(blockedTrain?.x, 123)
  assert.equal(blockedTrain?.y, 456)
  assert.equal(blockedTrain?.occupancySegmentId, 'rail-1109')
  assert.equal(blockedTrain?.isMoving, false)
  assert.equal(blockedTrain?.status, 'WAIT')
}

{
  const baseSession = sessionWithRows([timetableRow()])
  const plan = createAutomaticTimetablePlaybackPlans(baseSession, {}, new Date('2026-01-01T10:06:00+08:00'))[0]
  const session = {
    ...baseSession,
    trains: baseSession.trains.map((train) => (
      train.id === '312'
        ? {
            ...train,
            isMoving: true,
            itamaStatus: 'NOT_GRANTED' as const,
            lineMapVisible: true,
            occupancySegmentId: 'rail-1109',
            status: 'RUN' as const,
            timetablePlayback: true,
            x: 321,
            y: 654,
          }
        : train
    )),
  }

  assert.ok(plan)

  const blocked = applyTimetablePlaybackStepSession(session, plan, plan.firstStepIndex + 1)
  const blockedTrain = blocked.trains.find((train) => train.id === '312')

  assert.equal(blockedTrain?.x, 321)
  assert.equal(blockedTrain?.y, 654)
  assert.equal(blockedTrain?.occupancySegmentId, 'rail-1109')
  assert.equal(blockedTrain?.isMoving, false)
  assert.equal(blockedTrain?.status, 'WAIT')
}

{
  const scheduledPlanKeys = new Set(['active-plan', 'completed-active-plan', 'inactive-plan'])
  const planTimeouts = new Map<string, number[]>([
    ['active-plan', [101, 102]],
    ['inactive-plan', [201, 202]],
  ])
  const clearedTimeoutIds: number[] = []

  pruneInactiveTimetablePlaybackPlanSchedules({
    activePlanKeys: new Set(['active-plan', 'completed-active-plan']),
    clearTimeout: (timeoutId) => {
      clearedTimeoutIds.push(timeoutId)
    },
    planTimeouts,
    scheduledPlanKeys,
  })

  assert.deepEqual([...scheduledPlanKeys].sort(), ['active-plan', 'completed-active-plan'])
  assert.deepEqual(clearedTimeoutIds, [201, 202])
  assert.deepEqual(planTimeouts.get('active-plan'), [101, 102])
  assert.equal(planTimeouts.has('completed-active-plan'), false)
  assert.equal(planTimeouts.has('inactive-plan'), false)
}

// Past its timetable end, a trip still under way keeps its last steps, so the
// train reaches the platform and leaves the map instead of freezing.
{
  const scheduledPlanKeys = new Set(['339|1012|route|100|200', '342|1014|route|100|200'])
  const planTimeouts = new Map<string, number[]>([
    ['339|1012|route|100|200', [301]],
    ['342|1014|route|100|200', [401]],
  ])
  const clearedTimeoutIds: number[] = []

  pruneInactiveTimetablePlaybackPlanSchedules({
    activePlanKeys: new Set(),
    clearTimeout: (timeoutId) => {
      clearedTimeoutIds.push(timeoutId)
    },
    isTripUnderway: (trainId) => trainId === '339',
    planTimeouts,
    scheduledPlanKeys,
  })

  assert.deepEqual([...scheduledPlanKeys], ['339|1012|route|100|200'])
  assert.deepEqual(planTimeouts.get('339|1012|route|100|200'), [301])
  assert.deepEqual(clearedTimeoutIds, [401])
}

{
  const baseSession = sessionWithRows([timetableRow({
      destinationPoint: 'PGC',
      destinationTime: '10:10:00',
      originPoint: 'SKG',
      originTime: '10:00:00',
      run: 'NB',
      stationPoint: 'SKG',
      stationTime: '10:00:00',
      train: '301',
    })])
  const session = {
    ...baseSession,
    lineMap: {
      ...baseSession.lineMap,
      routeSegments: {
        ...baseSession.lineMap.routeSegments,
        'rail-617': {
          segmentId: 'rail-617',
          status: 'SET' as const,
          trainId: '999',
          updatedAt: 1,
        },
        'rail-621': {
          segmentId: 'rail-621',
          status: 'DISPATCHED' as const,
          trainId: '301',
          updatedAt: 1,
        },
      },
    },
    trains: [
      {
        direction: 'right',
        id: '301',
        isMoving: true,
        lineMapVisible: true,
        occupancySegmentId: 'rail-621',
        service: 'NB',
        status: 'RUN',
        timetablePlayback: true,
        x: 0,
        y: 0,
      },
    ],
  }
  const held = applyTimetablePlaybackRunStart(session, [], new Set(['301']), new Set(['301']))
  const heldTrain = held.trains.find((train) => train.id === '301')

  assert.equal(heldTrain?.lineMapVisible, true)
  assert.equal(heldTrain?.occupancySegmentId, 'rail-621')
  assert.equal(heldTrain?.isMoving, false)
  assert.equal(heldTrain?.status, 'WAIT')
  assert.equal(held.lineMap.routeSegments['rail-621'], undefined)
  assert.equal(held.lineMap.routeSegments['rail-617']?.trainId, '999')

  const cleaned = applyTimetablePlaybackRunStart(session, [], new Set())
  const cleanedTrain = cleaned.trains.find((train) => train.id === '301')

  assert.equal(cleanedTrain?.lineMapVisible, false)
  assert.equal(cleanedTrain?.occupancySegmentId, undefined)
  assert.equal(cleanedTrain?.timetablePlayback, false)
}

{
  const baseSession = sessionWithRows([timetableRow()])
  const session = {
    ...baseSession,
    lineMap: {
      ...baseSession.lineMap,
      platformDoorStates: {
        'SKG-SB': {
          platformCode: 'SKG',
          status: 'CYCLING',
          track: 'SB',
          trainId: '312',
          updatedAt: 1,
        },
      },
      routeSegments: {
        ...baseSession.lineMap.routeSegments,
        'rail-1109': {
          segmentId: 'rail-1109',
          status: 'DISPATCHED',
          trainId: '312',
          updatedAt: 1,
        },
      },
    },
    trains: baseSession.trains.map((train) => (
      train.id === '312'
        ? {
            ...train,
            isMoving: true,
            lineMapVisible: true,
            occupancySegmentId: 'rail-1109',
            status: 'RUN' as const,
            timetablePlayback: false,
          }
        : train
    )),
  }

  const cleaned = applyTimetablePlaybackRunStart(session, [], new Set())
  const cleanedTrain = cleaned.trains.find((train) => train.id === '312')

  assert.equal(cleanedTrain?.lineMapVisible, false)
  assert.equal(cleanedTrain?.occupancySegmentId, undefined)
  assert.equal(cleanedTrain?.timetablePlayback, false)
  assert.deepEqual(cleaned.lineMap.platformDoorStates, {})
  assert.equal(cleaned.lineMap.routeSegments['rail-1109'], undefined)
}

// One train per block: a step where another train stands waits and retries;
// the rest of the trip runs later instead of jumping past the blockage.
{
  const baseSession = sessionWithRows([timetableRow()])
  const plan = createAutomaticTimetablePlaybackPlans(baseSession, {}, new Date('2026-01-01T10:06:00+08:00'))[0]

  assert.ok(plan)

  const nextIndex = plan.firstStepIndex + 1
  const blockingPoint = plan.steps[nextIndex].point
  let session: OccSessionState = {
    ...baseSession,
    trains: baseSession.trains.map((train) => (
      train.id === '350' ? { ...train, lineMapVisible: true, status: 'HOLD' as const, x: blockingPoint.x, y: blockingPoint.y } : train
    )),
  }
  let clock = 0
  const pending: Array<{ at: number; callback: () => void }> = []
  const runNext = () => {
    pending.sort((left, right) => left.at - right.at)
    const next = pending.shift()!

    clock = Math.max(clock, next.at)
    next.callback()
  }

  scheduleTimetablePlaybackPlans({
    now: () => clock,
    plans: [plan],
    scheduleTimeout: (callback, delayMs) => {
      pending.push({ at: clock + delayMs, callback })

      return pending.length
    },
    updateSession: (updater) => {
      session = updater(session)
    },
  })

  const train312 = () => session.trains.find((train) => train.id === '312')!

  // The first step runs; the next one is blocked, so 312 waits where it is.
  runNext()
  const firstPosition = { x: train312().x, y: train312().y }
  runNext()
  assert.deepEqual({ x: train312().x, y: train312().y }, firstPosition)
  assert.equal(train312().status, 'WAIT')
  assert.equal(pending.length, 1)
  assert.equal(pending[0].at, clock + TIMETABLE_BLOCKED_RETRY_MS)

  // Once the block is clear, it moves on to that step.
  session = { ...session, trains: session.trains.map((train) => (train.id === '350' ? { ...train, lineMapVisible: false } : train)) }
  runNext()
  assert.deepEqual({ x: train312().x, y: train312().y }, blockingPoint)
}

// One train per platform at PGC too. Door Fault with Train 336 held at PGC SB
// (PGCS, rail-1108) started at 17:11:00, while the timetable has Train 355
// (1219, PGCS 17:10:27, out as 2220 at 17:12:57) turning back there: 355 is
// not stood on top of 336 (builder D's Door Fault run).
{
  const { createNelTimetableRows } = await import('../../src/data/nelTimetable')
  const { placeFaultTrain } = await import('../../src/training-scenarios/faultLocation')
  const { getPgcTurnbackStandingTrains } = await import('../../src/screens/line-map/pgcTurnback')
  const rows = createNelTimetableRows()
  const nowSeconds = (17 * 3600) + (11 * 60)

  assert.ok(getPgcTurnbackStandingTrains(rows, nowSeconds).some((item) => item.trainId === '355' && item.segmentId === 'rail-1108'), 'the timetable has 355 at PGCS')
  const base = createInitialSession()
  const session = { ...base, trains: placeFaultTrain(base.trains, { station: 'PGC', track: 'SB', trainId: '336' }, 0) }
  const started = applyTimetablePlaybackRunStart(session, [], new Set(['336']), new Set(), { nowSeconds, rows })
  const held = started.trains.find((train) => train.id === '336')!
  const onTop = started.trains.filter((train) => train.id !== '336' && train.lineMapVisible
    && Math.abs(train.x - held.x) <= 25 && Math.abs(train.y - held.y) <= 100)

  assert.deepEqual(onTop.map((train) => train.id), [], 'no train stood on the held 336')
  // Without a train there, the turnback train stands on its platform as before.
  const alone = applyTimetablePlaybackRunStart(base, [], new Set(), new Set(), { nowSeconds, rows })

  assert.equal(alone.trains.find((train) => train.id === '355')?.occupancySegmentId, 'rail-1108')

  // At 17:12:57 (2220 out of PGCS) 355 does not come out from under 336: its
  // first step waits while 336 holds the platform, and goes once it is clear.
  const { createTimetablePlaybackPlans } = await import('../../src/screens/line-map/timetablePlayback')
  const { isTimetableStepBlockedByTrainAhead } = await import('../../src/screens/line-map/timetablePlaybackController')
  const departure = createTimetablePlaybackPlans(rows.filter((row) => row.sched === '2220'), new Date('2026-01-01T17:12:58+08:00'))[0]
  const firstMove = departure.steps.findIndex((step) => step.segmentId !== 'rail-1108')

  assert.equal(departure.steps[firstMove - 1]?.segmentId, 'rail-1108')
  assert.equal(isTimetableStepBlockedByTrainAhead(started, departure, firstMove), true, '355 waits while 336 holds PGCS')
  const cleared = { ...started, trains: started.trains.map((train) => (train.id === '336' ? { ...train, lineMapVisible: false } : train)) }

  assert.equal(isTimetableStepBlockedByTrainAhead(cleared, departure, firstMove), false)
}

// The same at PGC NB (PGCN, rail-1109): a held train there keeps the
// platform and the timetable's turnback train is not stood on it (combined
// e2e run: 358 drawn on held 303 at x 4460-4464, y 205).
{
  const { createNelTimetableRows } = await import('../../src/data/nelTimetable')
  const { placeFaultTrain } = await import('../../src/training-scenarios/faultLocation')
  const { getPgcTurnbackStandingTrains } = await import('../../src/screens/line-map/pgcTurnback')
  const rows = createNelTimetableRows()
  const nowSeconds = (15 * 3600) + (53 * 60)
  const standing = getPgcTurnbackStandingTrains(rows, nowSeconds).find((item) => item.segmentId === 'rail-1109')

  assert.ok(standing, 'a turnback train stands at PGCN at 15:53')
  const heldId = standing.trainId === '303' ? '304' : '303'
  const base = createInitialSession()
  const session = { ...base, trains: placeFaultTrain(base.trains, { station: 'PGC', track: 'NB', trainId: heldId }, 0) }
  const started = applyTimetablePlaybackRunStart(session, [], new Set([heldId]), new Set(), { nowSeconds, rows })
  const held = started.trains.find((train) => train.id === heldId)!
  const onTop = started.trains.filter((train) => train.id !== heldId && train.lineMapVisible
    && Math.abs(train.x - held.x) <= 25 && Math.abs(train.y - held.y) <= 100)

  assert.deepEqual(onTop.map((train) => train.id), [], `no train stood on the held ${heldId} at PGCN`)
}

// Load stands the turnback train first; at Start the Door Fault is set on
// that same platform. One train per block, and no train is taken off the map
// to make room (P0, 17 Dec 2026): the fault happens to the turnback train
// standing there, which stays on its platform, held (before, a second train
// was put on it and the turnback train then left the map: 358 on 303 at PGCN
// in the combined e2e run).
{
  const { createNelTimetableRows } = await import('../../src/data/nelTimetable')
  const { findFaultPlatformTrain, placeFaultTrain } = await import('../../src/training-scenarios/faultLocation')
  const { getPgcTurnbackStandingTrains } = await import('../../src/screens/line-map/pgcTurnback')
  const { findBlockClashes } = await import('../../src/screens/line-map/trainOccupancy')
  const rows = createNelTimetableRows()
  const nowSeconds = (15 * 3600) + (53 * 60)
  const standing = getPgcTurnbackStandingTrains(rows, nowSeconds).find((item) => item.segmentId === 'rail-1109')!
  const loadedTargetId = standing.trainId === '303' ? '304' : '303'
  const loaded = applyTimetablePlaybackRunStart(createInitialSession(), [], new Set(), new Set(), { nowSeconds, rows })

  assert.equal(loaded.trains.find((train) => train.id === standing.trainId)?.occupancySegmentId, 'rail-1109')
  const location = { station: 'PGC', track: 'NB' as const, trainId: loadedTargetId }
  const faultTrainId = findFaultPlatformTrain(loaded.trains, location)

  assert.equal(faultTrainId, standing.trainId, 'the fault is on the train standing at PGCN')
  const session = { ...loaded, trains: placeFaultTrain(loaded.trains, { ...location, trainId: faultTrainId! }, 0) }
  const started = applyTimetablePlaybackRunStart(session, [], new Set([faultTrainId!]), new Set(), { nowSeconds, rows })
  const held = started.trains.find((train) => train.id === faultTrainId)!

  assert.deepEqual(findBlockClashes(started.trains), [], 'one train on the PGCN block')
  assert.equal(held.lineMapVisible, true, 'the turnback train stays on the map')
  assert.equal(held.status, 'HOLD', 'held by its door fault')
  assert.equal(started.trains.find((train) => train.id === loadedTargetId)?.lineMapVisible, loaded.trains.find((train) => train.id === loadedTargetId)?.lineMapVisible, 'the train named at Load is not put down')
}
