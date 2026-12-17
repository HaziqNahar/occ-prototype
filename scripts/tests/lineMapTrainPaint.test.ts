import assert from 'node:assert/strict'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import LineMapMonitorDom from '../../src/screens/line-map/LineMapDom'
import { enforceLineMapRailStateOwnership } from '../../src/screens/line-map/lineMapRailStateAuthority'
import { createTrainOccupancyRouteSegmentStates } from '../../src/screens/line-map/lineMapRouteState'
import { normalizeLineMapRuntimeState } from '../../src/screens/line-map/lineMapRuntimeState'
import { getDefinedSignalRouteByLabel } from '../../src/screens/line-map/routeDefinitions'
import { getSignalRouteCommandMarkerSegmentIds } from '../../src/screens/line-map/scadaRouteState'
import { PGC_TO_RT2_DEPOT_ROUTE_STEPS } from '../../src/screens/line-map/trainMovementRoutes'
import { updateTrainRouteStepState } from '../../src/screens/line-map/trainRoutePlaybackState'
import type { LineMapRuntimeState, TrainState } from '../../src/types'

// What the trainee's Line Map draws for a train (Haziq, 17 Dec 2026):
// - its label is its number (313 at RT1, never 000);
// - one red block per train, the block it is drawn on; the block behind shows
//   what it holds (released yellow, set white). Drawing only: the route data
//   keep the tail's occupancy.

const globals = globalThis as unknown as { window?: unknown }
const savedWindow = globals.window

globals.window = { location: { search: '' } }

const noop = () => {}
const RED = new Set(['#ff0000', 'rgb(255, 0, 0)'])
const YELLOW = '#eedc7f'
const WHITE = '#ffffff'

function render(lineMap: LineMapRuntimeState, trains: TrainState[]) {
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
    // As App.tsx passes it: the block each train is drawn on.
    trainOccupancyRouteSegments: createTrainOccupancyRouteSegmentStates(trains, lineMap),
    trains,
  }))
}

// Each drawn rail piece and its colour: a track span's background, or the
// first shape inside a rail group (as the browser paints it).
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

const redRails = (html: string) => new Set(railPaints(html).filter((paint) => RED.has(paint.color)).map((paint) => paint.railId))
const colours = (html: string, railId: string) => railPaints(html).filter((paint) => paint.railId === railId).map((paint) => paint.color)
const drawnRails = (html: string) => new Set(railPaints(html).map((paint) => paint.railId))

const steps = PGC_TO_RT2_DEPOT_ROUTE_STEPS
function trainOn(index: number): TrainState {
  return {
    direction: 'left',
    id: '336',
    lineMapVisible: true,
    occupancySegmentId: steps[index].segmentId,
    service: 'SB',
    status: 'RUN',
    x: steps[index].point.x,
    y: steps[index].point.y,
  }
}

// 1. The label: a launch train at RT1 before PTI Initialisation (train and
// schedule number still 0) shows its number, as at 83d1cd7.
{
  const atRt1: TrainState = { direction: 'right', id: '313', lineMapVisible: true, occupancySegmentId: 'rail-RT1', scheduleNumber: '0', service: 'NB', status: 'WAIT', trainNumber: '0', x: 2700, y: 300 }
  const html = render(normalizeLineMapRuntimeState(undefined), [atRt1])

  assert.match(html, /<b>313<\/b>/, 'the RT1 train shows 313')
  assert.doesNotMatch(html, /<b>000<\/b>/, 'never 000')
}

// 2. Moving from PGC NB over the crossover (P1103, 1115, P1100) and on south:
// the route data hold the head and the tail block, the map draws one red block.
{
  const base = normalizeLineMapRuntimeState(undefined)
  let checked = 0

  for (let index = 1; index < Math.min(steps.length, 10); index += 1) {
    const lineMap = updateTrainRouteStepState(base, '336', steps, index)
    const before = JSON.stringify(lineMap)
    const head = steps[index].segmentId
    const tail = steps[index - 1].segmentId
    const html = render(lineMap, [trainOn(index)])
    const red = redRails(html)

    assert.equal(lineMap.routeSegments[tail]?.status, 'DISPATCHED', `${head}: the data keep the tail on ${tail}`)
    assert.equal(JSON.stringify(lineMap), before, 'drawing changes no route data')
    assert.deepEqual([...red], drawnRails(html).has(head) ? [head] : [], `head on ${head}: one red block (${[...red].join(', ')})`)

    // (Track 1115 has a piece in each PGC crossover; the unused one stays grey.)
    if (tail !== head && drawnRails(html).has(tail)) {
      assert.ok(colours(html, tail).includes(YELLOW), `head on ${head}: ${tail} behind is released yellow (${colours(html, tail).join(', ')})`)
    }

    checked += 1
  }

  assert.ok(checked >= 8)
}

