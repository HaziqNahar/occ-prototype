import { serverNowMs } from './serverTime'
import type { OccSessionState, SessionScreenRole } from './types'

// Screens heartbeat every 15 s. A window that closes (or leaves its monitor
// page) tells the server at once, so it shows as closed straight away. A
// window that only fell silent shows as reconnecting after a late beat, and
// as closed once three beats are missed.
const ONLINE_WINDOW_MS = 25_000
const RECONNECTING_WINDOW_MS = 45_000

export type MonitorPresence = 'ONLINE' | 'RECONNECTING' | 'CLOSED'

export const occMonitors: ReadonlyArray<{ label: string; role: SessionScreenRole }> = [
  { label: 'Alarms', role: 'ALARM' },
  { label: 'Line Map', role: 'LINE_MAP' },
  { label: 'Timetable', role: 'TIMETABLE' },
]

export function getScreenPresence(session: OccSessionState, role: SessionScreenRole, now = serverNowMs()): MonitorPresence {
  const screen = session.sessionMeta?.screens?.[role]
  const lastSeenAt = screen?.lastSeenAt ? Date.parse(screen.lastSeenAt) : Number.NaN

  if (!screen || screen.status === 'OFFLINE' || !Number.isFinite(lastSeenAt)) {
    return 'CLOSED'
  }

  const silentMs = now - lastSeenAt

  return silentMs <= ONLINE_WINDOW_MS ? 'ONLINE' : silentMs <= RECONNECTING_WINDOW_MS ? 'RECONNECTING' : 'CLOSED'
}

export function isScreenOnline(session: OccSessionState, role: SessionScreenRole, now = serverNowMs()) {
  return getScreenPresence(session, role, now) === 'ONLINE'
}

export function getOnlineMonitors(session: OccSessionState, now = serverNowMs()) {
  return occMonitors.filter((monitor) => isScreenOnline(session, monitor.role, now))
}

export function getReconnectingMonitors(session: OccSessionState, now = serverNowMs()) {
  return occMonitors.filter((monitor) => getScreenPresence(session, monitor.role, now) === 'RECONNECTING')
}
