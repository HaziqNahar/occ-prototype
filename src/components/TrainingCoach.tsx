import { useEffect, useRef, useState } from 'react'
import type { PointerEvent as ReactPointerEvent } from 'react'
import { areTrainingAidsOn } from '../trainingAids'
import type { TrainingAid } from '../trainingAids'
import { serverNowMs } from '../serverTime'
import { getPauseView } from '../session-commands/pauseReason'
import { coachMonitorLabels, getCoachDeadline, getCoachState } from '../training-scenarios/hints'
import type { CoachMonitor, CoachTarget } from '../training-scenarios/hints'
import { getActiveTrainingScenarioTargetTrainId } from '../trainingScenarios'
import type { OccSessionState } from '../types'
import CoachHighlight from './CoachHighlight'
import { findTargetElement, getTargetWorldX, requestLineMapPan } from './coachTargets'
import type { CommandFeedback } from './useCommandFeedback'

type TrainingCoachProps = {
  // This monitor's last refused action (piece 4).
  feedback?: CommandFeedback | null
  // This window has lost the training server (its lock says so).
  linkLost?: boolean
  // The trainee's monitor lock shows the pause or lost link in its banner, so
  // the coach does not say it again (M6); a trainer's view has no lock.
  lockShown?: boolean
  monitor: CoachMonitor
  // Records a Show me or Locate for the run report (piece 5).
  onAidUsed?: (aid: TrainingAid) => void
  onDismissFeedback?: () => void
  session: OccSessionState
}

const FEEDBACK_FOR_MS = 10000

type Position = { left: number; top: number }

// taskId: the step it was asked for; it goes once that step is done.
type Highlight = { id: number; target: CoachTarget; taskId?: string; variant: 'outline' | 'ring' }

// Practice-mode next-step coach (docs/training-layer-plan.md, piece 2). It sits
// over the SCADA window and never changes it. Collapsed to one line until
// clicked; drag it by its title to move it (remembered per monitor).

const positionKey = (monitor: CoachMonitor) => `occ-coach-position-${monitor}`

function readPosition(monitor: CoachMonitor): Position | null {
  try {
    const stored = JSON.parse(window.localStorage.getItem(positionKey(monitor)) ?? 'null') as Position | null

    return stored && Number.isFinite(stored.left) && Number.isFinite(stored.top) ? stored : null
  } catch {
    return null
  }
}

function savePosition(monitor: CoachMonitor, position: Position) {
  try {
    window.localStorage.setItem(positionKey(monitor), JSON.stringify(position))
  } catch {
    // Position is a convenience; the coach still works where it is.
  }
}

function clampPosition(position: Position, width: number, height: number): Position {
  return {
    left: Math.min(Math.max(0, position.left), Math.max(0, window.innerWidth - width)),
    top: Math.min(Math.max(0, position.top), Math.max(0, window.innerHeight - height)),
  }
}

