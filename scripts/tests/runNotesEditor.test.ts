import assert from 'node:assert/strict'
import { getNotesOnRecord, getNotesStatus } from '../../src/reportNotes'
import type { RunNotesRecord } from '../../src/reportNotes'
import { getRunOutcomeView } from '../../src/runRecord'

// R3 / R20 in the browser: the notes editor's rules, the same on the Report
// and in History. Unsaved words are kept per trainer and run until saved or
// discarded, and come back after another page or a reload; words written over
// an older version wait beside the saved ones, never saved over newer notes. Print, CSV and a trainee read the signed version and signer.
const store = new Map<string, string>()
const globals = globalThis as unknown as { window?: unknown }
const previousWindow = globals.window

globals.window = {
  localStorage: {
    get length() {
      return store.size
    },
    getItem: (key: string) => store.get(key) ?? null,
    key: (index: number) => [...store.keys()][index] ?? null,
    removeItem: (key: string) => store.delete(key),
    setItem: (key: string, value: string) => store.set(key, value),
  },
}

try {
  const { absorbNotesRecord, clearNotesDraft, EMPTY_NOTES_EDITOR, listNotesDrafts, readNotesDraft, writeNotesDraft } = await import('../../src/runNotesDraft')
  const record = (version: number, notes: string, extra: Partial<RunNotesRecord> = {}): RunNotesRecord => ({
    draft: false,
    exists: true,
    notes,
    revisions: [],
    runId: 'S1#run-1',
    signed: null,
    status: 'unsigned',
    version,
    ...extra,
  })

  // Kept per trainer and run.
  writeNotesDraft('sam', { baseVersion: 2, runId: 'S1#run-1', text: 'Unsaved words', title: 'Train withdrawal' })
  writeNotesDraft('kim', { baseVersion: 0, runId: 'S1#run-1', text: 'Kim only' })
  assert.equal(readNotesDraft('sam', 'S1#run-1')?.text, 'Unsaved words')
  assert.equal(readNotesDraft('sam', 'S1#run-2'), null)
  assert.deepEqual(listNotesDrafts('sam').map((draft) => draft.runId), ['S1#run-1'])
  assert.equal(listNotesDrafts('kim')[0].text, 'Kim only')

  // A damaged or very old draft is dropped.
  store.set('occ.notes.draft.v1:sam:bad', '{')
  store.set('occ.notes.draft.v1:sam:old', JSON.stringify({ at: 0, baseVersion: 0, runId: 'old', text: 'x' }))
  assert.deepEqual(listNotesDrafts('sam').map((draft) => draft.runId), ['S1#run-1'])
  assert.equal(store.has('occ.notes.draft.v1:sam:old'), false)

  // First read: the unsaved words come back over the same version.
  const restored = absorbNotesRecord(EMPTY_NOTES_EDITOR, record(2, 'Saved words'), readNotesDraft('sam', 'S1#run-1'))

  assert.equal(restored.text, 'Unsaved words')
  assert.equal(restored.restored, true)
  assert.equal(restored.conflict, null)
  assert.equal(restored.base, 2)

  // The notes changed since (another window signed them): the saved words stay
  // in the editor; the kept words wait beside them, not put in their place.
  const stale = absorbNotesRecord(EMPTY_NOTES_EDITOR, record(3, 'Signed elsewhere', { status: 'signed' }), readNotesDraft('sam', 'S1#run-1'))

  assert.equal(stale.text, 'Signed elsewhere')
  assert.equal(stale.kept?.text, 'Unsaved words')
  assert.equal(stale.conflict, null)
  assert.equal(stale.base, 3)

  // Nothing kept, or the kept words already saved: the server's words.
  assert.equal(absorbNotesRecord(EMPTY_NOTES_EDITOR, record(1, 'Saved'), null).text, 'Saved')
  assert.equal(absorbNotesRecord(EMPTY_NOTES_EDITOR, record(5, 'Unsaved words'), readNotesDraft('sam', 'S1#run-1')).restored, false)

  // Read again later (window to the front, run ended).
  const open = absorbNotesRecord(EMPTY_NOTES_EDITOR, record(1, 'Saved', { draft: true }), null)

  assert.equal(absorbNotesRecord(open, record(1, 'Saved'), null).record?.draft, false, 'same version: the record moves on, the words stay')
  assert.equal(absorbNotesRecord(open, record(2, 'Newer'), null).text, 'Newer', 'nothing typed here: the newer words')

  const typing = { ...open, text: 'Typing here' }
  const clash = absorbNotesRecord(typing, record(2, 'Newer'), null)

  assert.equal(clash.text, 'Typing here')
  assert.equal(clash.conflict?.version, 2)
  assert.equal(clash.base, 1)
  // A save that landed late holds these very words: no conflict.
  assert.equal(absorbNotesRecord(typing, record(2, 'Typing here'), null).conflict, null)
  assert.equal(absorbNotesRecord(typing, record(2, 'Typing here'), null).base, 2)

  clearNotesDraft('sam', 'S1#run-1')
  assert.equal(readNotesDraft('sam', 'S1#run-1'), null)
  assert.equal(readNotesDraft('kim', 'S1#run-1')?.text, 'Kim only')
} finally {
  globals.window = previousWindow
}

