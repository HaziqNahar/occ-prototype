import MonitorWorkspace from '../components/MonitorWorkspace'
import { useDocumentTitle } from '../components/useDocumentTitle'
import { getRunWindowsKey } from '../runWindows'
import TimetableMonitorContent from './TimetableMonitorContent'
import type { MonitorScreenProps } from './monitorScreenTypes'

export default function TimetableScreen({
  onNavigate,
  session,
  dispatch,
}: MonitorScreenProps) {
  useDocumentTitle('Monitor 03 Timetable')

  return (
    <MonitorWorkspace
      monitorLabel="MONITOR 03 - TIMETABLE"
      onNavigate={onNavigate}
      scadaFirst
      session={session}
      title="Traffic Timetable Monitor"
    >
      {/* A new lesson, reset or trainee starts the timetable clean (OCC-06). */}
      <TimetableMonitorContent key={getRunWindowsKey(session)} onNavigate={onNavigate} session={session} dispatch={dispatch} />
    </MonitorWorkspace>
  )
}
