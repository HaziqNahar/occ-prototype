import type { KeyboardEvent } from 'react'

const steps: Record<string, number> = { ArrowDown: 1, ArrowLeft: -1, ArrowRight: 1, ArrowUp: -1 }

// Arrow keys, Home and End on a radio group or tab list (put on the group):
// choose the next item and move the focus to it. Only the chosen item is in
// the Tab order (tabIndex 0, the others -1).
export function onRovingKeyDown<T>(event: KeyboardEvent<HTMLElement>, values: readonly T[], current: T, choose: (value: T) => void) {
  // Alt, Ctrl and Meta with an arrow belong to the browser (back, forward,
  // word moves), not to the group.
  if (event.altKey || event.ctrlKey || event.metaKey) {
    return
  }

  const at = values.indexOf(current)
  const index = event.key in steps
    ? (Math.max(at, 0) + steps[event.key] + values.length) % values.length
    : event.key === 'Home' ? 0 : event.key === 'End' ? values.length - 1 : -1

  if (index < 0 || values.length === 0) {
    return
  }

  event.preventDefault()
  choose(values[index])
  event.currentTarget.querySelectorAll<HTMLElement>('[role="radio"], [role="tab"]')[index]?.focus()
}
