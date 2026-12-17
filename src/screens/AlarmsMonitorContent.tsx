import { useMemo, useState } from 'react'
import { getCommsLog } from '../comms/commsCatalog'
import type { CommsChannel } from '../comms/commsCatalog'
import CommsDialog from '../components/CommsDialog'
import { ScadaDomButton } from '../components/LegacyScadaFooter'
import ScadaDomSurface from '../components/ScadaDomSurface'
import ScadaFooter from '../components/ScadaFooter'
import { AlarmCallsHeaderDom, StationRibbon } from '../components/MonitorAlarmCalls'
import { NOT_IN_SIMULATOR } from '../scadaUnavailable'
import { getAlarmBannerRows, getAlarmSummaryCounts, getAlarmTotalTitle, isReferenceAlarm, REFERENCE_ALARM_TEXT } from '../sessionState'
import { getRunWindowsKey } from '../runWindows'
import { getMonitorCommandBlockedReason } from '../session-commands/runGuards'
import { getAlarmRowKey } from '../session-commands/types'
import type { AlarmSummaryRow } from '../types'
import type { MonitorScreenProps } from './monitorScreenTypes'
export default function AlarmsMonitorContent({
  onNavigate,
  session,
  dispatch,
}: MonitorScreenProps) {
  const rows = session.alarmSummaryRows
  // As at the OCC, nothing is selected until the operator clicks a row. Kept by
  // row key: new alarms are added at the top, which moves every row down.
  const [selectedKey, setSelectedKey] = useState<string | null>(null)
  // Only the live alarm list is built (OCC-14): Archives and Events stay on
  // the layout, disabled. The line under the table says what just happened.
  const [statusNote, setStatusNote] = useState('')
  const [commsChannel, setCommsChannel] = useState<CommsChannel | null>(null)
  const callLog = useMemo(() => getCommsLog(session.evidenceLog), [session.evidenceLog])
  const liveRows = rows.map((row, originalIndex) => ({ originalIndex, row }))
  const visibleRows = liveRows.slice(0, 20)
  const selectedIndex = selectedKey === null ? -1 : liveRows.findIndex(({ row }) => getAlarmRowKey(row) === selectedKey)
  const selectedEntry = selectedIndex >= 0 ? liveRows[selectedIndex] : undefined
  const selectedRow = selectedEntry?.row
  const { notAcknowledged, total: alarmTotal } = getAlarmSummaryCounts(rows)
  const liveRowIndexes = new Set(liveRows.map(({ originalIndex }) => originalIndex))

  const rowToneClass = (tone: AlarmSummaryRow['tone']) => {
    if (tone === 'red') {
      return 'is-red'
    }

    if (tone === 'grey') {
      return 'is-grey'
    }

    return 'is-yellow'
  }

  const selectAlarmRow = (index: number) => {
    const entry = liveRows[index]

    if (!entry) {
      setSelectedKey(null)
      setStatusNote('No live alarm row at this position')
      return
    }

    setSelectedKey(getAlarmRowKey(entry.row))
    setStatusNote(`Selected: ${entry.row.asset}`)
  }

  // The server decides whether this acknowledges the scenario's incident alarm,
  // which is the only scored acknowledgement.
  const acknowledgeRows = (indexes: ReadonlySet<number>, options: { keepRedTone?: boolean }, doneNote: string) => {
    void dispatch({
      keepRedTone: options.keepRedTone,
      rowKeys: rows.filter((_row, index) => indexes.has(index)).map(getAlarmRowKey),
      type: 'ACK_ALARMS',
    }).then(({ accepted, reason }) => {
      setStatusNote(accepted ? doneNote : reason ?? 'Alarm acknowledgement rejected')
    })
  }

  const acknowledgeSelected = () => {
    if (!selectedRow || selectedEntry === undefined) {
      setStatusNote('No live alarm selected for acknowledgement')
      return
    }

    acknowledgeRows(
      new Set([selectedEntry.originalIndex]),
      {},
      `Acknowledged selected alarm: ${selectedRow.asset}`,
    )
  }

  const acknowledgeAll = () => {
    if (liveRows.length === 0) {
      setStatusNote('No live alarm rows to acknowledge')
      return
    }

    acknowledgeRows(
      liveRowIndexes,
      { keepRedTone: true },
      'Acknowledged all visible live alarms',
    )
  }

  const printAlarmSummary = () => {
    setStatusNote('')
    window.print()
  }

  return (
    <ScadaDomSurface
      className="scada-dom-root--alarms"
      title={`Alarms | ${statusNote ? `${statusNote} | ` : ''}${selectedRow ? selectedRow.asset : 'No live alarm selected'} | ${notAcknowledged} pending`}
    >
      <AlarmCallsHeaderDom
        alarmBannerRows={getAlarmBannerRows(rows)}
        alarmNotAcknowledged={notAcknowledged}
        alarmTotal={alarmTotal}
        callLog={callLog}
        initialTab="alarms"
        onNavigate={onNavigate}
        onOpenComms={setCommsChannel}
      />
      <StationRibbon top={109} />
      <section className="alarm-dom-panel">
        <div className="alarm-dom-strip">Alarm summary display (filter: none)</div>
        <div className="alarm-dom-tabs" role="tablist">
          {(['Archives', 'Events', 'Alarms'] as const).map((tab) => (
            <button
              aria-selected={tab === 'Alarms'}
              className={tab === 'Alarms' ? 'is-active' : ''}
              disabled={tab !== 'Alarms'}
              key={tab}
              role="tab"
              title={tab === 'Alarms' ? undefined : NOT_IN_SIMULATOR}
              type="button"
            >
              {tab}
            </button>
          ))}
        </div>
        <div className="alarm-dom-controls">
          <label title={getAlarmTotalTitle(rows)}>Total <output>{alarmTotal}</output></label>
          <label>Not Acknowledged <output>{notAcknowledged}</output></label>
          <ScadaDomButton label="Ack. all" onClick={acknowledgeAll} />
          <ScadaDomButton label="Ack. selection" onClick={acknowledgeSelected} />
          <ScadaDomButton label="Unselect alarms" onClick={() => { setSelectedKey(null); setStatusNote('Alarm selection cleared') }} />
          <ScadaDomButton label="Help" onClick={() => setStatusNote('Select a live row, then acknowledge or inspect it.')} />
          <ScadaDomButton disabled label="Filter..." title={NOT_IN_SIMULATOR} />
          <ScadaDomButton label="Print" onClick={printAlarmSummary} />
          <ScadaDomButton label="Close" onClick={() => onNavigate('/')} />
          <label className="alarm-dom-sort">Sort column <output>TIMESTAMP - Descending</output></label>
        </div>
        <div className="alarm-dom-table" role="table">
          <div className="alarm-dom-row alarm-dom-row--head" role="row">
            <span>Ack</span>
            <span>AVL</span>
            <span>MMS</span>
            <span>TIMESTAMP</span>
            <span>ASSET</span>
            <span>DESCRIPTION</span>
            <span>VALUE</span>
          </div>
          {Array.from({ length: 20 }).map((_, index) => {
            const entry = visibleRows[index]

            if (!entry) {
              return <div className="alarm-dom-row alarm-dom-row--empty" key={`empty-${index}`} role="row" />
            }

            const isSelected = liveRows[selectedIndex]?.originalIndex === entry.originalIndex
            const reference = isReferenceAlarm(entry.row)

            return (
              <button
                aria-pressed={isSelected}
                className={`alarm-dom-row alarm-dom-row--data ${rowToneClass(entry.row.tone)} ${isSelected ? 'is-selected' : ''} ${reference ? 'is-reference' : ''}`}
                key={`${entry.originalIndex}-${entry.row.timestamp}-${entry.row.asset}-${entry.row.description}`}
                onClick={() => selectAlarmRow(index)}
                role="row"
                title={reference ? REFERENCE_ALARM_TEXT : undefined}
                type="button"
              >
                <span>{entry.row.ack}</span>
                <span>{entry.row.avl}</span>
                <span>{entry.row.mms}</span>
                <span>{entry.row.timestamp}</span>
                <span>{entry.row.asset}</span>
                <span>{entry.row.description}</span>
                <span>{entry.row.value}</span>
              </button>
            )
          })}
          <div className="scada-dom-scrollbar scada-dom-scrollbar--alarm">
            <i />
          </div>
        </div>
        {liveRows.length === 0 ? (
          <div className="alarm-dom-empty">No live alarm rows yet. Confirm a command on Monitor 02 to populate this table.</div>
        ) : null}
        {statusNote && <div aria-live="polite" className="alarm-dom-status" role="status" title={statusNote}>{statusNote}</div>}
      </section>
      {commsChannel && (
        <CommsDialog
          channel={commsChannel}
          key={getRunWindowsKey(session)}
          onClose={() => setCommsChannel(null)}
          onSend={(request) => dispatch({ request, type: 'LOG_CALL' })}
          sendBlockedReason={getMonitorCommandBlockedReason(session)}
          selectedTrainId={session.selectedTrainId}
          trainIds={session.trains.map((train) => train.id)}
        />
      )}
      <ScadaFooter active="TRAFFIC" leftMode="Train" status="MNADZRULS" />
    </ScadaDomSurface>
  )
}
