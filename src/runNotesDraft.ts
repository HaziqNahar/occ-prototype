// Unsaved trainer notes, kept in this browser per trainer and run until they
// are saved or discarded: a new run, another page, another run in History, a
// reload or a sign-out does not lose them (R20). baseVersion is the version
// the words were written over, so a draft restored after the notes changed
// elsewhere is shown as a conflict, never saved over them.

import type { RunNotesRecord } from './reportNotes'

const PREFIX = 'occ.notes.draft.v1:'
// Drafts left this long are dropped.
const MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000

export type NotesDraft = {
  at: number
  baseVersion: number
  runId: string
  text: string
  // The lesson and when it ran, to name the run in a notice.
  title?: string
}

function storage() {
  try {
    return typeof window === 'undefined' ? null : window.localStorage
  } catch {
    return null
  }
}

const keyOf = (userId: string, runId: string) => `${PREFIX}${userId}:${runId}`

function parse(value: string | null): NotesDraft | null {
  if (!value) {
    return null
  }

  try {
    const draft = JSON.parse(value) as Partial<NotesDraft>

    return typeof draft.text === 'string' && typeof draft.runId === 'string' && typeof draft.baseVersion === 'number' && typeof draft.at === 'number'
      ? draft as NotesDraft
      : null
  } catch {
    return null
  }
}

export function readNotesDraft(userId: string, runId: string) {
  return parse(storage()?.getItem(keyOf(userId, runId)) ?? null)
}

export function writeNotesDraft(userId: string, draft: Omit<NotesDraft, 'at'>) {
  try {
    storage()?.setItem(keyOf(userId, draft.runId), JSON.stringify({ ...draft, at: Date.now() }))
  } catch {
    // A full or blocked store: the words stay on the page only.
  }
}

export function clearNotesDraft(userId: string, runId: string) {
  try {
    storage()?.removeItem(keyOf(userId, runId))
  } catch {
    // Nothing to clear.
  }
}

// This trainer's drafts, newest first; old ones are dropped on the way.
export function listNotesDrafts(userId: string): NotesDraft[] {
  const store = storage()

  if (!store) {
    return []
  }

  const prefix = `${PREFIX}${userId}:`
  const drafts: NotesDraft[] = []

  for (let index = store.length - 1; index >= 0; index -= 1) {
    const key = store.key(index)

    if (!key?.startsWith(prefix)) {
      continue
    }

    const draft = parse(store.getItem(key))

    if (!draft || Date.now() - draft.at > MAX_AGE_MS) {
      store.removeItem(key)
    } else {
      drafts.push(draft)
    }
  }

  return drafts.sort((left, right) => right.at - left.at)
}

// The notes editor (components/RunNotes.tsx): the words on the page, the
// record they belong to, and the version they were written over.
export type NotesEditorState = {
  // The version the words were written over. Without a conflict it is the
  // record's own.
  base: number
  // A newer version on the server than the one the words were written over:
  // the trainer compares and chooses before anything is saved.
  conflict: RunNotesRecord | null
  // Words kept in this browser over an older version (another window, a
  // page left earlier): shown beside the saved words, never put in their
  // place unasked.
  kept: NotesDraft | null
  record: RunNotesRecord | null
  restored: boolean
  text: string
}

export const EMPTY_NOTES_EDITOR: NotesEditorState = { base: 0, conflict: null, kept: null, record: null, restored: false, text: '' }

// A record read from the server, taken into the editor without losing words.
export function absorbNotesRecord(current: NotesEditorState, fresh: RunNotesRecord, draft: NotesDraft | null): NotesEditorState {
  if (!current.record) {
    // First read: words kept from before (another page, a reload) come back
    // into the editor when written over this version; over an older one they
    // wait beside the saved words for the trainer to choose.
    if (draft && draft.text !== fresh.notes) {
      return draft.baseVersion === fresh.version
        ? { ...EMPTY_NOTES_EDITOR, base: fresh.version, record: fresh, restored: true, text: draft.text }
        : { ...EMPTY_NOTES_EDITOR, base: fresh.version, kept: draft, record: fresh, text: fresh.notes }
    }

    return { ...EMPTY_NOTES_EDITOR, base: fresh.version, record: fresh, text: fresh.notes }
  }

  if (current.conflict) {
    return { ...current, conflict: fresh, record: fresh }
  }

  if (fresh.version === current.base) {
    return { ...current, record: fresh }
  }

  // Changed elsewhere: taken when nothing is typed here, or when it holds
  // these very words (a save that landed late); otherwise a conflict.
  return current.text === current.record.notes || current.text === fresh.notes
    ? { ...current, base: fresh.version, record: fresh, text: current.text === current.record.notes ? fresh.notes : current.text }
    : { ...current, conflict: fresh, record: fresh }
}
