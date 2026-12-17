import { useEffect, useState } from 'react'
import { serverNowMs } from '../serverTime'
import { getLiveTrainerPopups, TRAINER_POPUP_SECONDS } from '../training-scenarios/trainerPopups'
import type { OccSessionState } from '../types'

// The trainer's short notices (a give-back to Auto, a station in Manual), in
// the toast style, each gone 10 seconds after the server made it. Only the
// trainer's console renders this; the trainee's screens never do.
export default function TrainerPopups({ session }: { session: Pick<OccSessionState, 'trainerPopups'> }) {
  const [nowMs, setNowMs] = useState(() => serverNowMs())
  const [dismissed, setDismissed] = useState<ReadonlySet<string>>(() => new Set())
  const hasPopups = (session.trainerPopups?.length ?? 0) > 0

  useEffect(() => {
    if (!hasPopups) {
      return undefined
    }

    const timer = window.setInterval(() => setNowMs(serverNowMs()), 500)

    return () => window.clearInterval(timer)
  }, [hasPopups, session.trainerPopups])

  const live = getLiveTrainerPopups(session, nowMs).filter((popup) => !dismissed.has(popup.id))

  if (live.length === 0) {
    return null
  }

  return (
    <div className="trainer-popups" data-testid="trainer-popups" data-seconds={TRAINER_POPUP_SECONDS} aria-live="polite">
      {live.map((popup) => (
        <div className="toast trainer-popup" key={popup.id} role="status">
          <span>{popup.text}</span>
          <button type="button" aria-label="Dismiss" onClick={() => setDismissed((current) => new Set(current).add(popup.id))}>×</button>
        </div>
      ))}
    </div>
  )
}
