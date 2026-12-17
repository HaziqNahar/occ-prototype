import assert from 'node:assert/strict'
import { applySessionCommand } from '../../src/session-commands/applySessionCommand'
import { createInitialSession } from '../../src/sessionState'
import { getCoachDeadline } from '../../src/training-scenarios/hints'
import { formatLessonDeadline, getLessonStatus } from '../../src/training-scenarios/timedLesson'
import { scoreTrainingScenario } from '../../src/trainingScenarios'
import type { OccSessionState, TrainingMode } from '../../src/types'
import { atLessonTime, hms, startRun, tickTo } from './support/lesson'

// The trainee's coach shows the next deadline in Practice with Tips on, read
// from the server's lesson clock; in Assessment, or with Tips off, only the
// trainer sees it (Haziq, 11 Dec). Scoring is unchanged.

const trainer = { actor: { name: 'Trainer', role: 'trainer' as const } }
const lesson = (trainingMode: TrainingMode) => applySessionCommand(createInitialSession(), {
  duration: '15:00',
  incident: 'AM peak',
  kind: 'TRAIN_LAUNCH',
  timetableName: 'NEL_OTES_Weekday_03',
  trainingMode,
  type: 'LOAD_SCENARIO',
}, trainer).session
const tipsOff = (session: OccSessionState) => applySessionCommand(session, { enabled: false, type: 'SET_TRAINING_AIDS' }, trainer).session

{
  const loaded = lesson('PRACTICE')

  assert.equal(getCoachDeadline(loaded, Date.UTC(2026, 11, 11, 0, 0)), undefined, 'not before Start')

  const running = tickTo(startRun(loaded), hms(7, 1))
  const now = atLessonTime(running, hms(7, 1))
  const trainerLine = getLessonStatus(running, now)?.next

  // The same line the trainer's run card shows, from the same clock.
  assert.equal(getCoachDeadline(running, now), '313 by 07:03:25')
  assert.equal(trainerLine && formatLessonDeadline(trainerLine), '313 by 07:03:25')

  // Tips off: the trainee does not see it; the trainer still does.
  const off = tipsOff(running)

  assert.equal(getCoachDeadline(off, now), undefined)
  assert.equal(getLessonStatus(off, now)?.next?.deadlineTrainId, '314')

  // The result is the same with or without the line.
  assert.deepEqual(scoreTrainingScenario(off), scoreTrainingScenario(running))
}

{
  const running = tickTo(startRun(lesson('ASSESSMENT')), hms(7, 1))
  const now = atLessonTime(running, hms(7, 1))

  assert.equal(getCoachDeadline(running, now), undefined, 'Assessment: trainer only')
  assert.equal(getLessonStatus(running, now)?.next?.deadlineTrainId, '314')
}

{
  // An untimed scenario has no deadline line.
  const fault = applySessionCommand(createInitialSession(), {
    duration: '15:00',
    incident: 'Door fault',
    kind: 'DOOR_FAULT',
    timetableName: 'NEL_OTES_Weekday_03',
    trainingMode: 'PRACTICE',
    type: 'LOAD_SCENARIO',
  }, trainer).session

  assert.equal(getCoachDeadline(startRun(fault), Date.UTC(2026, 11, 11, 0, 0)), undefined)
}