// 3. On a crossover leg: head on P1103 (tail at the PGCN platform 1109), then
// head on P1100 (tail on 1115). Only the point leg is red.
{
  const base = normalizeLineMapRuntimeState(undefined)
  const p1103 = steps.findIndex((step) => step.segmentId === 'rail-P1103')
  const p1100 = steps.findIndex((step) => step.segmentId === 'rail-P1100')

  {
    const html = render(updateTrainRouteStepState(base, '336', steps, p1103), [trainOn(p1103)])

    assert.deepEqual([...redRails(html)], ['rail-P1103'])
    assert.deepEqual([...new Set(colours(html, 'rail-1109'))], [YELLOW], 'the platform block behind is yellow')
  }

  {
    const html = render(updateTrainRouteStepState(base, '336', steps, p1100), [trainOn(p1100)])
    const crossoverPiece = railPaints(html).find((paint) => paint.railId === 'rail-1115' && paint.guideId === 'pgc-1107-to-1104-guide')

    assert.deepEqual([...redRails(html)], ['rail-P1100'])
    assert.equal(crossoverPiece?.color, YELLOW, '1115 behind is yellow')
  }
}

// 4. Standing at a platform: one red block, the platform. Dwelling (the
// station stop), and standing there not yet stopped for the dwell (waiting for
// the route ahead), when the data still hold the block behind.
{
  const base = normalizeLineMapRuntimeState(undefined)
  const pgl = steps.findIndex((step) => step.segmentId === 'rail-710')

  for (const index of [0, pgl]) {
    const html = render(updateTrainRouteStepState(base, '336', steps, index, true), [trainOn(index)])

    assert.deepEqual([...redRails(html)], [steps[index].segmentId], `dwelling on ${steps[index].segmentId}`)
  }

  const waiting = updateTrainRouteStepState(base, '336', steps, pgl)
  const behind = steps[pgl - 1].segmentId

  assert.equal(waiting.routeSegments[behind]?.status, 'DISPATCHED', `the data keep ${behind} behind the PGL platform`)
  assert.deepEqual([...redRails(render(waiting, [trainOn(pgl)]))], ['rail-710'], 'waiting at PGL: one red block, the platform')
}

// 5. The block behind lies on another train's granted route: drawn Set
// (white), as it goes back to once the train has left it.
{
  const route = getDefinedSignalRouteByLabel('Route R1104_704')!
  const marker = getSignalRouteCommandMarkerSegmentIds(route)[0]
  const index = steps.findIndex((step, at) => at > 0 && route.realSegmentIds.includes(steps[at - 1].segmentId) && step.segmentId !== steps[at - 1].segmentId)
  const granted = normalizeLineMapRuntimeState(undefined)

  granted.routeSegments[marker] = { segmentId: marker, status: 'SET', trainId: '338', updatedAt: 5 }

  const lineMap = updateTrainRouteStepState(granted, '336', steps, index)
  const tail = steps[index - 1].segmentId
  const html = render(lineMap, [trainOn(index)])

  assert.equal(lineMap.routeSegments[tail]?.status, 'DISPATCHED')
  assert.deepEqual([...redRails(html)], [steps[index].segmentId])
  assert.ok(colours(html, tail).length > 0 && colours(html, tail).every((colour) => colour === WHITE), `${tail} behind is white (${colours(html, tail).join(', ')})`)
}

