import { formatDateTime } from '../history'
import { getNotesOnRecord } from '../reportNotes'
import type { NotesStatus, SignedNotes } from '../reportNotes'

// The notes as on record, read-only: the signed version and its signer
// first, then words not covered by a sign-off. What print shows, and what a
// trainee sees of their own run.
function NotesOnRecord({ className, notes, signed, status }: { className?: string; notes: string; signed?: SignedNotes | null; status: NotesStatus }) {
  const record = getNotesOnRecord({ notes, signed, status })

  return (
    <div className={`notes-on-record${className ? ` ${className}` : ''}`}>
      {record.signedBy && (
        <div>
          <p className="notes-text">{record.signedNotes ?? 'Signed words not kept (signed before versions were kept).'}</p>
          <small>Signed: {record.signedBy}, {formatDateTime(record.signedAt)}</small>
        </div>
      )}
      {record.unsignedNotes && (
        <div>
          {record.signedBy && <small>Changed after sign-off, not signed:</small>}
          <p className="notes-text">{record.unsignedNotes}</p>
          {!record.signedBy && <small>Not signed</small>}
        </div>
      )}
      {!record.signedBy && !record.unsignedNotes && <small>No notes. Not signed.</small>}
    </div>
  )
}

export default NotesOnRecord
