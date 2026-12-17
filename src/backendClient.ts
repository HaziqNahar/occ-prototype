import { getAuthHeaders } from './authClient'
import type { NotesWriteRefusal, RunNotesRecord } from './reportNotes'
import type { SessionMonitorLaunch, SessionScreenJoin, SessionTransportEvent } from './types'

const OCC_BACKEND_PORT = '8787'

export type MonitorLaunchResponse = {
  ok: boolean
  request: SessionMonitorLaunch
}

export type OccTransportStatusResponse = {
  clients: number
  connectedChannelScreens: number
  connectedSseScreens: number
  connectedWorkerScreens: number
  events: SessionTransportEvent[]
  lastMonitorLaunch: SessionMonitorLaunch | null
  screens: SessionScreenJoin[]
  sessionCode: string | null
  updatedAt: number | null
}

export function stripTrailingSlash(value: string) {
  return value.replace(/\/+$/, '')
}

export function getOccBackendBaseUrl() {
  const configuredBaseUrl = import.meta.env.VITE_OCC_API_BASE

  if (typeof configuredBaseUrl === 'string') {
    const trimmed = configuredBaseUrl.trim()

    if (!trimmed || trimmed === 'disabled') {
      return null
    }

    if (trimmed === 'same-origin') {
      return ''
    }

    return stripTrailingSlash(trimmed)
  }

  // A production build is served by the training server itself (one port).
  if (import.meta.env.PROD) {
    return ''
  }

  // Development: the Vite app on its own port talks to the backend on 8787.
  if (window.location.protocol === 'http:' || window.location.protocol === 'https:') {
    const host = window.location.hostname || '127.0.0.1'
    return `${window.location.protocol}//${host}:${OCC_BACKEND_PORT}`
  }

  return `http://127.0.0.1:${OCC_BACKEND_PORT}`
}

export function buildOccApiUrl(baseUrl: string, path: string) {
  return baseUrl ? `${baseUrl}${path}` : path
}

// How long a notes save may wait for the server (OCC-20).
export const REPORT_SAVE_TIMEOUT_MS = 15_000

export type NotesSaveResult =
  | { ok: true; record: RunNotesRecord }
  // Refused by the server: stale version, run not ended, no run. The record
  // as it now stands comes with a stale one.
  | { ok: false; refusal: NotesWriteRefusal }

// Writes one run's notes, from the Report or History editor alike: the run,
// the version the editor loaded, the words, and signOff to sign them (R3).
// The server checks the version and scores nothing from here. It ends within
// timeoutMs either way; the words stay on the page (OCC-20). A save that the
// server took after the wait ran out is found by the next try: its version
// check answers with the words as saved.
export async function saveRunNotes({ notes, runId, signOff = false, timeoutMs = REPORT_SAVE_TIMEOUT_MS, version }: { notes: string; runId: string; signOff?: boolean; timeoutMs?: number; version: number }): Promise<NotesSaveResult> {
  const backendBaseUrl = getOccBackendBaseUrl()

  if (backendBaseUrl === null) {
    throw new Error('Backend API is disabled.')
  }

  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  let response: Response

  try {
    response = await fetch(buildOccApiUrl(backendBaseUrl, '/api/reports'), {
      body: JSON.stringify({ notes, runId, signOff, version }),
      headers: {
        ...getAuthHeaders(),
        'content-type': 'application/json',
      },
      method: 'POST',
      signal: controller.signal,
    })
  } catch {
    throw new Error(controller.signal.aborted
      ? 'No answer from the server. Your notes are kept. Try again.'
      : 'Not saved: no connection to the server. Your notes are kept. Try again.')
  } finally {
    clearTimeout(timer)
  }

  const body = await response.json().catch(() => null) as (Partial<NotesWriteRefusal> & { record?: RunNotesRecord }) | null

  if (response.status === 409 && body && typeof body.error === 'string' && typeof body.message === 'string') {
    return { ok: false, refusal: body as NotesWriteRefusal }
  }

  if (!response.ok || !body?.record) {
    throw new Error(typeof body?.message === 'string' ? body.message : `Not saved (server error ${response.status}). Your notes are kept. Try again.`)
  }

  return { ok: true, record: body.record }
}

// One run's notes, version, sign-off and earlier versions, for an editor.
export async function loadRunNotes(runId: string) {
  const backendBaseUrl = getOccBackendBaseUrl()

  if (backendBaseUrl === null) {
    throw new Error('Backend API is disabled.')
  }

  const response = await fetch(buildOccApiUrl(backendBaseUrl, `/api/reports/notes?run=${encodeURIComponent(runId)}`), {
    headers: getAuthHeaders(),
  })

  if (!response.ok) {
    throw new Error(`Notes not loaded (${response.status}).`)
  }

  return await response.json() as RunNotesRecord
}

// Promotes the Monitor 02 launch command into a backend event. SSE subscribers
// receive the same launch request even if SharedWorker is unavailable.
export async function requestOccMonitorLaunch(request: SessionMonitorLaunch) {
  const backendBaseUrl = getOccBackendBaseUrl()

  if (backendBaseUrl === null) {
    throw new Error('Backend API is disabled.')
  }

  const response = await fetch(buildOccApiUrl(backendBaseUrl, '/api/session/monitor-launches'), {
    body: JSON.stringify(request),
    headers: {
      ...getAuthHeaders(),
      'content-type': 'application/json',
    },
    method: 'POST',
  })

  if (!response.ok) {
    throw new Error(`Backend monitor launch failed (${response.status}).`)
  }

  return await response.json() as MonitorLaunchResponse
}

// Pulls the backend's transport diagnostics snapshot for IOS/report tooling.
export async function fetchOccTransportStatus() {
  const backendBaseUrl = getOccBackendBaseUrl()

  if (backendBaseUrl === null) {
    throw new Error('Backend API is disabled.')
  }

  const response = await fetch(buildOccApiUrl(backendBaseUrl, '/api/session/transport-status'), {
    headers: {
      ...getAuthHeaders(),
      accept: 'application/json',
    },
    method: 'GET',
  })

  if (!response.ok) {
    throw new Error(`Backend transport status failed (${response.status}).`)
  }

  return await response.json() as OccTransportStatusResponse
}
