// The steps not done, as one line for "To discuss" (Report and History): the
// step itself when there is one, else how many and how many of them are
// critical. The Steps list names each one.
export function notDoneLine(prefix: string, tasks: Array<{ critical?: boolean; label: string }>) {
  if (tasks.length === 0) {
    return ''
  }

  if (tasks.length === 1) {
    return `${prefix}: ${tasks[0].label}${tasks[0].critical ? ' (critical)' : ''}`
  }

  const critical = tasks.filter((task) => task.critical).length

  return `${prefix}: ${tasks.length} steps${critical > 0 ? ` (${critical} critical)` : ''}`
}

// The not-done line as a "To discuss" point: none after a Fail, whose step
// table and Fail reason already show where the lesson ended (Haziq, 17 Dec).
// A Pass or a stopped run keeps it.
export function discussNotDoneLine(result: string, line: string | null | undefined) {
  return result === 'FAIL' ? '' : line ?? ''
}
