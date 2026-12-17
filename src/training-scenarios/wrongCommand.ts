import { getTrainReadinessModeFromCommand } from '../components/train-control/trainCommandState'
import type { SessionCommand } from '../session-commands/types'
import type { OccSessionState } from '../types'
import { isTrainingScenarioTaskComplete } from './assessment'
import { getTrainingScenarioDefinition } from './definitions'
import { getCurrentLessonTrainId, getLessonPlan } from './lessons'
import type { TrainingScenarioProcedureTrigger, TrainingScenarioTaskDefinition } from './types'
import { getWrongChoiceAlert } from './wrongChoiceAlerts'

// A wrong command in a Launch or Withdrawal lesson (client rule, 15 Dec): a
// wrong route, a wrong mode, a wrong train, or a step out of the SOP order.
// Opening or closing a panel, cancelling a dialog and looking around are never
// wrong. In Practice the command is refused with a tip naming the right action
// and the trainer gets a note; in Assessment the lesson ends as a Fail.

export type WrongCommandKind = 'route' | 'mode' | 'train' | 'order' | 'choice' | 'refused'

export type WrongCommand = {
  kind: WrongCommandKind
  // The trainer's note (Practice): "Trainee tried S655-S619: wrong route."
  note: string
  // The trainee's tip (Practice): "Not this route. Set S655 to S617 (SKG NB)."
  tip: string
  // The Fail's reason (Assessment): "Wrong route: S655-S619."
  failText: string
}

// Commands that only look: never a wrong command, even when refused.
const LOOKING_COMMANDS = new Set<SessionCommand['type']>([
  'ACK_ALARMS',
  'ASSIGN_TRAINEE',
  'ITAMA_ACK',
  'LOG_CALL',
  'OPEN_TRAIN_VIEW',
  'SCENARIO_MESSAGE_ACK',
  'SELECT_TRAIN',
  'SET_TIMETABLE_VIEW',
  'SHOW_NOTICE',
  'SIM_UPDATE',
  'TRAINEE_JOIN',
  'TRAINEE_LEAVE',
  'USE_TRAINING_AID',
])

let checksOn = true

// Tests only: a test that runs a lesson's commands in any order switches the
// wrong-command rule off (and back on at its end).
export function setWrongCommandChecksForTests(on: boolean) {
  checksOn = on
}

export function areWrongCommandChecksOn() {
  return checksOn
}

export function isLookingCommand(command: SessionCommand) {
  return LOOKING_COMMANDS.has(command.type)
}

// "Route R655_617" -> "S655-S617".
function routePair(routeLabel: string) {
  const match = /R(\d+)_(\d+)/.exec(routeLabel)

  return match ? `S${match[1]}-S${match[2]}` : routeLabel
}

// A step's label as a short instruction: the train prefix goes, a route step
// reads "Set S655 to S617 (SKG NB)".
export function getStepTip(task: Pick<TrainingScenarioTaskDefinition, 'label'>) {
  const label = task.label.replace(/^\d+ – /, '')
  const route = /^(Set|SET|UNFLEET|UNSET) route from Signal (S\d+) .*? to (S\d+) \((?:at |near )?(.*?)\)/.exec(label)

  if (route) {
    const verb = route[1].charAt(0).toUpperCase() + route[1].slice(1).toLowerCase()

    return `${verb} ${route[2]} to ${route[3]} (${route[4]})`
  }

  return label
}

// The routing steps and modes the lesson asks for, from its own steps.
function getLessonTriggers(session: OccSessionState) {
  return getTrainingScenarioDefinition(session.activeScenario.id).tasks.flatMap((task) => (task.procedure ? [task.procedure.on] : []))
}

type CommandStep = { task: TrainingScenarioTaskDefinition; trigger: TrainingScenarioProcedureTrigger }

// Whether the command is the one this step asks for (its kind and values; the
// state it leaves is not looked at).
function isCommandForStep(command: SessionCommand, trigger: TrainingScenarioProcedureTrigger) {
  switch (trigger.type) {
    case 'READINESS_SET':
      return command.type === 'TRAIN_READINESS' && getTrainReadinessModeFromCommand(command.command) === trigger.mode
    case 'PTI_INITIALISED':
      return command.type === 'PTI_INITIALISATION'
    case 'ROUTING_MODE_SET':
      return command.type === 'SET_ROUTE_MODE' && command.panelCode === trigger.station && command.mode === trigger.mode
    case 'ROUTE_UNFLEETED':
      return command.type === 'SIGNAL_ROUTE_FLEET' && !command.fleet && command.routeLabel === trigger.routeLabel
    case 'ROUTE_UNSET':
      return command.type === 'SIGNAL_ROUTE' && !command.set && command.routeLabel === trigger.routeLabel
    case 'ROUTE_SET':
      return command.type === 'SIGNAL_ROUTE' && command.set && command.routeLabel === trigger.routeLabel
    default:
      return false
  }
}

// The trainee's own state-changing steps, in SOP order.
const isCommandTrigger = (trigger: TrainingScenarioProcedureTrigger) => (
  ['READINESS_SET', 'PTI_INITIALISED', 'ROUTING_MODE_SET', 'ROUTE_UNFLEETED', 'ROUTE_UNSET', 'ROUTE_SET'].includes(trigger.type)
)

