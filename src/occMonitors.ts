import type { AppRoute } from './types'

const monitorWindows: Array<{ name: string; path: AppRoute }> = [
  { name: 'occ-monitor-1-alarms', path: '/screen/alarms' },
  { name: 'occ-monitor-2-line-map', path: '/screen/line-map' },
  { name: 'occ-monitor-3-timetable', path: '/screen/timetable' },
]

export type MonitorExercise = { code: string; number?: number }

export const POPUP_BLOCKED_TEXT = 'Pop-up blocked. Allow pop-ups for this site, then try again.'

// Where a monitor opens: an exercise's monitors (?session=<code>) have windows
// of their own, named by the exercise's code, so any window of that exercise
// (the console, its Line Map) finds the same one.
export function getMonitorWindow(path: AppRoute, exercise?: MonitorExercise) {
  const monitor = monitorWindows.find((item) => item.path === path)!

  return exercise
    ? { name: `${monitor.name}-${exercise.code}`, url: `${path}?session=${encodeURIComponent(exercise.code)}` }
    : { name: monitor.name, url: path }
}

// The exercise this window shows when it was opened for one (?session=<code>).
export function getWindowExercise(): MonitorExercise | undefined {
  const code = new URLSearchParams(window.location.search).get('session')

  return code ? { code } : undefined
}

// Whether a window name is one a monitor window is given (any exercise).
export function isMonitorWindowName(name: string) {
  return Boolean(name) && monitorWindows.some((monitor) => name === monitor.name || name.startsWith(`${monitor.name}-`))
}

// The monitor window name this page owns: its own monitor's, on that monitor's
// page for the same exercise; otherwise none.
function getOwnMonitorWindowName(): string | null {
  const path = window.location.pathname as AppRoute

  return monitorWindows.some((monitor) => monitor.path === path)
    ? getMonitorWindow(path, getWindowExercise()).name
    : null
}

// A tab keeps its window name when it leaves a monitor (signed out and back
// in, or sent to another page). Any page that is not that monitor gives the
// name up, so opening the monitor never takes this tab over. A monitor keeps
// its name, so it is still brought forward when opened again.
export function releaseMonitorWindowName() {
  if (isMonitorWindowName(window.name) && window.name !== getOwnMonitorWindowName()) {
    window.name = ''
  }
}

function findNamedWindow(name: string): Window | null {
  try {
    // An empty address finds the named window without navigating it.
    return window.open('', name)
  } catch {
    return null
  }
}

// Opens a monitor window, or brings it forward when it is already open. An
// open monitor is not reloaded: a reload would drop the Line Map's trains for
// a moment and pause the lesson. Never navigates the window it is called from.
// Returns false when the browser blocked it.
export function openMonitorWindow(path: AppRoute, exercise?: MonitorExercise): boolean {
  const target = getMonitorWindow(path, exercise)

  releaseMonitorWindowName()

  let opened = findNamedWindow(target.name)

  if (opened === window) {
    if (window.name === getOwnMonitorWindowName()) {
      // This window is that monitor already.
      window.focus()

      return true
    }

    // Named for the monitor though it shows another page: give the name up
    // and open the monitor in a window of its own.
    window.name = ''
    opened = findNamedWindow(target.name)

    if (opened === window) {
      return false
    }
  }

  if (!opened) {
    return false
  }

  try {
    if (opened.location.pathname !== path || opened.location.search !== new URL(target.url, window.location.href).search) {
      opened.location.href = target.url
    }
  } catch {
    // Not readable (another site): open the monitor's address there.
    opened.location.href = target.url
  }

  opened.focus()

  return true
}

// Opens (or brings forward) the three OCC monitor windows on this PC. Without
// an exercise they show the signed-in person's own; the trainer console opens
// them on one exercise (?session=<code>), in windows of their own.
// Returns what to tell the person when the browser blocked some of them
// (browsers allow one new window per click until pop-ups are allowed).
export function openOccMonitors(exercise?: MonitorExercise): string {
  const blocked = monitorWindows.filter((monitor) => !openMonitorWindow(monitor.path, exercise)).length

  return blocked === 0
    ? ''
    : `The browser blocked ${blocked} of ${monitorWindows.length} monitor windows. Click the pop-up icon at the right of the address bar, choose Always allow for ${window.location.host}, then click again.`
}
