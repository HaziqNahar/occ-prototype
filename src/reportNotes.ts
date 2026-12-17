// A run's trainer notes as one record with one rule, on every write path
// (Report, History, any API): a write names the version it was made over and
// a stale one is refused; a sign-off is its own action and signs one exact
// version; an edit after it leaves the signed version, and who signed it, on
// record. Shared by the server (server/sessionStore.ts) and the pages.

// The version a trainer signed: its words, who and when. A sign-off from
// before versions were kept whose words were changed later has notes and
// version null: the signed words were not kept.
export type SignedNotes = {
  at: string
  by: string
  byId?: string
  notes: string | null
  version: number | null
}

// One write, oldest first. imported: the record as it stood when versions
// began to be kept.
export type NotesRevision = {
  at: string
  by: string | null
  kind: 'imported' | 'saved' | 'signed'
  notes: string
  version: number
}

// unsigned: never signed. signed: the sign-off covers the current version.
// amended: changed since the last sign-off.
export type NotesStatus = 'amended' | 'signed' | 'unsigned'

export type RunNotesRecord = {
  // The run is still going: notes are kept with it, sign-off waits.
  draft: boolean
  // The run has a record on the server.
  exists: boolean
  notes: string
  revisions: NotesRevision[]
  runId: string
  savedAt?: string
  savedBy?: string
  signed: SignedNotes | null
  status: NotesStatus
  version: number
}

// What a refused write says, with the record as it now stands.
export type NotesWriteRefusal = {
  current?: RunNotesRecord
  error: 'no_run' | 'not_ended' | 'stale_run' | 'stale_version' | 'version_required'
  message: string
}

export const NOTES_MAX_LENGTH = 10_000

export const NOTES_MESSAGES = {
  noRun: 'Start the run first.',
  notEnded: 'Sign off after the run ends.',
  staleRun: 'That run is no longer open. Reload the page.',
  staleVersion: 'Changed in another window. Your text is kept.',
  versionRequired: 'Reload the page, then save again.',
} as const

export function getNotesStatus(version: number, signed: SignedNotes | null | undefined): NotesStatus {
  return !signed ? 'unsigned' : signed.version === version ? 'signed' : 'amended'
}

// The notes as print, CSV and a trainee read them: the signed version and its
// signer first; words changed since, or never signed, marked as not signed.
export type NotesOnRecord = {
  signedNotes?: string
  signedBy?: string
  signedAt?: string
  statusLabel: string
  // Words not covered by a sign-off.
  unsignedNotes?: string
}

export function getNotesOnRecord({ notes, signed, status }: { notes: string; signed?: SignedNotes | null; status: NotesStatus }): NotesOnRecord {
  if (status === 'unsigned' || !signed) {
    return { statusLabel: 'Not signed', unsignedNotes: notes || undefined }
  }

  const signedPart = {
    signedAt: signed.at,
    signedBy: signed.by,
    signedNotes: signed.notes ?? undefined,
  }

  return status === 'signed'
    ? { ...signedPart, statusLabel: 'Signed' }
    : { ...signedPart, statusLabel: 'Changed after sign-off', unsignedNotes: notes || undefined }
}
