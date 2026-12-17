import assert from 'node:assert/strict'
import { isMonitorWindowName, openMonitorWindow, openOccMonitors, releaseMonitorWindowName } from '../../src/occMonitors'

// A tab keeps its window name when it leaves a monitor (signed out and in, or
// sent to the trainee page). Opening the monitors must never take that tab over.

type FakeWindow = {
  focus: () => void
  location: { href: string; pathname: string; search: string }
  name: string
  open: (url: string, name: string) => FakeWindow | null
}

function fakeBrowser(pathname: string, search = '', name = '') {
  const others: FakeWindow[] = []
  const makeWindow = (windowName: string, path = '', query = ''): FakeWindow => {
    const location = { pathname: path, search: query, href: '' }

    Object.defineProperty(location, 'href', {
      get: () => `http://occ.test${location.pathname}${location.search}`,
      set: (value: string) => {
        const url = new URL(value, 'http://occ.test')

        location.pathname = url.pathname
        location.search = url.search
      },
    })

    return {
      focus: () => {},
      location,
      name: windowName,
      open: (_url, target) => {
        const found = [current, ...others].find((item) => item.name === target)

        if (found) {
          return found
        }

        const created = makeWindow(target, '/blank')

        others.push(created)

        return created
      },
    }
  }
  const current = makeWindow(name, pathname, search)

  ;(globalThis as { window?: unknown }).window = current

  return { current, others }
}

try {
  assert.equal(isMonitorWindowName('occ-monitor-3-timetable'), true)
  assert.equal(isMonitorWindowName('occ-monitor-2-line-map-ABC123'), true)
  assert.equal(isMonitorWindowName(''), false)
  assert.equal(isMonitorWindowName('something-else'), false)

  // The trainee page still named for Monitor 03: it gives the name up.
  {
    const { current } = fakeBrowser('/session/join', '', 'occ-monitor-3-timetable')

    releaseMonitorWindowName()
    assert.equal(current.name, '')
  }

  // A monitor keeps its own name (same exercise), so it is brought forward again.
  {
    const { current } = fakeBrowser('/screen/timetable', '?session=ABC123', 'occ-monitor-3-timetable-ABC123')

    releaseMonitorWindowName()
    assert.equal(current.name, 'occ-monitor-3-timetable-ABC123')
  }

  // The same monitor for another exercise is not that monitor.
  {
    const { current } = fakeBrowser('/screen/timetable', '?session=OTHER', 'occ-monitor-3-timetable-ABC123')

    releaseMonitorWindowName()
    assert.equal(current.name, '')
  }

  // Open my monitors from the trainee page that kept a monitor name: the
  // trainee page stays, the three monitors open in windows of their own.
  {
    const { current, others } = fakeBrowser('/session/join', '', 'occ-monitor-3-timetable')

    assert.equal(openOccMonitors(), '')
    assert.equal(current.location.pathname, '/session/join')
    assert.deepEqual(others.map((item) => item.location.pathname).sort(), ['/screen/alarms', '/screen/line-map', '/screen/timetable'])
  }

  // Even if the name is not given up first, the window it is called from is
  // never navigated: the monitor opens in a window of its own.
  {
    const { current, others } = fakeBrowser('/session/join', '', 'occ-monitor-3-timetable')
    const open = current.open

    // As if the browser found this window by name before the release took effect.
    let first = true

    current.open = (url, target) => {
      if (first) {
        first = false

        return current
      }

      return open(url, target)
    }

    assert.equal(openMonitorWindow('/screen/timetable'), true)
    assert.equal(current.location.pathname, '/session/join')
    assert.deepEqual(others.map((item) => item.location.pathname), ['/screen/timetable'])
  }

  // A monitor asked to open itself stays as it is: no second window.
  {
    const { current, others } = fakeBrowser('/screen/line-map', '', 'occ-monitor-2-line-map')

    assert.equal(openMonitorWindow('/screen/line-map'), true)
    assert.equal(current.location.pathname, '/screen/line-map')
    assert.equal(others.length, 0)
  }
} finally {
  delete (globalThis as { window?: unknown }).window
}