// 6. No cut-off crossover leg: a train released the leg, then another train
// went onto the straight beside one of its points. The point rule clears that
// point in the data (kept: lineMapRailStateAuthority.ts); the map still draws
// every piece of the released leg yellow, and the straight red.
{
  const cases = [
    // PGC (fault screenshot): 341 left PGCN over P1103, 1115, P1100; 343 onto 1107.
    { leg: ['rail-P1103', 'rail-1115', 'rail-P1100'], cutPoint: 'rail-P1103', straight: 'rail-1107', piece: { 'rail-1115': 'pgc-1107-to-1104-guide' } },
    // The same leg, the other end: a train onto 1104 beside P1100.
    { leg: ['rail-P1103', 'rail-1115', 'rail-P1100'], cutPoint: 'rail-P1100', straight: 'rail-1104', piece: { 'rail-1115': 'pgc-1107-to-1104-guide' } },
    // PGC, the other crossover: P1101, 1115, P1102 with a train onto 1105.
    { leg: ['rail-P1101', 'rail-1115', 'rail-P1102'], cutPoint: 'rail-P1101', straight: 'rail-1105', piece: { 'rail-1115': 'pgc-1115-p1101-p1102-guide' } },
    // BGK/SKG: the RT1 launch leg P609, P611 with a train onto 611.
    { leg: ['rail-P609', 'rail-P611'], cutPoint: 'rail-P611', straight: 'rail-611', piece: {} },
    // PGL: P700, P701 with a train onto 705.
    { leg: ['rail-P701', 'rail-P700'], cutPoint: 'rail-P701', straight: 'rail-705', piece: {} },
  ]

  for (const { cutPoint, leg, piece, straight } of cases) {
    const lineMap = normalizeLineMapRuntimeState(undefined)

    leg.forEach((segmentId) => {
      lineMap.routeSegments[segmentId] = { segmentId, status: 'UNSET', trainId: '341', updatedAt: 10 }
    })
    lineMap.routeSegments[straight] = { segmentId: straight, status: 'DISPATCHED', trainId: '343', updatedAt: 20 }
    enforceLineMapRailStateOwnership(lineMap.routeSegments, { prioritySegmentIds: [straight] })

    assert.equal(lineMap.routeSegments[cutPoint], undefined, `the data rule clears ${cutPoint} beside the occupied ${straight}`)
    assert.equal(lineMap.routeSegments[straight]?.status, 'DISPATCHED')

    const before = JSON.stringify(lineMap)
    const html = render(lineMap, [{ direction: 'right', id: '343', lineMapVisible: true, occupancySegmentId: straight, service: 'NB', status: 'RUN', x: 0, y: 0 }])

    assert.equal(JSON.stringify(lineMap), before, 'drawing changes no route data')

    for (const segmentId of leg) {
      const guideId = (piece as Record<string, string>)[segmentId]
      const paints = railPaints(html).filter((paint) => paint.railId === segmentId && (!guideId || paint.guideId === guideId))

      assert.ok(paints.length > 0, `${segmentId} is drawn`)
      assert.ok(paints.every((paint) => paint.color === YELLOW), `${cutPoint} cut: ${segmentId} of the released leg is yellow (${paints.map((paint) => paint.color).join(', ')})`)
    }

    assert.ok(colours(html, straight).length > 0 && colours(html, straight).every((colour) => RED.has(colour)), `${straight} under 343 is red (${colours(html, straight).join(', ')})`)
  }

  // As the lesson ran at 09:10:37: 341 still on the leg (head P1100, tail on
  // 1115), P1103 behind cleared by 343's route set over 1107. P1100 red, 1115
  // and P1103 yellow, 1107 white.
  const lineMap = normalizeLineMapRuntimeState(undefined)

  lineMap.routeSegments['rail-P1103'] = { segmentId: 'rail-P1103', status: 'UNSET', trainId: '341', updatedAt: 10 }
  lineMap.routeSegments['rail-1115'] = { segmentId: 'rail-1115', status: 'DISPATCHED', trainId: '341', updatedAt: 10 }
  lineMap.routeSegments['rail-P1100'] = { segmentId: 'rail-P1100', status: 'DISPATCHED', trainId: '341', updatedAt: 10 }
  lineMap.routeSegments['rail-1107'] = { segmentId: 'rail-1107', status: 'SET', trainId: '343', updatedAt: 20 }
  enforceLineMapRailStateOwnership(lineMap.routeSegments, { prioritySegmentIds: ['rail-1107'] })
  assert.equal(lineMap.routeSegments['rail-P1103'], undefined)

  const html = render(lineMap, [{ direction: 'left', id: '341', lineMapVisible: true, occupancySegmentId: 'rail-P1100', service: 'SB', status: 'RUN', x: 0, y: 0 }])
  const crossoverPiece = railPaints(html).find((paint) => paint.railId === 'rail-1115' && paint.guideId === 'pgc-1107-to-1104-guide')

  assert.deepEqual([...redRails(html)], ['rail-P1100'])
  assert.equal(crossoverPiece?.color, YELLOW, '1115 behind is yellow')
  assert.deepEqual([...new Set(colours(html, 'rail-P1103'))], [YELLOW], 'P1103 behind is yellow, not cut off')
  assert.ok(colours(html, 'rail-1107').every((colour) => colour === WHITE), `1107 shows 343's route (${colours(html, 'rail-1107').join(', ')})`)
}

globals.window = savedWindow