function TrainingCoach({ feedback, linkLost = false, lockShown = false, monitor, onAidUsed, onDismissFeedback, session }: TrainingCoachProps) {
  const [expanded, setExpanded] = useState(false)
  const [position, setPosition] = useState<Position | null>(() => readPosition(monitor))
  const [highlight, setHighlight] = useState<Highlight | null>(null)
  const [missing, setMissing] = useState('')
  const panelRef = useRef<HTMLElement>(null)
  const highlightCount = useRef(0)
  const dragRef = useRef<{ moved: boolean; offsetX: number; offsetY: number; startX: number; startY: number } | null>(null)

  useEffect(() => {
    if (!feedback || !onDismissFeedback) {
      return undefined
    }

    const timer = window.setTimeout(onDismissFeedback, FEEDBACK_FOR_MS)

    return () => window.clearTimeout(timer)
  }, [feedback, onDismissFeedback])

  if (!areTrainingAidsOn(session)) {
    return null
  }

  // While paused, the step stays in view (the banner gives the pause).
  const state = getCoachState(session, { stepWhilePaused: lockShown })

  if (state.kind === 'idle' || state.kind === 'complete') {
    return null
  }

  const hint = state.kind === 'step' ? state.hint : null
  // A hint for a step that is done (or a run that moved on) is cleared.
  const shownHighlight = highlight && (highlight.taskId === undefined || highlight.taskId === hint?.taskId) ? highlight : null
  const deadline = getCoachDeadline(session, serverNowMs())
  const here = hint ? hint.monitors.length === 0 || hint.monitors.includes(monitor) : true
  const showMeTarget = hint && here && hint.monitors.includes(monitor) ? hint.target : undefined
  const scenarioTrainId = monitor === 'LINE_MAP' ? getActiveTrainingScenarioTargetTrainId(session) : ''

  const show = (target: CoachTarget, variant: Highlight['variant']) => {
    const worldX = monitor === 'LINE_MAP' ? getTargetWorldX(session, target) : undefined

    if (worldX !== undefined) {
      requestLineMapPan(worldX)
    }

    setMissing('')
    highlightCount.current += 1
    setHighlight({ id: highlightCount.current, target, taskId: variant === 'outline' ? hint?.taskId : undefined, variant })
    onAidUsed?.(variant === 'ring' ? 'LOCATE' : 'SHOW_ME')
  }
  const elsewhere = hint && !here
    ? `Next step is on ${hint.monitors.map((item) => coachMonitorLabels[item]).join(' or ')}`
    : ''
  // The actual cause of a pause (R11), never put down to the trainer unless
  // the trainer paused it.
  // A trainer looking at the monitors gets the console's line.
  const pause = getPauseView(session, serverNowMs())
  const pauseText = linkLost ? 'Connection lost. Reconnecting…' : lockShown ? pause?.trainee ?? '' : pause?.trainer || 'Paused.'
  const summary = state.kind === 'paused' || (linkLost && !lockShown)
    ? pauseText
    : state.kind === 'waiting'
      ? 'Wait for the trainer to start the run.'
      : state.kind === 'done'
      ? 'All steps done. Wait for the trainer to complete the run.'
      : elsewhere || `Next: ${hint!.traineeAction ?? hint!.label}`

  const onPointerDown = (event: ReactPointerEvent<HTMLButtonElement>) => {
    const rect = panelRef.current?.getBoundingClientRect()

    if (!rect || event.button !== 0) {
      return
    }

    dragRef.current = {
      moved: false,
      offsetX: event.clientX - rect.left,
      offsetY: event.clientY - rect.top,
      startX: event.clientX,
      startY: event.clientY,
    }
    event.currentTarget.setPointerCapture(event.pointerId)
  }

  const onPointerMove = (event: ReactPointerEvent<HTMLButtonElement>) => {
    const drag = dragRef.current
    const rect = panelRef.current?.getBoundingClientRect()

    if (!drag || !rect) {
      return
    }

    if (!drag.moved && Math.hypot(event.clientX - drag.startX, event.clientY - drag.startY) < 4) {
      return
    }

    drag.moved = true
    setPosition(clampPosition({ left: event.clientX - drag.offsetX, top: event.clientY - drag.offsetY }, rect.width, rect.height))
  }

  const onPointerUp = () => {
    const drag = dragRef.current

    dragRef.current = null

    if (drag?.moved) {
      if (position) {
        savePosition(monitor, position)
      }

      return
    }

    setExpanded((value) => !value)
  }

  return (
    <aside
      aria-label="Practice coach"
      className={`training-coach training-coach--${monitor.toLowerCase().replace('_', '-')} ${expanded ? 'is-expanded' : ''} ${hint && !here ? 'is-elsewhere' : ''}`}
      data-testid="training-coach"
      ref={panelRef}
      style={position ? { bottom: 'auto', left: position.left, right: 'auto', top: position.top } : undefined}
    >
      <button
        aria-expanded={expanded}
        className="training-coach-head"
        onPointerCancel={() => { dragRef.current = null }}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onKeyDown={(event) => {
          if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault()
            setExpanded((value) => !value)
          }
        }}
        title="Click to open or close; drag to move"
        type="button"
      >
        <span className="training-coach-tag">Practice</span>
        <span className="training-coach-summary">{summary}</span>
        <i aria-hidden="true">{expanded ? '▴' : '▾'}</i>
      </button>
      {deadline && <p className="training-coach-deadline" data-testid="coach-deadline">{deadline}</p>}
      {feedback && (
        <div className="training-coach-feedback" key={feedback.id} role="alert">
          <span>{feedback.text}</span>
          {onDismissFeedback && (
            <button aria-label="Dismiss" onClick={onDismissFeedback} type="button">×</button>
          )}
        </div>
      )}
      {expanded && hint && state.kind === 'step' && (
        <div className="training-coach-body">
          {state.stepNumber !== undefined && <small>Step {state.stepNumber} of {state.totalSteps}</small>}
          <strong>
            {hint.label}
            {hint.traineeAction && <em className="training-coach-role">Trainer</em>}
          </strong>
          {hint.traineeAction && here && <p className="training-coach-first">Your part: {hint.traineeAction}</p>}
          {here ? (
            <ol>
              {hint.how.map((line) => <li key={line}>{line}</li>)}
            </ol>
          ) : (
            <p>{elsewhere}.</p>
          )}
          {(showMeTarget || scenarioTrainId) && (
            <div className="training-coach-actions">
              {showMeTarget && (
                <button type="button" onClick={() => show(showMeTarget, 'outline')}>Show me</button>
              )}
              {scenarioTrainId && (
                <button type="button" onClick={() => show({ kind: 'train', trainId: scenarioTrainId }, 'ring')}>
                  Locate Train {scenarioTrainId}
                </button>
              )}
            </div>
          )}
          {missing && <p className="training-coach-missing" role="status">{missing}</p>}
        </div>
      )}
      {shownHighlight && (
        <CoachHighlight
          find={() => findTargetElement(session, shownHighlight.target)}
          key={shownHighlight.id}
          onDone={(found) => {
            setHighlight(null)
            setMissing(found ? '' : 'Not on this screen right now.')
          }}
          reveal={(element) => shownHighlight.target.kind === 'timetableRow' || Boolean(element.closest('.train-inspector-scrollarea'))}
          variant={shownHighlight.variant}
        />
      )}
    </aside>
  )
}

export default TrainingCoach
