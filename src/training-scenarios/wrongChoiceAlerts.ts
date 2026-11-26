import { isRunActive } from '../session-commands/runGuards'
import type { SessionCommand } from '../session-commands/types'
import type { OccSessionState } from '../types'
import { getTrainingScenarioDefinition } from './definitions'
import { getActiveTrainingScenarioTargetTrainId, getEligibleLaunchScenarioTargetOptions } from './targetSelection'
import type { TrainingScenarioKind } from './types'

// The "pop-up window alert if select wrongly" steps of the client's Launch and
// Withdrawal procedure (OCC Sims Scenario 1&2). The server refuses a wrong
// choice with the alert's two lines as its reason; the trainee's monitor runs the
// same check first so it can show the alert without a "Command successful".

export type WrongChoiceMode = 'block' | 'allow'

// 'block': a wrong choice is refused and changes nothing.
// 'allow': it is applied, but still alerts and counts as a wrong action.
export const WRONG_CHOICE_MODE: WrongChoiceMode = 'block'

let modeForTests: WrongChoiceMode | null = null

export function getWrongChoiceMode(): WrongChoiceMode {
  return modeForTests ?? WRONG_CHOICE_MODE
}

// Tests only: run the checks in the other mode (null goes back to the switch).
export function setWrongChoiceModeForTests(mode: WrongChoiceMode | null) {
  modeForTests = mode
}

export type WrongChoiceAlert = { line1: string; line2: string }

type WrongChoiceCheck = {
  alert: WrongChoiceAlert
  // Accepted values, upper case: a readiness command, "STATION / PLATFORM", or a
  // route label. PTI is checked against the launch train's own timetable row.
  expected: readonly string[]
  procedureStep: string
  scenario: TrainingScenarioKind
  // Only for a route set from this signal.
  signalLabel?: string
  type: 'ARRIVAL_DESTINATION' | 'PTI_INITIALISATION' | 'SIGNAL_ROUTE' | 'TRAIN_READINESS'
}

// Placeholder until SBST provides wording: the alert lines and this table.
export const WRONG_CHOICE_CHECKS: readonly WrongChoiceCheck[] = [
  {
    alert: { line1: 'Train readiness request', line2: 'Wrong selection' },
    expected: ['MAINLINE SERVICE'],
    procedureStep: 'Launch 4',
    scenario: 'TRAIN_LAUNCH',
    type: 'TRAIN_READINESS',
  },
  {
    alert: { line1: 'PTI initialisation', line2: 'Wrong input' },
    expected: [],
    procedureStep: 'Launch 5',
    scenario: 'TRAIN_LAUNCH',
    type: 'PTI_INITIALISATION',
  },
  {
    alert: { line1: 'Train arrival time setting', line2: 'Wrong selection' },
    expected: ['SKG / SKGN'],
    procedureStep: 'Launch 10',
    scenario: 'TRAIN_LAUNCH',
    type: 'ARRIVAL_DESTINATION',
  },
  {
    alert: { line1: 'Train readiness request', line2: 'Wrong selection' },
    expected: ['MAINLINE OFF SERVICE'],
    procedureStep: 'Withdrawal 2',
    scenario: 'TRAIN_WITHDRAWAL',
    type: 'TRAIN_READINESS',
  },
  {
    alert: { line1: 'Route Set', line2: 'Wrong selection' },
    expected: ['ROUTE R1104_704'],
    procedureStep: 'Withdrawal 7',
    scenario: 'TRAIN_WITHDRAWAL',
    signalLabel: 'S1104',
    type: 'SIGNAL_ROUTE',
  },
  {
    alert: { line1: 'Route Set', line2: 'Wrong selection' },
    expected: ['ROUTE R608_803'],
    procedureStep: 'Withdrawal 11',
    scenario: 'TRAIN_WITHDRAWAL',
    signalLabel: 'S608',
    type: 'SIGNAL_ROUTE',
  },
  {
    alert: { line1: 'Train arrival time setting', line2: 'Wrong selection' },
    expected: ['NED / RT2D'],
    procedureStep: 'Withdrawal 13',
    scenario: 'TRAIN_WITHDRAWAL',
    type: 'ARRIVAL_DESTINATION',
  },
]

const normalize = (value: string | undefined) => (value ?? '').trim().toUpperCase()

function findCheck(scenario: TrainingScenarioKind, type: WrongChoiceCheck['type'], signalLabel?: string) {
  return WRONG_CHOICE_CHECKS.find((check) => (
    check.scenario === scenario && check.type === type && check.signalLabel === signalLabel
  ))
}

// The launch train's numbers as the simulator's timetable gives them.
function getLaunchTimetableNumbers(session: OccSessionState, trainId: string) {
  const option = getEligibleLaunchScenarioTargetOptions(session).find((item) => item.trainId === trainId)

  return option ? { scheduleNumber: option.scheduleNumber, trainNumber: option.trainId } : null
}

const sameNumber = (left: string, right: string) => /^\d+$/.test(left) && /^\d+$/.test(right) && Number(left) === Number(right)

// The alert for a wrong Launch / Withdrawal choice, or null when the command is
// right or not one of the checked steps.
export function getWrongChoiceAlert(session: OccSessionState, command: SessionCommand): WrongChoiceAlert | null {
  if (!isRunActive(session)) {
    return null
  }

  const scenario = getTrainingScenarioDefinition(session.activeScenario.id).kind

  if (scenario !== 'TRAIN_LAUNCH' && scenario !== 'TRAIN_WITHDRAWAL') {
    return null
  }

  const targetTrainId = getActiveTrainingScenarioTargetTrainId(session)
  const isTarget = (trainId: string) => Boolean(targetTrainId) && trainId === targetTrainId
  const wrongUnless = (check: WrongChoiceCheck | undefined, value: string) => (
    check && !check.expected.includes(normalize(value)) ? check.alert : null
  )

  switch (command.type) {
    case 'TRAIN_READINESS':
      return isTarget(command.trainId) ? wrongUnless(findCheck(scenario, command.type), command.command) : null
    case 'ARRIVAL_DESTINATION':
      // A destination carried by a departure is not an Arrival Time.
      return isTarget(command.trainId) && !command.fromDeparture
        ? wrongUnless(findCheck(scenario, command.type), `${normalize(command.station)} / ${normalize(command.platformSiding)}`)
        : null
    case 'SIGNAL_ROUTE':
      return command.set ? wrongUnless(findCheck(scenario, command.type, command.signalLabel), command.routeLabel) : null
    case 'PTI_INITIALISATION': {
      const check = findCheck(scenario, command.type)
      const expected = check && isTarget(command.trainId) ? getLaunchTimetableNumbers(session, command.trainId) : null

      if (!check || !expected) {
        return null
      }

      return sameNumber(command.trainNumber, expected.trainNumber) && sameNumber(command.scheduleNumber, expected.scheduleNumber)
        ? null
        : check.alert
    }
    default:
      return null
  }
}

const REASON_SEPARATOR = ' / '

// The refusal reason the server sends, and the evidence row's detail.
export function formatWrongChoiceReason(alert: WrongChoiceAlert) {
  return `${alert.line1}${REASON_SEPARATOR}${alert.line2}`
}

// Back from a refusal reason to its alert (null for any other reason).
export function parseWrongChoiceReason(reason: string | null | undefined): WrongChoiceAlert | null {
  const check = WRONG_CHOICE_CHECKS.find((item) => formatWrongChoiceReason(item.alert) === reason)

  return check ? { ...check.alert } : null
}
