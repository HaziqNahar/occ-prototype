import assert from 'node:assert/strict'
import { getMonitorLockState } from '../../src/monitorLock'
import { LINE_MAP_LOST_TRAINEE_NOTE } from '../../src/session-commands/lineMapLost'
import { getOnlineMonitors, getReconnectingMonitors, getScreenPresence } from '../../src/sessionPresence'
import { createInitialSession, getAlarmBannerRows, getAlarmTotalTitle, isReferenceAlarm } from '../../src/sessionState'
import type { OccSessionState, SessionScreenRole, SimulationOwner } from '../../src/types'

// Monitor continuity (OCC-08), the bounded report save (OCC-20) and the
// reference alarm rows (OCC-14).

const now = Date.UTC(2026, 11, 16, 1, 0)
const base = createInitialSession()
const screen = (role: SessionScreenRole, secondsAgo: number, status: 'ONLINE' | 'OFFLINE' = 'ONLINE') => ({
  joinedAt: new Date(now - 600_000).toISOString(),
  label: role,
  lastSeenAt: new Date(now - secondsAgo * 1000).toISOString(),
  role,
  route: '/screen/line-map' as const,
  sourceId: `${role}-window`,
  status,
})
type ScreenEntry = ReturnType<typeof screen>
type Screens = Partial<Record<SessionScreenRole, ScreenEntry>>
function withScreens(screens: Screens): OccSessionState {
  return { ...base, sessionMeta: { ...base.sessionMeta, screens } }
}

// Presence: a closed window is closed at once, a late beat is reconnecting,
// and three missed beats are closed.
{
  const session = withScreens({
    ALARM: screen('ALARM', 5),
    LINE_MAP: screen('LINE_MAP', 2, 'OFFLINE'),
    TIMETABLE: screen('TIMETABLE', 30),
  })

  assert.equal(getScreenPresence(session, 'ALARM', now), 'ONLINE')
  assert.equal(getScreenPresence(session, 'LINE_MAP', now), 'CLOSED', 'closed now, though seen 2 s ago')
  assert.equal(getScreenPresence(session, 'TIMETABLE', now), 'RECONNECTING')
  assert.deepEqual(getOnlineMonitors(session, now).map((monitor) => monitor.role), ['ALARM'])
  assert.deepEqual(getReconnectingMonitors(session, now).map((monitor) => monitor.role), ['TIMETABLE'])
  assert.equal(getScreenPresence(withScreens({ TIMETABLE: screen('TIMETABLE', 46) }), 'TIMETABLE', now), 'CLOSED')
  assert.equal(getScreenPresence(withScreens({}), 'ALARM', now), 'CLOSED')
}

// The trainee's monitors say how to get a closed Line Map back while it is
// still closed, in the same words as the trainee's page; once it is back,
// they wait for the trainer.
{
  const traineeOwner: SimulationOwner = {
    label: 'Monitor 02 - Line Map',
    lastSeenAt: new Date(now).toISOString(),
    since: new Date(now).toISOString(),
    sourceId: 'trainee-window',
    userId: 'alex.tan',
    userRole: 'trainee',
  }
  const paused: OccSessionState = {
    ...base,
    runPause: { at: now, reason: 'LINE_MAP_LOST', simSeconds: 100 },
    scenarioMode: 'PAUSED',
    trainees: [{ email: 'alex.tan', joinedAt: '09:00', name: 'Alex Tan' } as OccSessionState['trainees'][number]],
  } as OccSessionState
  const withOwner = (owner?: SimulationOwner): OccSessionState => ({ ...paused, sessionMeta: { ...paused.sessionMeta, simulationOwner: owner } })

  assert.equal(getMonitorLockState(withOwner(), false, now)?.text, LINE_MAP_LOST_TRAINEE_NOTE)
  assert.equal(getMonitorLockState(withOwner(traineeOwner), false, now)?.text, 'Paused. Waiting for your trainer to resume.')
  assert.equal(getMonitorLockState(withOwner(), false)?.text, 'Paused. Waiting for your trainer to resume.', 'without a time, as before')
}

// Reference rows are told apart from this exercise's alarms.
{
  const rows = base.alarmSummaryRows

  assert.ok(rows.length > 0 && rows.every(isReferenceAlarm))
  assert.ok(getAlarmBannerRows(rows).every((row) => row.reference))

  const raised = { ...rows[0], asset: 'EMU/316/TRN/XXXXXX', description: 'Train 316 Car 3: Saloon Door Failure', timestamp: '16/12/26 09:00:01' }

  assert.equal(isReferenceAlarm(raised), false)
  assert.equal(getAlarmBannerRows([raised, ...rows]).at(-1)?.reference, undefined)
  assert.equal(getAlarmTotalTitle([raised, ...rows]), '63 reference + 1 in this exercise')
}