function describeCommand(command: SessionCommand) {
  switch (command.type) {
    case 'SIGNAL_ROUTE':
    case 'SIGNAL_ROUTE_FLEET':
      return routePair(command.routeLabel)
    case 'SET_ROUTE_MODE':
      return `${command.panelCode} ${command.mode === 'OCCM' ? 'Manual (OCCM)' : 'Auto (OCCA)'}`
    case 'TRAIN_READINESS':
      return `readiness ${command.command.toLowerCase()}`
    case 'PTI_INITIALISATION':
      return 'PTI initialisation'
    case 'ARRIVAL_DESTINATION':
      return 'arrival time'
    case 'TRAIN_DEPARTURE':
      return 'departure'
    case 'TRAIN_DOOR_COMMAND':
      return 'a door command'
    case 'ITAMA_CONFIRM':
      return 'ITAMA'
    default:
      return 'that command'
  }
}

const TRAIN_COMMANDS = new Set<SessionCommand['type']>([
  'ARRIVAL_DESTINATION',
  'ITAMA_CONFIRM',
  'PTI_INITIALISATION',
  'TRAIN_DEPARTURE',
  'TRAIN_DOOR_COMMAND',
  'TRAIN_READINESS',
])

// The next state-changing step of the train the trainee is on.
function getNextStep(session: OccSessionState, trainId: string | undefined): CommandStep | undefined {
  const task = getTrainingScenarioDefinition(session.activeScenario.id).tasks.find((item) => (
    item.procedure && isCommandTrigger(item.procedure.on) && item.trainId === trainId && !isTrainingScenarioTaskComplete(session, item)
  ))

  return task?.procedure ? { task, trigger: task.procedure.on } : undefined
}

function make(kind: WrongCommandKind, command: SessionCommand, lead: string, tip: string, failLead: string): WrongCommand {
  const what = describeCommand(command)

  return {
    failText: `${failLead}: ${what}`,
    kind,
    note: `Trainee tried ${what}: ${kind === 'order' ? 'step out of order' : `wrong ${kind}`}.`,
    tip: `${lead}${tip ? ` ${tip}.` : ''}`,
  }
}

// The wrong command this command is, in a Launch or Withdrawal lesson that is
// running; null when it is right, or only looks. Checked before the command
// runs; a wrong command changes nothing.
export function getWrongCommand(session: OccSessionState, command: SessionCommand): WrongCommand | null {
  if (session.scenarioMode !== 'RUNNING' || !getLessonPlan(session.activeScenario.id) || isLookingCommand(command)) {
    return null
  }

  // The SOP's own pop-up checks (wrong readiness, PTI numbers, arrival time,
  // route set) answer themselves: they refuse with their alert.
  if (getWrongChoiceAlert(session, command)) {
    return null
  }

  const trainId = getCurrentLessonTrainId(session)
  const next = getNextStep(session, trainId)
  const nextTip = next ? getStepTip(next.task) : ''
  const triggers = getLessonTriggers(session)

  // A wrong route: not one of the routes this lesson uses.
  if (command.type === 'SIGNAL_ROUTE' || command.type === 'SIGNAL_ROUTE_FLEET') {
    const routes = new Set(triggers.flatMap((trigger) => ('routeLabel' in trigger ? [trigger.routeLabel] : [])))

    if (!routes.has(command.routeLabel)) {
      return make('route', command, 'Not this route.', nextTip, 'Wrong route')
    }
  }

  // A wrong mode: not a routing mode this lesson asks for.
  if (command.type === 'SET_ROUTE_MODE') {
    const asked = triggers.some((trigger) => trigger.type === 'ROUTING_MODE_SET' && trigger.station === command.panelCode && trigger.mode === command.mode)

    if (!asked) {
      return make('mode', command, 'Not this mode.', nextTip, 'Wrong mode')
    }
  }

  // A wrong train: not one of the lesson's trains (a timetable train).
  const commandTrainId = 'trainId' in command ? command.trainId : undefined

  if (TRAIN_COMMANDS.has(command.type) && commandTrainId) {
    const isLessonTrain = getLessonPlan(session.activeScenario.id)!.trains.some((train) => train.trainId === commandTrainId)

    if (!isLessonTrain) {
      return make('train', command, 'Not this train.', trainId ? `Use ${trainId}` : '', 'Wrong train')
    }
  }

  // A step out of the SOP order: an earlier state-changing step of this train
  // is still open, or this step waits for another.
  const tasks = getTrainingScenarioDefinition(session.activeScenario.id).tasks
  const target = tasks.find((task) => (
    task.procedure && task.trainId === trainId && isCommandTrigger(task.procedure.on)
    && !isTrainingScenarioTaskComplete(session, task) && isCommandForStep(command, task.procedure.on)
  ))

  if (target?.procedure && next) {
    const { after } = target.procedure
    const afterOpen = after && !tasks.some((task) => task.id === after && isTrainingScenarioTaskComplete(session, task))
    const earlierOpen = next.task !== target

    if (afterOpen || earlierOpen) {
      return make('order', command, 'Not yet.', nextTip, 'Step out of order')
    }
  }

  return null
}

// A refusal that no check above named (the scenario's own guards: a departure
// not ready, a wrong choice alert, a door fault step out of order): still a
// wrong command, with its own reason.
export function getRefusedCommand(command: SessionCommand, reason: string): WrongCommand {
  const what = describeCommand(command)

  return {
    failText: `Wrong command: ${reason.replace(/\.$/, '')}`,
    kind: 'refused',
    note: `Trainee tried ${what}: ${reason.replace(/\.$/, '')}.`,
    tip: reason,
  }
}
