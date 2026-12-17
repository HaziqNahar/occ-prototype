import type { OccSessionState } from '../types'
import { getTrainingScenarioCompletionBlockers } from './assessment'
import { getCurrentLessonTrainId, isLessonScenario } from './lessons'

// The one line for a run that is not finished: how many steps are open and the
// next one. Never the full list (the Steps list names every step).
export function getNotFinishedLine(session: OccSessionState) {
  const open = getTrainingScenarioCompletionBlockers(session)

  if (open.length === 0) {
    return ''
  }

  const lessonTrainId = isLessonScenario(session) ? getCurrentLessonTrainId(session) : undefined
  const next = open.find((task) => task.trainId === lessonTrainId) ?? open[0]

  return `Not finished: ${open.length} ${open.length === 1 ? 'step' : 'steps'} open. Next: ${next.label}.`
}