// Opening a monitor reuses its window: one already open is brought forward,
// not reloaded; a blocked pop-up is reported.
{
  type FakeWindow = { focused: number; location: { href: string; pathname: string; search: string } }
  const named = new Map<string, FakeWindow>()
  let blocked = false
  const fakeWindow = (href: string): FakeWindow => {
    const url = new URL(href, 'http://occ.test')

    return { focused: 0, location: { href: url.href, pathname: url.pathname, search: url.search } }
  }
  const globals = globalThis as unknown as { window?: unknown }
  const previousWindow = globals.window

  globals.window = {
    location: { host: 'occ.test', href: 'http://occ.test/screen/line-map?session=ABCD', search: '?session=ABCD' },
    open: (_url: string, name: string) => {
      if (blocked) {
        return null
      }

      const existing = named.get(name) ?? fakeWindow('about:blank')

      named.set(name, existing)

      return {
        focus: () => {
          existing.focused += 1
        },
        get location() {
          return {
            get href() {
              return existing.location.href
            },
            set href(value: string) {
              Object.assign(existing, { location: fakeWindow(value).location })
            },
            get pathname() {
              return existing.location.pathname
            },
            get search() {
              return existing.location.search
            },
          }
        },
      }
    },
  }

  try {
    const { getMonitorWindow, getWindowExercise, openMonitorWindow } = await import('../../src/occMonitors')
    const exercise = getWindowExercise()

    assert.deepEqual(exercise, { code: 'ABCD' })
    assert.equal(getMonitorWindow('/screen/alarms', exercise).name, 'occ-monitor-1-alarms-ABCD')

    // New: opened at the monitor's address.
    assert.equal(openMonitorWindow('/screen/alarms', exercise), true)

    const alarms = named.get('occ-monitor-1-alarms-ABCD')!

    assert.equal(alarms.location.pathname, '/screen/alarms')
    assert.equal(alarms.location.search, '?session=ABCD')

    // Already open: brought forward, the same page (not reloaded).
    const page = alarms.location

    assert.equal(openMonitorWindow('/screen/alarms', exercise), true)
    assert.equal(alarms.location, page)
    assert.equal(alarms.focused, 2)

    blocked = true
    assert.equal(openMonitorWindow('/screen/timetable', exercise), false)
  } finally {
    globals.window = previousWindow
  }
}

// A notes save ends: no answer within the limit, no connection or a server
// error each say so, keep the notes and invite a retry. A stale save comes
// back as the server's refusal with the record as it stands (R3).
{
  const globals = globalThis as unknown as { fetch: typeof fetch; window?: unknown }
  const previousFetch = globals.fetch
  const previousWindow = globals.window

  globals.window = { location: { hostname: '127.0.0.1', protocol: 'http:' } }

  try {
    const { saveRunNotes } = await import('../../src/backendClient')

    globals.fetch = ((_url: string, init?: RequestInit) => new Promise((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => reject(new Error('aborted')))
    })) as typeof fetch

    const started = Date.now()

    await assert.rejects(saveRunNotes({ notes: 'notes', runId: 'run-1', timeoutMs: 50, version: 0 }), /No answer from the server. Your notes are kept. Try again./)
    assert.ok(Date.now() - started < 2000)

    globals.fetch = (() => Promise.reject(new TypeError('Failed to fetch'))) as typeof fetch
    await assert.rejects(saveRunNotes({ notes: 'notes', runId: 'run-1', timeoutMs: 50, version: 0 }), /Not saved: no connection to the server/)

    globals.fetch = (() => Promise.resolve(new Response('{}', { status: 500 }))) as typeof fetch
    await assert.rejects(saveRunNotes({ notes: 'notes', runId: 'run-1', timeoutMs: 50, version: 0 }), /Not saved \(server error 500\)/)

    globals.fetch = (() => Promise.resolve(new Response(JSON.stringify({ ok: true, record: { notes: 'notes', version: 1 } }), { status: 201 }))) as typeof fetch
    assert.deepEqual(await saveRunNotes({ notes: 'notes', runId: 'run-1', timeoutMs: 50, version: 0 }), { ok: true, record: { notes: 'notes', version: 1 } })

    globals.fetch = (() => Promise.resolve(new Response(JSON.stringify({ current: { notes: 'newer', version: 2 }, error: 'stale_version', message: 'Changed in another window. Your text is kept.' }), { status: 409 }))) as typeof fetch
    assert.deepEqual(await saveRunNotes({ notes: 'notes', runId: 'run-1', timeoutMs: 50, version: 1 }), {
      ok: false,
      refusal: { current: { notes: 'newer', version: 2 }, error: 'stale_version', message: 'Changed in another window. Your text is kept.' },
    })
  } finally {
    globals.fetch = previousFetch
    globals.window = previousWindow
  }
}
