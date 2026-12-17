import { useEffect, useState } from 'react'
import { getMonitorLinkNote, getMonitorOverlayVariant, getMonitorOverlayView, getSlowLinkNote } from '../monitorLock'
import type { MonitorName, MonitorOverlayView } from '../monitorLock'
import { serverNowMs } from '../serverTime'
import type { OccSessionState } from '../types'

type MonitorLockProps = {
  linkLost: boolean
  monitor: MonitorName
  // Where the trainee reads the result and the reasons once the lesson has
  // ended: their own run in My runs (History). Without it, no link.
  resultHref?: string
  session: OccSessionState
  // The window asks the server for the session (no event stream reaches this computer).
  slowLink?: boolean
  // The window has the server's session (false: still connecting).
  synced: boolean
  unavailable?: string | null
}

// Keys a browser handles itself that change nothing in the lesson: reload
// (a reopened monitor comes back in the same state).
function isBrowserReload(event: KeyboardEvent) {
  return event.key === 'F5' || ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'r')
}

// The overlay over a whole trainee monitor in every state but a running
// lesson (monitorLock.ts says what it shows): a semi-transparent dark layer,
// the SCADA still recognisable under it, one centred message. The layer takes
// every click, right-click and key, so no command can be made under it. It
// changes nothing in the session: it only covers the window, and goes the
// moment the server's session says the lesson runs.
export function MonitorOverlay({ resultHref, view }: { resultHref?: string; view: MonitorOverlayView }) {
  // Keys go nowhere while it shows (a focused field included).
  useEffect(() => {
    if (document.activeElement instanceof HTMLElement) {
      document.activeElement.blur()
    }

    const block = (event: KeyboardEvent) => {
      // The way to the result stays reachable by keyboard.
      if (event.target instanceof Element && event.target.closest('.monitor-lock-link')) {
        return
      }

      if (!isBrowserReload(event)) {
        event.preventDefault()
      }

      event.stopImmediatePropagation()
    }

    window.addEventListener('keydown', block, true)
    window.addEventListener('keyup', block, true)
    window.addEventListener('keypress', block, true)

    return () => {
      window.removeEventListener('keydown', block, true)
      window.removeEventListener('keyup', block, true)
      window.removeEventListener('keypress', block, true)
    }
  }, [])

  return (
    <div
      className="monitor-lock"
      data-state={view.state}
      data-testid="monitor-lock"
      onContextMenu={(event) => event.preventDefault()}
      onPointerDown={(event) => {
        if (!(event.target instanceof Element && event.target.closest('.monitor-lock-link'))) {
          event.preventDefault()
        }
      }}
    >
      <div aria-live="polite" className="monitor-lock-message" role="status">
        {view.heading && <p className="monitor-lock-heading">{view.heading}</p>}
        {view.lessonMeta && <p className="monitor-lock-meta">{view.lessonMeta}</p>}
        <p className="monitor-lock-text">{view.message}</p>
        {view.result && <p className="monitor-lock-result" data-testid="monitor-lock-result">{view.result}</p>}
        {view.detail && <p className="monitor-lock-detail">{view.detail}</p>}
        {view.connection && <p className="monitor-lock-connection">{view.connection}</p>}
        {view.state === 'ENDED' && resultHref && (
          <a className="monitor-lock-link" href={resultHref} rel="noreferrer" target="_blank">See your result</a>
        )}
      </div>
    </div>
  )
}

// The overlay on a trainee monitor, from the server's session. Without it
// (a running lesson), the other monitors note a lost Line Map (input stays).
export default function MonitorLock({ linkLost, monitor, resultHref, session, slowLink = false, synced, unavailable }: MonitorLockProps) {
  // Presence goes stale with time, not only with new snapshots.
  const [nowMs, setNowMs] = useState(() => serverNowMs())

  useEffect(() => {
    const timer = window.setInterval(() => setNowMs(serverNowMs()), 5000)

    return () => window.clearInterval(timer)
  }, [])

  const view = getMonitorOverlayView({ linkLost, nowMs, session, synced, unavailable, variant: getMonitorOverlayVariant(monitor) })
  const lineMapNote = view ? undefined : getMonitorLinkNote(session, monitor, linkLost, nowMs)
  // The lost Line Map comes first: one note at a time.
  const slowNote = lineMapNote ? undefined : getSlowLinkNote(slowLink, synced, linkLost)
  const slow = slowNote
    ? <div aria-live="polite" className="monitor-lock-banner is-link-note" data-testid="monitor-slow-note" role="status">{slowNote}</div>
    : null

  if (!view) {
    return lineMapNote
      ? <div aria-live="polite" className="monitor-lock-banner is-link-note" data-testid="monitor-link-note" role="status">{lineMapNote}</div>
      : slow
  }

  return (
    <>
      <MonitorOverlay resultHref={resultHref} view={view} />
      {slow}
    </>
  )
}
