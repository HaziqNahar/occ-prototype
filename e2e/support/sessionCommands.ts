import { randomUUID } from 'node:crypto'
import type { APIRequestContext } from '@playwright/test'
import { getLessonIdentity } from '../../src/runWindows'
import type { OccSessionState } from '../../src/types'

// A command sent straight to the server as a window sends it: with its own id
// and the lesson and run the window shows now (src/runWindows.ts). The server
// refuses a command without them as from an older page (OCC-06).
export async function postSessionCommand(
  request: APIRequestContext,
  options: { data: { sessionId?: string } & Record<string, unknown>; headers: Record<string, string> },
) {
  const query = options.data.sessionId ? `?session=${encodeURIComponent(options.data.sessionId)}` : ''
  const shown = await (await request.get(`/api/session${query}`, { headers: options.headers })).json() as { session?: OccSessionState }
  const identity = shown.session ? getLessonIdentity(shown.session) : { lessonKey: 'none', runId: 'none' }

  return request.post('/api/session/commands', {
    data: { commandId: `e2e-${randomUUID()}`, ...identity, ...options.data },
    headers: options.headers,
  })
}
