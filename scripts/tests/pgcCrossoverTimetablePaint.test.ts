import assert from 'node:assert/strict'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import LineMapMonitorDom from '../../src/screens/line-map/LineMapDom'
import { createTrainOccupancyRouteSegmentStates } from '../../src/screens/line-map/lineMapRouteState'
import { normalizeLineMapRuntimeState } from '../../src/screens/line-map/lineMapRuntimeState'
import { clearTimetableGuideRouteState } from '../../src/screens/line-map/timetableRouteStateCleanup'
import { TRAIN_ROUTE_RENDER_STEPS } from '../../src/screens/line-map/trainMovementRoutes'
import { getTrainRouteStepFromTrainOccupancyOrLineMap } from '../../src/screens/line-map/trainRoutePlaybackState'
import { applySessionCommand } from '../../src/session-commands/applySessionCommand'
import { setLineMapLostChecksForTests } from '../../src/session-commands/lineMapLost'
import { createInitialSession, getTimetablePlaybackTrainIdSet } from '../../src/sessionState'
import { setWrongCommandChecksForTests } from '../../src/training-scenarios/wrongCommand'
import type { OccSessionState } from '../../src/types'
import { atLessonTime } from './support/lesson'
import { createVirtualRun } from './support/virtualPlayback'

// The PGC crossover stays grey for background timetable trains (Haziq, 17 Dec
// 2026, as before wave 9): their set (white) and released (yellow) legs over
// P1100-P1103 and 1115 are not drawn. A train on a crossover block still shows
// its one red block, so it is never drawn on grey. Drawing only: the route
// data keep every state (movement, waits, one train per block).

setLineMapLostChecksForTests(false)
setWrongCommandChecksForTests(false)

const globals = globalThis as unknown as { window?: unknown }
const savedWindow = globals.window

globals.window = { location: { search: '' } }

const trainer = { name: 'Trainer', role: 'trainer' } as const
const noop = () => {}
const RED = new Set(['#ff0000', 'rgb(255, 0, 0)'])
const ROUTE_COLOURS = new Set(['#eedc7f', '#ffffff'])
const CROSSOVER = new Set(['rail-P1100', 'rail-P1101', 'rail-P1102', 'rail-P1103', 'rail-1115'])

// The trainee's Line Map, as App.tsx draws it.
function render(session: OccSessionState) {
  const lineMap = clearTimetableGuideRouteState(normalizeLineMapRuntimeState(session.lineMap), getTimetablePlaybackTrainIdSet(session.trains))
  const trains = session.trains.map((train) => {
    const step = getTrainRouteStepFromTrainOccupancyOrLineMap(lineMap, train, TRAIN_ROUTE_RENDER_STEPS)

    return step ? { ...train, x: step.point.x, y: step.point.y } : train
  })

  return renderToStaticMarkup(createElement(LineMapMonitorDom, {
    alarmBannerRows: [],
    alarmNotAcknowledged: 0,
    alarmTotal: 0,
    lineMap,
    onCommand: noop,
    onInspectTrain: noop,
    onNavigate: noop,
    onOpenSignalMenu: noop,
    onOpenTrainMenu: noop,
    onPanBy: noop,
    onPanTo: noop,
    onPointerCancel: noop,
    onPointerDown: noop,
    onPointerMove: noop,
    onPointerUp: noop,
    onSetRouteControlMode: noop,
    onWheel: noop,
    panX: 0,
    routeAutomationStatus: '',
    routeControlModes: {},
    selectedTrainId: '',
    trainOccupancyRouteSegments: createTrainOccupancyRouteSegmentStates(trains, lineMap),
    trains,
  }))
}

