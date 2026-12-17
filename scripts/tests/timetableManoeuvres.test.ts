import assert from 'node:assert/strict'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { getNelTimetableServices, getServiceManoeuvres, NEL_TIMETABLE_NAMES } from '../../src/data/nelTimetable'
import TimetableMonitorContent from '../../src/screens/TimetableMonitorContent'
import { createInitialSession } from '../../src/sessionState'
import { launchLessons } from '../../src/training-scenarios/launchLessonTrains'
import { withdrawalLessons } from '../../src/training-scenarios/withdrawalLessonTrains'
import type { OccSessionState } from '../../src/types'

// Monitor 03's Manoeuvre before / after (Haziq, 17 Dec; SBST at the 4 Dec dry
// run: "not supposed to be empty"): the trip's note from SBST's timetable,
// word for word. A launch trip shows RT1 Ins before; a withdrawal trip shows
// W'draw after; a trip without a note keeps "-".

const base = createInitialSession()

// The row's cells as Monitor 03 renders them, for the session's view.
function renderedRow(session: OccSessionState, train: string, sched: string) {
  const markup = renderToStaticMarkup(createElement(TimetableMonitorContent, { dispatch: () => undefined, onNavigate: () => undefined, session } as never))
  const row = markup.match(new RegExp(`data-testid="timetable-row-${train}-${sched}"[^>]*>([\\s\\S]*?)</button>`))?.[1]

  assert.ok(row, `row ${train} ${sched} on Monitor 03`)

  const cells = [...row.matchAll(/<span>([\s\S]*?)<\/span>|<span><\/span>/g)].map((match) => (match[1] ?? '').replace(/&#x27;|&#39;/g, "'"))

  return { after: cells[12], before: cells[5], destination: cells[10], origin: cells[3] }
}

// Every lesson train's trip (Launch AM/PM, Withdrawal AM/PM) on the screen.
const nb = { ...base, timetableView: { direction: 'NB' as const, station: 'SKG' } }
const sb = { ...base, timetableView: { direction: 'SB' as const, station: 'SKG' } }

for (const lesson of launchLessons) {
  for (const train of lesson.trains) {
    const row = renderedRow(nb, train.trainId, train.scheduleNumber)

    assert.equal(row.before, 'RT1 Ins', `${lesson.title} ${train.trainId}: before`)
    assert.equal(row.after, '-', `${lesson.title} ${train.trainId}: after`)
  }
}

for (const lesson of withdrawalLessons) {
  for (const train of lesson.trains) {
    const row = renderedRow(sb, train.trainId, train.scheduleNumber)

    assert.equal(row.before, '-', `${lesson.title} ${train.trainId}: before`)
    assert.equal(row.after, "W'draw", `${lesson.title} ${train.trainId}: after`)
  }
}

assert.deepEqual(launchLessons.map((lesson) => lesson.trains.map((train) => train.trainId).join(' ')), ['313 316 319', '353 356 360'])
assert.deepEqual(withdrawalLessons.map((lesson) => lesson.trains.map((train) => train.trainId).join(' ')), ['336 338 341 343', '350 352 355 358'])

// A trip without a note keeps "-" at both ends.
{
  const plain = getNelTimetableServices('NEL_OTES_Weekday_03').find((service) => service.run === 'NB' && service.notes.length === 0)!
  const row = renderedRow(nb, plain.serviceNo, plain.scheduleNo)

  assert.deepEqual([row.before, row.after], ['-', '-'])
}

// The rule, note by note: as SBST writes it, never renamed.
assert.deepEqual(getServiceManoeuvres(['RT1 Ins']), { after: '', before: 'RT1 Ins' })
assert.deepEqual(getServiceManoeuvres(["W'draw"]), { after: "W'draw", before: '' })

for (const note of ['@ OTPN', '@ HBF1', '@ HBFC', '@ PGC2', '1st SB', 'OTES START']) {
  assert.deepEqual(getServiceManoeuvres([note]), { after: '', before: note }, note)
}

for (const note of ['Last NB', 'Last SB', 'OTES END']) {
  assert.deepEqual(getServiceManoeuvres([note]), { after: note, before: '' }, note)
}

assert.deepEqual(getServiceManoeuvres([]), { after: '', before: '' })

// In both timetables: every RT1 Ins trip starts at SKG and every W'draw trip
// ends there, which is why one goes before and the other after.
for (const timetable of NEL_TIMETABLE_NAMES) {
  for (const service of getNelTimetableServices(timetable)) {
    if (service.notes.includes('RT1 Ins')) assert.equal(service.originPoint, 'SKG', `${timetable} ${service.scheduleNo}`)
    if (service.notes.includes("W'draw")) assert.equal(service.destinationPoint, 'SKG', `${timetable} ${service.scheduleNo}`)
  }
}

console.log('timetableManoeuvres tests passed')
