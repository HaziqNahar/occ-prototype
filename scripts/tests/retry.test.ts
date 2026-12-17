import assert from 'node:assert/strict'
import { OccDatabase } from '../../server/database'
import { SessionStore } from '../../server/sessionStore'
import { setLineMapLostChecksForTests } from '../../src/session-commands/lineMapLost'
import type { SessionActor, SessionCommand } from '../../src/session-commands/types'
import { LESSON_TIMETABLE } from '../../src/training-scenarios/launchLessonTrains'
import { atLessonTime, hms } from './support/lesson'

// Retry (client rule, 15 Dec): after a Fail the trainer loads the same lesson
// again (same AM/PM, same format), nothing moving; the failed run stays in
// History; the trainer presses Start and gets one run and one clock.

setLineMapLostChecksForTests(false)

const trainer: SessionActor = { name: 'Trainer', role: 'trainer' }
const trainee: SessionActor = { id: 'alex.tan', name: 'Alex Tan', role: 'trainee' }

for (const [incident, mode] of [['AM peak', 'ASSESSMENT'], ['PM peak', 'PRACTICE']] as const) {
  const db = new OccDatabase(':memory:')
  const store = new SessionStore(db)

  try {
    const exercise = () => store.exercises()[0]
    const command = (actor: SessionActor, sessionCommand: SessionCommand) => {
      const outcome = store.applyCommand(exercise(), sessionCommand, actor)

      assert.equal(outcome.result.accepted, true, `${sessionCommand.type}: ${outcome.result.reason}`)
    }
    const load: SessionCommand = { duration: '15:00', incident, kind: 'TRAIN_LAUNCH', timetableName: LESSON_TIMETABLE, trainingMode: mode, type: 'LOAD_SCENARIO' }

    store.addExercise(trainer)
    command(trainee, { code: exercise().session.sessionMeta.code, type: 'TRAINEE_JOIN' })
    command(trainer, load)
    command(trainer, { type: 'START_SCENARIO' })

    const lessonId = exercise().session.activeScenario.id
    const startSeconds = exercise().session.timetableClock.playbackStartSeconds

    // Nobody launches the first train: its Fail line passes and the run ends.
    store.tickScenarioClocks(atLessonTime(exercise().session, startSeconds + 300))
    assert.equal(exercise().session.scenarioMode, 'COMPLETE')
    assert.equal(exercise().session.runLedger.outcome?.result, 'FAIL')
    assert.equal(db.listReports().length, 1, 'the failed run is saved')

    // Retry: the same lesson, same format, loaded again and waiting for Start.
    const failed = exercise().session

    command(trainer, {
      duration: failed.activeScenario.duration,
      incident: failed.activeScenario.incident,
      kind: 'TRAIN_LAUNCH',
      timetableName: failed.timetableName,
      trainingMode: failed.trainingMode,
      type: 'LOAD_SCENARIO',
    })

    const retried = exercise().session

    assert.equal(retried.scenarioMode, 'READY')
    assert.equal(retried.activeScenario.id, lessonId, `${incident}: the same lesson`)
    assert.equal(retried.trainingMode, mode, `${incident}: the same format`)
    assert.equal(retried.runLedger.outcome, undefined)
    assert.equal(retried.timetableClock.mode, 'HELD', 'nothing moves')
    assert.equal(retried.trains.some((train) => train.movement), false)
    assert.deepEqual(retried.trainees.map((item) => item.name), ['Alex Tan'], 'the trainee stays')
    assert.equal(db.listReports().length, 1, 'the failed run stays in History')
    assert.equal(db.listReports()[0].summary.result, 'FAIL')

    // Start: one run, one clock (a second Start is refused).
    command(trainer, { type: 'START_SCENARIO' })
    assert.equal(exercise().session.scenarioMode, 'RUNNING')
    assert.equal(exercise().session.timetableClock.mode, 'PLAYBACK')

    const second = store.applyCommand(exercise(), { type: 'START_SCENARIO' }, trainer)

    assert.equal(second.result.accepted, false, 'a second Start does not start another run')
    assert.equal(exercise().session.sessionMeta.simEpoch, retried.sessionMeta.simEpoch! + 1, 'one Start, one epoch')
    assert.ok(hms(7, 0) > 0)
  } finally {
    store.flush()
    db.close()
  }
}

// In Practice the trainer can retry at any time: a run in progress is saved as
// stopped, and the lesson is loaded again.
{
  const db = new OccDatabase(':memory:')
  const store = new SessionStore(db)

  try {
    const exercise = () => store.exercises()[0]
    const command = (actor: SessionActor, sessionCommand: SessionCommand) => {
      const outcome = store.applyCommand(exercise(), sessionCommand, actor)

      assert.equal(outcome.result.accepted, true, `${sessionCommand.type}: ${outcome.result.reason}`)
    }

    store.addExercise(trainer)
    command(trainee, { code: exercise().session.sessionMeta.code, type: 'TRAINEE_JOIN' })

    const load: SessionCommand = { duration: '15:00', incident: 'AM peak', kind: 'TRAIN_LAUNCH', timetableName: LESSON_TIMETABLE, trainingMode: 'PRACTICE', type: 'LOAD_SCENARIO' }

    command(trainer, load)
    command(trainer, { type: 'START_SCENARIO' })
    store.tickScenarioClocks(atLessonTime(exercise().session, hms(7, 1)))
    command(trainer, load)
    assert.equal(exercise().session.scenarioMode, 'READY')
    assert.equal(db.listReports().length, 1, 'the run in progress is kept')
    assert.equal(db.listReports()[0].summary.result, 'IN PROGRESS', 'saved as stopped (read as Stopped in History)')
  } finally {
    store.flush()
    db.close()
  }
}

setLineMapLostChecksForTests(true)
console.log('retry tests passed')
