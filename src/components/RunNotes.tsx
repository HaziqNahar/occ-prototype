import { useEffect, useRef, useState } from 'react'
import { loadRunNotes, saveRunNotes } from '../backendClient'
import { formatClock, formatDateTime } from '../history'
import type { RunNotesRecord } from '../reportNotes'
import { absorbNotesRecord, clearNotesDraft, EMPTY_NOTES_EDITOR, readNotesDraft, writeNotesDraft } from '../runNotesDraft'
import type { NotesEditorState } from '../runNotesDraft'
import NotesOnRecord from './NotesOnRecord'

type RunNotesProps = {
  // Shown, read-only, while notes cannot be written yet.
  closedText?: string
  onRecord?: (record: RunNotesRecord) => void
  // Words can be written: the run has started. Before Start there is no run
  // to keep them with (R4), so the editor waits.
  open: boolean
  // Changes when the run's state changes (it ends): the record is read again.
  refreshKey?: string
  runId: string
  // Names the run on a kept draft.
  title: string
  userId: string
}

type ActionState =
  | { state: 'idle' }
  | { state: 'saving' | 'signing' }
  | { at: string; state: 'saved' | 'signed' }
  | { message: string; state: 'error' }

// The trainer's notes on one run, the same on the Report and in History (R3,
// R20). Save keeps the words; Sign off signs exactly the words shown, once
// the run has ended. Every write names the version it was made over: a
// stale one is refused and the trainer's words stay, beside the saved ones,
// to compare. Unsaved words are kept in this browser until saved or
// discarded (runNotesDraft.ts).
function RunNotes({ closedText = 'Notes open when the run starts.', onRecord, open, refreshKey, runId, title, userId }: RunNotesProps) {
  const [editor, setEditor] = useState<NotesEditorState>(EMPTY_NOTES_EDITOR)
  const [loadError, setLoadError] = useState(false)
  const [action, setAction] = useState<ActionState>({ state: 'idle' })
  const onRecordRef = useRef(onRecord)

  useEffect(() => {
    onRecordRef.current = onRecord
  })

  // Read on open, when the run's state changes, and when the window comes back
  // to the front (another window may have written).
  useEffect(() => {
    if (!open) {
      return undefined
    }

    let live = true
    const load = () => {
      loadRunNotes(runId)
        .then((fresh) => {
          if (live) {
            const draft = readNotesDraft(userId, runId)

            setEditor((current) => absorbNotesRecord(current, fresh, draft))
            setLoadError(false)
            onRecordRef.current?.(fresh)
          }
        })
        .catch(() => {
          if (live) {
            setLoadError(true)
          }
        })
    }
    const onFront = () => {
      if (document.visibilityState === 'visible') {
        load()
      }
    }

    load()
    window.addEventListener('focus', onFront)
    document.addEventListener('visibilitychange', onFront)

    return () => {
      live = false
      window.removeEventListener('focus', onFront)
      document.removeEventListener('visibilitychange', onFront)
    }
  }, [open, refreshKey, runId, userId])

  const { conflict, kept, record, text } = editor
  const dirty = Boolean(record) && text !== record!.notes

  // Words not yet on the server stay in this browser.
  useEffect(() => {
    if (!record) {
      return
    }

    if (dirty || conflict) {
      writeNotesDraft(userId, { baseVersion: editor.base, runId, text, title })
    } else if (!kept) {
      clearNotesDraft(userId, runId)
    }
  }, [conflict, dirty, editor.base, kept, record, runId, text, title, userId])

  const write = (signOff: boolean) => {
    if (!record) {
      return
    }

    const sent = text
    const version = editor.base

    setAction({ state: signOff ? 'signing' : 'saving' })
    saveRunNotes({ notes: sent, runId, signOff, version })
      .then((result) => {
        if (result.ok) {
          setEditor((current) => ({ ...current, base: result.record.version, conflict: null, record: result.record, restored: false }))
          setAction({ at: formatClock(), state: signOff ? 'signed' : 'saved' })
          onRecordRef.current?.(result.record)
          return
        }

        const latest = result.refusal.current

        // The words were saved after all (an earlier try the server took late).
        if (latest && result.refusal.error === 'stale_version' && latest.notes === sent && (!signOff || latest.status === 'signed')) {
          setEditor((current) => ({ ...current, base: latest.version, conflict: null, record: latest, restored: false }))
          setAction({ at: formatClock(), state: signOff ? 'signed' : 'saved' })
          onRecordRef.current?.(latest)
          return
        }

        if (latest) {
          setEditor((current) => (result.refusal.error === 'stale_version' ? { ...current, conflict: latest, record: latest } : { ...current, record: latest }))
          onRecordRef.current?.(latest)
        }

        setAction({ message: result.refusal.message, state: 'error' })
      })
      .catch((error: Error) => setAction({ message: error.message, state: 'error' }))
  }

  const takeSaved = () => {
    if (conflict) {
      setEditor({ ...EMPTY_NOTES_EDITOR, base: conflict.version, record: conflict, text: conflict.notes })
      setAction({ state: 'idle' })
    }
  }
  const keepMine = () => {
    if (conflict) {
      setEditor((current) => ({ ...current, base: conflict.version, conflict: null, record: conflict }))
      setAction({ state: 'idle' })
    }
  }
  // Words kept from before, written over an older version: into the editor
  // (then saved over the current one), or dropped.
  const takeKept = (take: boolean) => {
    if (kept) {
      setEditor((current) => ({ ...current, kept: null, restored: take, text: take ? kept.text : current.text }))
    }
  }
  // Back to the saved words; the kept draft goes too.
  const discard = () => {
    if (record && !conflict) {
      setEditor({ ...EMPTY_NOTES_EDITOR, base: record.version, record, text: record.notes })
      setAction({ state: 'idle' })
    }
  }

  const ready = open && Boolean(record) && !loadError
  const ended = Boolean(record?.exists && !record.draft)
  const busy = action.state === 'saving' || action.state === 'signing'
  const showSignOff = open && (!ended || dirty || record?.status !== 'signed')
  const signed = record?.signed ?? null
  const status = !open || !record
    ? null
    : record.draft
      ? { label: 'Draft', tone: 'draft' }
      : record.status === 'signed' && signed
        ? { label: `Signed: ${signed.by}, ${formatDateTime(signed.at)}`, tone: 'signed' }
        : record.status === 'amended'
          ? { label: 'Changed after sign-off', tone: 'amended' }
          : { label: 'Not signed', tone: 'unsigned' }
  const versions = record?.revisions ?? []

  return (
    <section className="run-notes">
      <div className="run-notes-head">
        <h3>Trainer notes</h3>
        {status && <span className={`run-notes-status is-${status.tone}`} data-testid="notes-status">{status.label}</span>}
      </div>

      <div className="run-notes-edit">
        {conflict && (
          <div className="run-notes-conflict" role="alert">
            <p>
              Changed in another window{conflict.savedBy ? ` by ${conflict.savedBy}` : ''}{conflict.savedAt ? ` at ${formatClock(new Date(conflict.savedAt))}` : ''}.
              {' '}Your text is kept below.
            </p>
            <div className="run-notes-compare">
              <small>Saved</small>
              <p className="notes-text">{conflict.notes || '(empty)'}</p>
            </div>
            <div className="report-notes-actions">
              <button type="button" onClick={takeSaved}>Use saved</button>
              <button type="button" onClick={keepMine}>Keep mine</button>
            </div>
          </div>
        )}

        {kept && (
          <div className="run-notes-conflict" role="status">
            <p>Unsaved notes from {formatClock(new Date(kept.at))}, written before the last save.</p>
            <div className="run-notes-compare">
              <small>Unsaved</small>
              <p className="notes-text">{kept.text || '(empty)'}</p>
            </div>
            <div className="report-notes-actions">
              <button type="button" onClick={() => takeKept(true)}>Use these</button>
              <button type="button" onClick={() => takeKept(false)}>Discard</button>
            </div>
          </div>
        )}

        <textarea
          aria-label="Trainer notes"
          className={text ? 'has-text' : undefined}
          data-run-id={runId}
          onChange={(event) => {
            const value = event.target.value

            setEditor((current) => ({ ...current, text: value }))
            setAction((current) => (current.state === 'saved' || current.state === 'signed' ? { state: 'idle' } : current))
          }}
          placeholder={!open ? closedText : ready ? 'Add feedback for the trainee…' : loadError ? '' : 'Loading notes…'}
          readOnly={!ready || Boolean(kept)}
          rows={3}
          value={open ? text : ''}
        />

        {open && (
          <div className="report-notes-actions">
            <button type="button" className="is-primary" disabled={!ready || !dirty || Boolean(conflict || kept) || busy} onClick={() => write(false)}>
              {action.state === 'saving' ? 'Saving…' : 'Save notes'}
            </button>
            {showSignOff && (
              <button
                type="button"
                disabled={!ready || !ended || Boolean(conflict || kept) || busy}
                onClick={() => write(true)}
                title={ended ? undefined : 'Sign off after the run ends.'}
              >
                {action.state === 'signing' ? 'Signing…' : 'Sign off'}
              </button>
            )}
            {dirty && !conflict && <button type="button" disabled={busy} onClick={discard}>Discard</button>}
            {action.state === 'saved' && !dirty && <span className="report-saved" role="status">Saved {action.at}</span>}
            {dirty && !busy && action.state !== 'error' && (
              <span className="run-notes-unsaved" role="status">{editor.restored ? 'Unsaved notes restored' : 'Unsaved'}</span>
            )}
            {action.state === 'error' && !conflict && <span className="report-save-error" role="alert">{action.message}</span>}
            {loadError && <span className="report-save-error" role="alert">Notes not loaded. Reload the page.</span>}
          </div>
        )}

        {versions.length > 1 && (
          <details className="report-fold run-notes-versions">
            <summary>Versions ({versions.length})</summary>
            <ol>
              {[...versions].reverse().map((revision) => (
                <li key={`${revision.version}-${revision.at}`}>
                  <small>
                    {revision.kind === 'signed' ? 'Signed' : revision.kind === 'imported' ? 'On record' : 'Saved'}
                    {revision.by ? `: ${revision.by}` : ''}, {formatDateTime(revision.at)}
                  </small>
                  <p className="notes-text">{revision.notes || '(empty)'}</p>
                </li>
              ))}
            </ol>
          </details>
        )}
      </div>

      {record && <NotesOnRecord className="run-notes-print" notes={record.notes} signed={signed} status={record.status} />}
    </section>
  )
}

export default RunNotes
