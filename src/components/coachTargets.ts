import { lowerSignals, platformData, upperSignals } from '../screens/line-map/model'
import type { CoachTarget, InspectorControl } from '../training-scenarios/hints'
import type { OccSessionState } from '../types'

// Finds a coach target on the monitor's own screen. The SCADA replica is not
// changed for this: targets are found by the hooks it already has (test ids,
// tab ids and visible labels).

export const LINE_MAP_PAN_EVENT = 'occ-training-aids:pan'

export type LineMapPanRequest = { x: number }

// Asks the Line Map (App.tsx, MonitorCanvas) to pan so world x is on screen.
export function requestLineMapPan(x: number) {
  window.dispatchEvent(new CustomEvent<LineMapPanRequest>(LINE_MAP_PAN_EVENT, { detail: { x } }))
}

// Where a Line Map target is on the whole map, so the map can pan to it first.
// A window already open for it (the inspector, Define Route) needs no pan.
export function getTargetWorldX(session: OccSessionState, target: CoachTarget) {
  if (target.kind === 'train' || (target.kind === 'inspector' && !findInspectorWindow(target.trainId))) {
    return session.trains.find((train) => train.id === target.trainId)?.x
  }

  if (target.kind === 'signal' && findDefineRouteWindow(target.signalLabel)) {
    return undefined
  }

  if (target.kind === 'stationButton') {
    return platformData.find((platform) => platform.code === target.station)?.x
  }

  if (target.kind === 'signal') {
    return [...upperSignals, ...lowerSignals].find((signal) => signal.label === target.signalLabel)?.x
  }

  return undefined
}

function findButtonByText(root: ParentNode, selector: string, test: (text: string) => boolean) {
  return Array.from(root.querySelectorAll<HTMLElement>(selector)).find((element) => test(element.textContent?.trim() ?? '')) ?? null
}

const sameText = (left: string, right: string) => left.trim().toLowerCase() === right.trim().toLowerCase()

// The train inspector, when it shows this train (its title names TR____0313).
function findInspectorWindow(trainId: string) {
  const inspector = document.querySelector<HTMLElement>('.train-inspector-window')
  const title = inspector?.querySelector('.train-inspector-titlebar')?.textContent ?? ''

  return inspector && title.includes(`TR____${trainId.padStart(4, '0')}`) ? inspector : null
}

// The Define Route window, when it is this signal's ({Signal S707}).
function findDefineRouteWindow(signalLabel: string) {
  const routeWindow = document.querySelector<HTMLElement>('.sig-route-window')

  return routeWindow && (routeWindow.querySelector('h3')?.textContent ?? '').includes(`{Signal ${signalLabel}}`) ? routeWindow : null
}

// An open command confirmation inside a window: its Confirm is the next click.
function findConfirm(root: ParentNode) {
  const confirmation = root.querySelector('.train-command-confirmation')

  return confirmation ? findButtonByText(confirmation, 'button', (text) => text === 'Confirm') : null
}

function findInspectorControl(inspector: HTMLElement, control: InspectorControl) {
  switch (control.kind) {
    case 'button': {
      // A dialog the button opened (Arrival Time, PTI...): its Apply is next.
      const dialog = inspector.querySelector('.arrival-time-dialog, .line-map-popup-window')

      if (dialog) {
        return findButtonByText(dialog, 'button', (text) => text === 'Apply')
      }

      return findButtonByText(inspector, '.train-inspector-command-grid button', (text) => text === control.label)
    }
    case 'dropdown': {
      const trigger = inspector.querySelector<HTMLElement>(`#${control.id}`)

      if (trigger?.getAttribute('aria-expanded') === 'true') {
        const list = trigger.parentElement?.querySelector('[role="listbox"]')

        return (list && findButtonByText(list, '[role="option"]', (text) => sameText(text, control.option))) ?? trigger
      }

      return trigger
    }
    case 'row': {
      const row = Array.from(inspector.querySelectorAll<HTMLElement>('.train-inspector-command-row, .train-inspector-info-row'))
        .find((item) => sameText(item.querySelector('span')?.textContent ?? '', control.label))

      return row?.querySelector<HTMLElement>('button') ?? row ?? null
    }
  }
}

