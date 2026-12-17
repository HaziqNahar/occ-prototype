import assert from 'node:assert/strict'
import {
  LINE_MAP_END_X,
  LINE_VIEWPORT_PANS,
  MAP_PAN_MAX,
  MONITOR_WIDTH,
  getLineMapPanMax,
  getLineMapPanStops,
} from '../../src/screens/line-map/model'

// The Line Map window fills the browser width at the same scale (Haziq,
// 17 Dec 2026): a wider window shows more map units, so it pans less far, and
// the right edge still stops at the line's end.

// The monitor's own width: as before.
assert.equal(getLineMapPanMax(MONITOR_WIDTH), MAP_PAN_MAX)
assert.deepEqual(getLineMapPanStops(MONITOR_WIDTH), LINE_VIEWPORT_PANS.map((pan) => Math.min(pan, MAP_PAN_MAX)))

// Never fewer than the monitor's units across.
assert.equal(getLineMapPanMax(900), MAP_PAN_MAX)

// 1920 x 1080 full screen: 1812 units across; the last stop is the line's end.
const wide = 1920 / (1080 / 1019)
const wideMax = getLineMapPanMax(wide)

assert.ok(Math.abs(wideMax + wide - LINE_MAP_END_X) < 1e-9)
assert.ok(wideMax < MAP_PAN_MAX)
assert.equal(getLineMapPanStops(wide).at(-1), wideMax)
assert.ok(getLineMapPanStops(wide).every((pan, index, stops) => index === 0 || pan > stops[index - 1]), 'stops rise, none repeated')
assert.equal(getLineMapPanStops(wide)[0], 0)

// Wider than the whole line: no panning at all.
assert.equal(getLineMapPanMax(LINE_MAP_END_X + 100), 0)
assert.deepEqual(getLineMapPanStops(LINE_MAP_END_X + 100), [0])

console.log('lineMapPanLimits: pan limits follow the window width')