// Each drawn rail piece and its colour (as lineMapTrainPaint.test.ts).
function railPaints(html: string) {
  const paints: Array<{ color: string; guideId: string; railId: string }> = []
  const stack: Array<{ guideId: string; open?: { color: string; guideId: string; railId: string }; tag: string }> = []

  for (const match of html.matchAll(/<(\/?)([a-zA-Z][\w-]*)([^>]*?)(\/?)>/g)) {
    const [, closing, tag, attrs, selfClosing] = match

    if (closing) {
      while (stack.length > 0 && stack.pop()!.tag !== tag) {
        // Pop up to the matching element.
      }
      continue
    }

    const attr = (name: string) => attrs.match(new RegExp(`\\s${name}="([^"]*)"`))?.[1]
    const parent = stack.at(-1)
    const guideId = attr('data-guide-id') ?? parent?.guideId ?? ''
    const railId = attr('data-rail-id')
    const fill = attr('fill') ?? attr('stroke') ?? attrs.match(/background:([^;"]+)/)?.[1]
    let open = parent?.open

    if (railId) {
      open = { color: '', guideId, railId }
      paints.push(open)
    }

    if (open && !open.color && fill) {
      open.color = fill.trim()
    }

    if (!selfClosing && !['img', 'input', 'br', 'hr'].includes(tag)) {
      stack.push({ guideId, open: railId ? open : parent?.open, tag })
    }
  }

  return paints
}

const LESSON_START = 7 * 3600
const time = (seconds: number) => [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60].map((part) => String(part).padStart(2, '0')).join(':')

// The crossover at one moment: grey, except the block a train is on (red).
function assertCrossoverGrey(session: OccSessionState, where: string) {
  const paints = railPaints(render(session)).filter((paint) => CROSSOVER.has(paint.railId))
  const heads = new Set(session.trains.filter((train) => train.lineMapVisible && train.occupancySegmentId).map((train) => train.occupancySegmentId!))

  assert.ok(paints.length > 0, `${where}: the crossover is drawn`)
  paints.forEach((paint) => {
    assert.ok(!ROUTE_COLOURS.has(paint.color), `${where}: ${paint.railId} ${paint.guideId} shows no route colour (${paint.color})`)
    assert.ok(!RED.has(paint.color) || heads.has(paint.railId), `${where}: ${paint.railId} red only where a train is`)
  })
  heads.forEach((railId) => {
    if (CROSSOVER.has(railId)) {
      assert.ok(paints.some((paint) => paint.railId === railId && RED.has(paint.color)), `${where}: the train on ${railId} shows red`)
    }
  })

  return paints
}

function startLaunchAm() {
  const fresh = createInitialSession()
  const loaded = applySessionCommand(fresh, { duration: '15:00', incident: 'AM peak', kind: 'TRAIN_LAUNCH', timetableName: fresh.timetableName, trainingMode: 'PRACTICE', type: 'LOAD_SCENARIO' }, { actor: trainer }).session
  const started = applySessionCommand(loaded, { type: 'START_SCENARIO' }, { actor: trainer }).session
  const start = atLessonTime(started, LESSON_START)
  const run = createVirtualRun(started, start, () => {})

  return (seconds: number) => run.runTo(start + (seconds - LESSON_START) * 1000)
}

const train = (session: OccSessionState, trainId: string) => session.trains.find((item) => item.id === trainId && item.lineMapVisible)

{
  const at = startLaunchAm()

  // 1. PGCS arrival: 309 on P1101, then on 1115 (the route data hold P1101,
  // 1115, P1102). Only the block 309 is on is red; on 1115, its own piece.
  const onPoint = at(LESSON_START + 130)

  assert.equal(train(onPoint, '309')?.occupancySegmentId, 'rail-P1101')
  assert.equal(onPoint.lineMap.routeSegments['rail-1115']?.trainId, '309', 'the route data keep 309\'s route over 1115')
  assertCrossoverGrey(onPoint, '07:02:10 309 on P1101')

  const on1115 = at(LESSON_START + 150)

  assert.equal(train(on1115, '309')?.occupancySegmentId, 'rail-1115')
  const paints = assertCrossoverGrey(on1115, '07:02:30 309 on 1115')

  assert.ok(paints.some((paint) => paint.railId === 'rail-1115' && paint.guideId === 'pgc-1115-p1101-p1102-guide' && RED.has(paint.color)), '309 drawn red on its crossover piece')
  assert.ok(paints.every((paint) => paint.guideId !== 'pgc-1107-to-1104-guide' || !RED.has(paint.color)), 'the other crossover piece stays grey')

  // 2. PGCN departure: 307 leaving PGCN over P1103, 1115, P1100 (07:03:04 on
  // Haziq's screen). The data keep 307's route set over 1115 and P1100.
  const leaving = at(LESSON_START + 190)

  assert.equal(train(leaving, '307')?.occupancySegmentId, 'rail-P1103')
  assert.equal(leaving.lineMap.routeSegments['rail-P1100']?.status, 'SET', 'the route data keep 307\'s route ahead')
  assert.equal(leaving.lineMap.routeSegments['rail-P1100']?.trainId, '307')
  assertCrossoverGrey(leaving, '07:03:10 307 on P1103')
}

// 3. Every 2 s from 07:02 to 07:06: grey but for the block a train is on.
{
  const at = startLaunchAm()
  let checked = 0

  for (let seconds = LESSON_START + 120; seconds <= LESSON_START + 360; seconds += 2) {
    assertCrossoverGrey(at(seconds), time(seconds))
    checked += 1
  }

  assert.equal(checked, 121)
}

globals.window = savedWindow
