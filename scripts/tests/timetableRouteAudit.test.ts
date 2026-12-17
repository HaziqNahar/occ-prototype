import assert from 'node:assert/strict'
import { createTimetableRouteAudit, createTimetableRouteAuditReport } from '../audit-timetable-routes.ts'

const audit = createTimetableRouteAudit()
const coverageCountsByRouteId = new Map(audit.coverages.map((coverage) => [
  coverage.path.id,
  coverage.rowCount,
]))

const report = createTimetableRouteAuditReport()

assert.equal(audit.rows.length, 759)
assert.equal(audit.resolvedRows.length, 759)
assert.equal(audit.unresolvedRows.length, 0)
// Each PGC trip on the platform the timetable names (B2): PGCN upper,
// PGCS lower. 379 arrivals (191 PGCN, 188 PGCS) and 380 departures (189
// PGCS, 191 PGCN), as the Weekday_03 PDFs give them. 1010 and 1012 run on to
// PGCS (page 2's top row), so no trip ends at PGL (B1).
assert.equal(coverageCountsByRouteId.get('timetable-skg-to-pgc-upper-mainline'), 46)
assert.equal(coverageCountsByRouteId.get('timetable-skg-to-pgcs'), 4)
assert.equal(coverageCountsByRouteId.get('timetable-hgn-through-to-pgc-upper-mainline'), 145)
assert.equal(coverageCountsByRouteId.get('timetable-hgn-through-to-pgcs'), 184)
assert.equal(coverageCountsByRouteId.get('timetable-hgn-through-to-pgl-upper-mainline'), undefined)
assert.equal(coverageCountsByRouteId.get('timetable-pgc-to-hgn-lower-mainline'), 182)
assert.equal(coverageCountsByRouteId.get('timetable-pgcn-to-hgn'), 139)
// Southbound services that end at SKG keep the SKG-ending path.
assert.equal(coverageCountsByRouteId.get('timetable-pgc-to-skg-lower-mainline'), 7)
assert.equal(coverageCountsByRouteId.get('timetable-pgcn-to-skg'), 52)
assert.deepEqual(audit.unusedRoutePaths.map((routePath) => routePath.id), [
  'timetable-pgc-skg-to-rt2-depot',
  'timetable-skg-to-pgl-upper-mainline',
  'timetable-hgn-through-to-pgl-upper-mainline',
  'timetable-pgl-to-hgn-lower-mainline',
  'timetable-pgl-to-skg-lower-mainline',
])
assert.equal(report.includes('Rows without station route: 0'), true)
assert.equal(report.includes('SKG -> PGC'), true)
assert.equal(report.includes('HGN -> PGC'), true)
assert.equal(report.includes('PGC -> HGN'), true)
assert.equal(report.includes('PGC -> SKG'), true)
assert.equal(report.includes('Unused station route definitions: 5'), true)
assert.equal(report.includes('PGC via SKG -> RT2_DEPOT'), true)
assert.equal(report.includes('timetable-pgc-to-selected-skg-lower-mainline'), false)
