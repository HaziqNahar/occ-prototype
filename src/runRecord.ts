import { formatResult } from './historyClient'

// A run's outcome as the Report and History show it: Pass, Fail or Stopped
// (Ready before Start, In progress while it runs), with the reason in one
// line. The reason is the run's own record (the fail line, the steps done),
// never a score.

export type RunResultTone = 'fail' | 'idle' | 'pass' | 'running'

export type RunOutcomeView = {
  label: string
  reason?: string
  tone: RunResultTone
}

export function getRunOutcomeView({
  completed,
  done,
  failReason,
  missedLine,
  result,
  total,
}: {
  // The run reached Complete (false: stopped before it).
  completed: boolean
  done: number
  failReason?: string
  // "Missed: 3 steps (1 critical)", when steps were not done.
  missedLine?: string | null
  result: string
  total: number
}): RunOutcomeView {
  if (result === 'READY') {
    return { label: 'Ready', tone: 'idle' }
  }

  if (result === 'IN PROGRESS') {
    return { label: 'In progress', tone: 'running' }
  }

  if (!completed) {
    return { label: 'Stopped', reason: 'Ended before Complete', tone: 'idle' }
  }

  if (result === 'PASS') {
    return { label: formatResult(result), reason: total > 0 ? `${done} of ${total} steps done` : undefined, tone: 'pass' }
  }

  if (result === 'FAIL') {
    return { label: formatResult(result), reason: failReason ?? missedLine ?? undefined, tone: 'fail' }
  }

  return { label: formatResult(result), reason: 'Ended with steps not done', tone: 'idle' }
}
