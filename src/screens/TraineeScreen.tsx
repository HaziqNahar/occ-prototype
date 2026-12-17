import { useEffect, useState } from 'react'
import type { FormEvent } from 'react'
import type { PublicUser } from '../accounts'
import AppShell from '../components/AppShell'
import { getRunResultWord } from '../monitorLock'
import { isRunActive, TRAINEE_END_RUN_REASON } from '../session-commands/runGuards'
import { serverNowMs } from '../serverTime'
import { normalizeEnteredSessionCode } from '../sessionCode'
import { getPauseView } from '../session-commands/pauseReason'
import { getScreenPresence, occMonitors } from '../sessionPresence'
import type { AppRoute, OccSessionState } from '../types'
import type { DispatchSessionCommand } from '../useOccSession'
import { openOccMonitors } from '../occMonitors'

type TraineeScreenProps = {
  dispatch: DispatchSessionCommand
  onNavigate: (route: AppRoute) => void
  // Joins the exercise whose code was typed (the server finds it); without a
  // server, the code is checked against this page's session.
  onJoin?: (code: string) => Promise<{ accepted: boolean; reason: string | null }>
  onSignOut: () => void
  // No training server: no runs or progress to show.
  offline: boolean
  session: OccSessionState
  user: PublicUser
}

// Trainee view: join the trainer's session, then work on the three OCC monitors.
// It never reveals the incident, because finding it is part of the exercise.
function TraineeScreen({ dispatch, offline, onJoin, onNavigate, onSignOut, session, user }: TraineeScreenProps) {
  const [code, setCode] = useState('')
  const [error, setError] = useState('')
  const [now, setNow] = useState(() => serverNowMs())
  const sessionCode = session.sessionMeta?.code ?? ''
  const joined = session.trainees.find((trainee) => trainee.email === user.id)
  const presence = occMonitors.map((monitor) => getScreenPresence(session, monitor.role, now))
  const allOnline = presence.every((state) => state === 'ONLINE')

  useEffect(() => {
    const timer = window.setInterval(() => setNow(serverNowMs()), 5000)

    return () => window.clearInterval(timer)
  }, [])

  const join = (event: FormEvent) => {
    event.preventDefault()

    if (!code.trim()) {
      setError('Enter the code on your trainer’s screen.')
      return
    }

    setError('')
    void (onJoin ? onJoin(code) : dispatch({ code, type: 'TRAINEE_JOIN' }))
      .then(({ accepted, reason }) => {
        if (!accepted) {
          setError(reason ?? 'Could not join the session.')
        }
      })
      .catch((joinError: Error) => setError(joinError.message))
  }

  const leave = () => {
    void dispatch({ traineeId: user.id, type: 'TRAINEE_LEAVE' })
    setCode('')
  }

  const [monitorProblem, setMonitorProblem] = useState('')
  const openMonitors = () => setMonitorProblem(openOccMonitors())
  // Paused: the actual cause and what to do, as on the monitors and the coach.
  const pause = getPauseView(session, now)
  // Under the "Paused" label: what to do (the label already says paused).
  const pauseText = !pause || pause.actor === 'TRAINER'
    ? `${pause?.cause === 'SERVER_RESTART' ? 'The system restarted. ' : ''}Wait for your trainer to resume.`
    : pause.trainee

  // An ended run shows its result, and a Fail its reason.
  const outcome = session.scenarioMode === 'COMPLETE' ? session.runLedger?.outcome : undefined
  const status = session.scenarioMode === 'RUNNING'
    ? { label: 'Exercise running', text: 'Work from your monitors, as per SOP.', tone: 'running' }
    : session.scenarioMode === 'PAUSED'
      ? { label: 'Paused', text: pauseText, tone: 'paused' }
      : session.scenarioMode === 'COMPLETE'
        ? {
            label: outcome ? `Lesson ended: ${getRunResultWord(outcome.result)}` : 'Lesson ended',
            text: outcome?.text ? `${outcome.text}.` : 'Your trainer will go through the result with you.',
            tone: 'complete',
          }
        : { label: 'Waiting for trainer', text: 'Open your monitors now.', tone: 'idle' }
  const modeLabel = session.trainingMode.charAt(0) + session.trainingMode.slice(1).toLowerCase()

  return (
    <AppShell
      active="session"
      offline={offline}
      onNavigate={onNavigate}
      onSignOut={onSignOut}
      pageClassName="trainee-page"
      title={`Hello, ${joined?.name ?? user.name}`}
      user={user}
    >
      <section className="trainee-card" aria-label="Session">
        {!joined ? (
          <form className="trainee-join" onSubmit={join}>
            <label>
              <span>Session code from your trainer</span>
              <input
                autoCapitalize="characters"
                className="trainee-code-input"
                maxLength={8}
                onChange={(event) => setCode(normalizeEnteredSessionCode(event.target.value))}
                placeholder="e.g. K7M2"
                spellCheck={false}
                value={code}
              />
            </label>
            {error && <p className="trainee-error" role="alert">{error}</p>}
            <button type="submit">Join session</button>
          </form>
        ) : (
          <div className="trainee-joined">
            <div className={`trainee-status is-${status.tone}`} role="status">
              <strong>{status.label}</strong>
              <span>{status.text}</span>
            </div>

            <p className="trainee-facts">
              Exercise {session.sessionMeta.exercise ?? 1} · {modeLabel} · Code {sessionCode}
            </p>
            <div className="trainee-monitors">
              <ul aria-label="Your monitors">
                {occMonitors.map((monitor, index) => (
                  <li className={presence[index] === 'CLOSED' ? undefined : `is-${presence[index].toLowerCase()}`} key={monitor.role}>
                    {monitor.label}{presence[index] === 'RECONNECTING' ? ' reconnecting' : ''}
                  </li>
                ))}
              </ul>
              <button type="button" onClick={openMonitors}>
                {allOnline ? 'Bring monitors to front' : 'Open my monitors'}
              </button>
              {monitorProblem && <p className="trainee-error" role="alert">{monitorProblem}</p>}
            </div>
            {isRunActive(session)
              ? <small className="trainee-leave-note">{TRAINEE_END_RUN_REASON} You can leave once it is over.</small>
              : <button type="button" className="trainee-leave" onClick={leave}>Leave session</button>}
          </div>
        )}
      </section>
    </AppShell>
  )
}

export default TraineeScreen