// Status: a sign-off covers one version.
assert.equal(getNotesStatus(3, null), 'unsigned')
assert.equal(getNotesStatus(3, { at: 'x', by: 'Sam', notes: 'a', version: 3 }), 'signed')
assert.equal(getNotesStatus(4, { at: 'x', by: 'Sam', notes: 'a', version: 3 }), 'amended')
assert.equal(getNotesStatus(4, { at: 'x', by: 'Sam', notes: null, version: null }), 'amended')

// On record (print, CSV, trainee): the signed words and signer, then unsigned words.
const signedNotes = { at: '2026-12-16T08:00:00.000Z', by: 'Sam Lee', notes: 'Good', version: 3 }

assert.deepEqual(getNotesOnRecord({ notes: 'Good', signed: signedNotes, status: 'signed' }), {
  signedAt: signedNotes.at,
  signedBy: 'Sam Lee',
  signedNotes: 'Good',
  statusLabel: 'Signed',
})
assert.deepEqual(getNotesOnRecord({ notes: 'Good. More', signed: signedNotes, status: 'amended' }), {
  signedAt: signedNotes.at,
  signedBy: 'Sam Lee',
  signedNotes: 'Good',
  statusLabel: 'Changed after sign-off',
  unsignedNotes: 'Good. More',
})
assert.deepEqual(getNotesOnRecord({ notes: 'Draft', status: 'unsigned' }), { statusLabel: 'Not signed', unsignedNotes: 'Draft' })

// The result with its reason: never a score.
assert.deepEqual(getRunOutcomeView({ completed: true, done: 49, result: 'PASS', total: 49 }), { label: 'Pass', reason: '49 of 49 steps done', tone: 'pass' })
assert.deepEqual(getRunOutcomeView({ completed: true, done: 40, failReason: '313 late: 314 held', result: 'FAIL', total: 49 }), { label: 'Fail', reason: '313 late: 314 held', tone: 'fail' })
assert.deepEqual(getRunOutcomeView({ completed: true, done: 40, missedLine: 'Missed: 9 steps', result: 'FAIL', total: 49 }), { label: 'Fail', reason: 'Missed: 9 steps', tone: 'fail' })
assert.deepEqual(getRunOutcomeView({ completed: false, done: 1, result: 'STOPPED', total: 49 }), { label: 'Stopped', reason: 'Ended before Complete', tone: 'idle' })
assert.deepEqual(getRunOutcomeView({ completed: false, done: 1, result: 'IN PROGRESS', total: 49 }), { label: 'In progress', tone: 'running' })

console.log('runNotesEditor tests passed')