// The train inspector, one click at a time: the train (right-click), its menu's
// Open inspector... and page, the page's tab, a confirmation, then the control.
function findInspectorTarget(target: Extract<CoachTarget, { kind: 'inspector' }>) {
  const inspector = findInspectorWindow(target.trainId)

  if (!inspector) {
    const menu = document.querySelector<HTMLElement>('.line-map-cascade')
    const forTrain = menu?.querySelector('.line-map-cascade-root')?.textContent?.includes(`C${Number(target.trainId) || target.trainId}/T0`)

    if (menu && forTrain) {
      const pageItem = findButtonByText(menu, '.line-map-cascade-menu--inspector button', (text) => sameText(text, `${target.page} page`))

      return pageItem ?? findButtonByText(menu, '.line-map-cascade-menu--main button', (text) => text.startsWith('Open inspector'))
    }

    return document.querySelector<HTMLElement>(`[data-testid^="train-hotspot-${target.trainId}-"]`)
  }

  const confirm = findConfirm(inspector)

  if (confirm) {
    return confirm
  }

  const tab = findButtonByText(inspector, '.train-inspector-tab', (text) => sameText(text, target.page))

  if (tab && !tab.classList.contains('is-active')) {
    return tab
  }

  return target.control ? findInspectorControl(inspector, target.control) : null
}

// The part of a signal that takes the right-click: its hit box (and lamp),
// drawn above or below the signal element's own box (R13, R15).
function findSignalHitArea(signalLabel: string) {
  const signal = document.querySelector<HTMLElement>(`[data-signal-id="${signalLabel}"]`)

  return signal?.querySelector<HTMLElement>('.line-map-signal-hitbox') ?? signal
}

// A route from a signal: the signal (right-click), its menu's Define Route,
// the route's row, the action button, then the confirmation.
function findSignalTarget(target: Extract<CoachTarget, { kind: 'signal' }>) {
  const routeWindow = findDefineRouteWindow(target.signalLabel)

  if (!routeWindow) {
    const menu = document.querySelector<HTMLElement>('.line-map-signal-menu')
    const forSignal = (menu?.querySelector('.line-map-signal-menu-title')?.textContent ?? '').includes(`SIGN${target.signalLabel.slice(1).padStart(4, '0')}`)

    return menu && forSignal
      ? findButtonByText(menu, 'button', (text) => text === 'Define Route')
      : findSignalHitArea(target.signalLabel)
  }

  const confirm = findConfirm(routeWindow)

  if (confirm) {
    return confirm
  }

  const rows = Array.from(routeWindow.querySelectorAll<HTMLElement>('.sig-route-row')).filter((row) => row.querySelector('span'))
  const row = target.routeLabel
    ? rows.find((item) => (item.querySelector('span')?.textContent ?? '') === target.routeLabel)
    : rows[0]
  const action = findButtonByText(routeWindow, '.sig-route-actions button', (text) => text === (target.action ?? 'Set'))

  // The row first, unless the action is already there to press.
  return row && !row.classList.contains('is-selected') && (!action || action.hasAttribute('disabled')) ? row : action ?? row ?? null
}

export function findTargetElement(session: OccSessionState, target: CoachTarget): HTMLElement | null {
  switch (target.kind) {
    case 'train':
      return document.querySelector<HTMLElement>(`[data-testid^="train-hotspot-${target.trainId}-"]`)
    case 'stationButton': {
      // The command window the button opened: its Apply is next.
      const opened = document.querySelector('.line-map-popup-window--command')

      if (opened) {
        return findButtonByText(opened, 'button', (text) => text === 'Apply')
      }

      const platform = platformData.find((item) => item.code === target.station)

      return platform
        ? document.querySelector<HTMLElement>(`[data-testid="line-map-command-${target.command}-${Math.round(platform.x)}"]`)
        : null
    }
    case 'inspector':
      return findInspectorTarget(target)
    case 'timetableRow':
      return document.querySelector<HTMLElement>(`[data-testid^="timetable-row-${target.trainId}-"]`)
    case 'signal':
      return findSignalTarget(target)
    case 'scenarioMessage':
      return document.querySelector<HTMLElement>('.scenario-message button')
    case 'calls': {
      const tab = document.getElementById('line-map-calls-tab')

      // Once the Calls tab is open, the next click is the channel button.
      if (tab?.getAttribute('aria-selected') !== 'true') {
        return tab
      }

      const label = target.channel === 'RADIO' ? 'Radio' : 'Teleph.'

      return findButtonByText(document, '.line-map-call-controls button', (text) => text.startsWith(label))
    }
    case 'alarmRow': {
      const alarm = session.alarmSummaryRows.find((row) => row.scenarioAlarm && row.description.includes(`Train ${target.trainId}`))
        ?? session.alarmSummaryRows.find((row) => row.scenarioAlarm)

      if (!alarm) {
        return null
      }

      const row = findButtonByText(document, '.alarm-dom-row--data', (text) => text.includes(alarm.description))

      // Once the row is selected, the next click is Ack. selection.
      return row?.getAttribute('aria-pressed') === 'true'
        ? findButtonByText(document, '.scada-dom-button', (text) => text === 'Ack. selection')
        : row
    }
  }
}
