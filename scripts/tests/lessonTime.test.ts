import assert from 'node:assert/strict'
import { applySessionCommand } from '../../src/session-commands/applySessionCommand'
import type { SessionActor } from '../../src/session-commands/types'
import { createInitialSession } from '../../src/sessionState'
import { DOOR_FAULT_AWAY_SECONDS, DOOR_FAULT_LESSON_ID } from '../../src/training-scenarios/doorFaultLesson'
import { hasFixedLessonTime } from '../../src/training-scenarios/timedLesson'
import { findTrainingScenarioDefinition, getTrainingScenarioDefinition } from '../../src/trainingScenarios'
import type { TrainingScenarioKind } from '../../src/training-scenarios/types'

// OCC-09 / OCC-10: a lesson with its own time (a timed lesson, the Train Door
// Fault's 2 minutes) keeps its definition's duration whatever the console
// sends; only a scenario with a time target takes the trainer's.

const trainer: SessionActor = { name: 'Trainer', role: 'trainer' }

function loadedDuration(kind: TrainingScenarioKind, incident: string, duration: string) {
  const base = createInitialSession()
  const result = applySessionCommand(base, {
    duration,
    incident,
    kind,
    timetableName: base.timetableName,
    trainingMode: 'PRACTICE',
    type: 'LOAD_SCENARIO',
  }, { actor: trainer })

  assert.equal(result.accepted, true, `${kind}: ${result.reason}`)
  return result.session.activeScenario.duration
}

const doorFault = getTrainingScenarioDefinition(DOOR_FAULT_LESSON_ID)
const [minutes, seconds] = doorFault.duration.split(':').map(Number)

assert.equal(minutes * 60 + seconds, DOOR_FAULT_AWAY_SECONDS, 'the Door Fault duration is its 2-minute release time')
assert.equal(hasFixedLessonTime(DOOR_FAULT_LESSON_ID), true)

// The captured case: 09:59 accepted for a Door Fault; a 01:15 typed there carried into Launch.
assert.equal(loadedDuration('DOOR_FAULT', 'Door fault', '09:59'), '02:00')

for (const kind of ['TRAIN_LAUNCH', 'TRAIN_WITHDRAWAL'] as const) {
  const definition = findTrainingScenarioDefinition(kind, 'AM peak')

  assert.equal(hasFixedLessonTime(definition.id), true, kind)
  assert.equal(loadedDuration(kind, 'AM peak', '01:15'), definition.duration, `${kind}: the lesson's own duration`)
}

// A scenario with a time target keeps the trainer's.
const psd = findTrainingScenarioDefinition('PSD_FAULT', 'PSD obstructed')

assert.equal(hasFixedLessonTime(psd.id), false)
assert.equal(loadedDuration('PSD_FAULT', 'PSD obstructed', '01:15'), '01:15')

console.log('lessonTime tests passed')
