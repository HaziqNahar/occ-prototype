import assert from 'node:assert/strict'
import { applySessionCommand } from '../../src/session-commands/applySessionCommand'
import type { SessionActor, SessionCommand } from '../../src/session-commands/types'
import { buildScenarioReport } from '../../src/scenarioReport'
import { createInitialSession, restoreSession } from '../../src/sessionState'
import { trainingScenarioDefinitions } from '../../src/training-scenarios/definitions'
import { getCoachState, getStepHint } from '../../src/training-scenarios/hints'
import { scoreTrainingScenario } from '../../src/training-scenarios/assessment'
import type { TrainingScenarioRuntimeEvent } from '../../src/training-scenarios/types'
import { applyTrainingScenarioRuntimeEvent } from '../../src/trainingScenarios'
import { getTrainsAtStation } from '../../src/screens/line-map/stationTrains'
import { areTrainingAidsOn } from '../../src/trainingAids'
import type { OccSessionState, TrainingMode } from '../../src/types'
import { startRun } from './support/lesson'

const trainer: SessionActor = { name: 'Trainer', role: 'trainer' }
const trainee: SessionActor = { id: 'alex.tan@trainee.local', name: 'Alex Tan', role: 'trainee' }
const location = { station: 'PGL', track: 'SB' as const, trainId: '345' }

function apply(session: OccSessionState, actor: SessionActor, command: SessionCommand) {
  const result = applySessionCommand(session, command, { actor })

  assert.equal(result.accepted, true, `${command.type}: ${result.reason}`)
  return result.session
}

function loadDoorFault(trainingMode: TrainingMode, start = true) {
  const session = createInitialSession()
  const loaded = apply(session, trainer, {
    duration: '06:00',
    faultLocation: location,
    incident: 'Door fault',
    kind: 'DOOR_FAULT',
    timetableName: session.timetableName,
    trainingMode,
    type: 'LOAD_SCENARIO',
  })

  return start ? startRun(loaded) : loaded
}

// Loaded, not started: the coach waits for the trainer's Start.
assert.equal(getCoachState(loadDoorFault('PRACTICE', false)).kind, 'waiting')

// Aids are on for Practice runs; the trainer's switch turns them off and on.
{
  let session = loadDoorFault('PRACTICE')

  assert.equal(areTrainingAidsOn(session), true)
  assert.equal(applySessionCommand(session, { enabled: false, type: 'SET_TRAINING_AIDS' }, { actor: trainee }).accepted, false, 'only a trainer switches aids')

  session = apply(session, trainer, { enabled: false, type: 'SET_TRAINING_AIDS' })
  assert.equal(areTrainingAidsOn(session), false)
  assert.equal(restoreSession(JSON.parse(JSON.stringify(session))).trainingAids, false, 'the switch survives a restart')

  session = apply(session, trainer, { enabled: true, type: 'SET_TRAINING_AIDS' })
  assert.equal(areTrainingAidsOn(session), true)
}

// Assessment forces aids off, whatever the stored switch says, and the switch is refused.
{
  const session = loadDoorFault('ASSESSMENT')

  assert.equal(session.trainingAids, true)
  assert.equal(areTrainingAidsOn(session), false)
  assert.equal(applySessionCommand(session, { enabled: true, type: 'SET_TRAINING_AIDS' }, { actor: trainer }).accepted, false)
}

// The coach shows the next open step and where it is done.
{
  let session = loadDoorFault('PRACTICE')
  let state = getCoachState(session)

  assert.equal(state.kind, 'step')
  assert.equal(state.kind === 'step' && state.hint.taskId, 'select-door-fault-train')
  assert.deepEqual(state.kind === 'step' && state.hint.monitors, ['LINE_MAP'])
  assert.deepEqual(state.kind === 'step' && state.hint.how, ['Right-click Train 345 on the Line Map'])
  assert.deepEqual(state.kind === 'step' && state.hint.target, { kind: 'train', trainId: '345' })

  session = apply(session, trainee, { trainId: '345', type: 'SELECT_TRAIN', view: 'menu' })
  state = getCoachState(session)
  assert.equal(state.kind === 'step' && state.hint.taskId, 'acknowledge-door-fault')
  assert.deepEqual(state.kind === 'step' && state.hint.monitors, ['ALARMS'])
  assert.deepEqual(state.kind === 'step' && state.hint.target, { kind: 'alarmRow', trainId: '345' })

  // A call step lists only the calls still to make.
  const callTask = trainingScenarioDefinitions.find((item) => item.id === 'door-fault-ehs')!.tasks.find((task) => task.id === 'alert-cc-wc-ehs')!

  assert.deepEqual(getStepHint(session, callTask).how, [
    'Calls → Teleph. → Chief Controller (CC) → Alert CC of the incident',
    'Calls → Teleph. → Works Coordinator (WC) → Alert WC of the fault',
  ])
  session = apply(session, trainee, { request: { messageId: 'cc-alert-incident' }, type: 'LOG_CALL' })
  assert.deepEqual(getStepHint(session, callTask).how, ['Calls → Teleph. → Works Coordinator (WC) → Alert WC of the fault'])
  assert.deepEqual(getStepHint(session, callTask).monitors, ['ALARMS', 'LINE_MAP'])
  assert.deepEqual(getStepHint(session, callTask).target, { channel: 'TELEPHONE', kind: 'calls' })

  // A route is set from the signal ahead of the train; DISPATCH is on the panel
  // at the train's station (it acts only on the train there).
  const doorFaultTasks = trainingScenarioDefinitions.find((item) => item.id === 'door-fault')!.tasks
  const routeHint = getStepHint(session, doorFaultTasks.find((task) => task.mappedTaskId === 'setRoute')!)
  const ehsTasks = trainingScenarioDefinitions.find((item) => item.id === 'door-fault-ehs')!.tasks
  const dispatchHint = getStepHint(session, ehsTasks.find((task) => task.mappedTaskId === 'dispatchTrain')!)

  // Show me points at the signal ahead of the train (R13): 345 stands at PGL SB, so S700.
  assert.match(routeHint.how[0], /^Right-click signal S700 \(ahead of Train 345\) → Define Route/)
  assert.deepEqual(routeHint.target, { action: 'Set', kind: 'signal', signalLabel: 'S700' })
  assert.equal(dispatchHint.how[0], 'DISPATCH on the PGL station panel (Train 345 is there)')
  assert.deepEqual(dispatchHint.target, { command: 'DISPATCH', kind: 'stationButton', station: 'PGL' })
}

// Door Fault: after the route, the last step is the trainer's review, as on the
// console; it waits on the trainee's release (the lesson's completion rule, not
// a scored step), so the coach asks for the release, marked as the trainee's
// part of the trainer's step (R12).
{
  const event = (patch: Record<string, string>) => ({ source: 'Monitor 02 Line Map', trainId: '345', ...patch }) as TrainingScenarioRuntimeEvent
  let session = loadDoorFault('PRACTICE')

  session = applyTrainingScenarioRuntimeEvent(session, event({ type: 'TRAIN_SELECTED' })).next
  session = applyTrainingScenarioRuntimeEvent(session, event({ source: 'Monitor 01 Alarms', type: 'ALARM_ACKNOWLEDGED' })).next
  session = applyTrainingScenarioRuntimeEvent(session, event({ commandLabel: 'Confirm Closed/Locked', summaryStatus: 'CLOSED/LOCKED', type: 'DOOR_COMMAND_CONFIRMED' })).next
  session = applyTrainingScenarioRuntimeEvent(session, event({ routeLabel: 'Line Map route command', type: 'ROUTE_SET' })).next

  const totalTasks = scoreTrainingScenario(session).totalTasks
  let state = getCoachState(session)

  assert.equal(session.scenarioTasks.setRoute, true)
  assert.equal(session.scenarioTasks.dispatchTrain, false)
  assert.equal(state.kind, 'step', 'not "All steps done" before the release')
  assert.equal(state.kind === 'step' && state.hint.label, 'Review final door fault state', 'the same step as the trainer\'s list')
  assert.equal(state.kind === 'step' && state.hint.traineeAction, 'Release Train 345')
  assert.deepEqual(state.kind === 'step' && state.hint.how, [
    'DISPATCH on the PGL station panel (Train 345 is there)',
    'or Right-click Train 345 → Open inspector... → Control page → Door Open/Close Request → Confirm Closed/Locked, then Authorize movement',
  ])
  assert.deepEqual(state.kind === 'step' && state.hint.monitors, ['LINE_MAP'])
  assert.deepEqual(state.kind === 'step' && state.hint.target, { command: 'DISPATCH', kind: 'stationButton', station: 'PGL' })
  assert.equal(state.kind === 'step' && state.totalSteps, totalTasks, 'no step is added')

  // Released: the trainer completes the run, as before.
  session = applyTrainingScenarioRuntimeEvent(session, event({ commandLabel: 'Authorize Movement', summaryStatus: 'AUTHORIZED', type: 'DOOR_COMMAND_CONFIRMED' })).next
  state = getCoachState(session)
  assert.equal(session.scenarioTasks.dispatchTrain, true)
  assert.deepEqual(state.kind === 'step' && state.hint.how, ['The trainer completes the run on the console'])
  assert.equal(scoreTrainingScenario(session).totalTasks, totalTasks)
}

// Station panel commands act only on the train at that station.
{
  const session = loadDoorFault('PRACTICE')
  const panel = (station: string, trainId?: string) => applySessionCommand(
    session,
    { command: 'HOLD', station, trainId, type: 'SCADA_TRAIN_COMMAND' },
    { actor: trainee },
  )

  assert.equal(panel('PGL').accepted, true, 'the PGL panel holds the train at PGL')
  assert.equal(panel('PGL').session.trains.find((train) => train.id === '345')?.status, 'HOLD')
  assert.equal(panel('PGL', '345').accepted, true)
  assert.equal(panel('SKG', '345').reason, "Train 345 is not at SKG. Use the panel at the train's station.")

  const emptyStation = ['SKG', 'PGC'].find((station) => getTrainsAtStation(session.trains, station).length === 0)

  if (emptyStation) {
    assert.equal(panel(emptyStation).reason, `No train at ${emptyStation}.`)
  }
}

// Every step of every scenario gets a specific hint, without text written per
// step, on a run loaded and started as the trainer does it (the fault train
// placed in SKG–PGC at Start).
assert.equal(trainingScenarioDefinitions.length, 19, 'all 19 scenarios are checked')

for (const definition of trainingScenarioDefinitions) {
  const base = createInitialSession()
  let session = startRun(apply(base, trainer, {
    duration: definition.duration,
    faultLocation: location,
    incident: definition.incident,
    kind: definition.kind,
    timetableName: base.timetableName,
    trainingMode: 'PRACTICE',
    type: 'LOAD_SCENARIO',
  }))

  // Before the trainer assigns a launch or withdrawal train the hints still read.
  for (const task of definition.tasks) {
    assert.ok(getStepHint(session, task).how.every(Boolean), `${definition.id} / ${task.id} reads without a train`)
  }

  if (!definition.noTargetTrain && !session.activeScenario.targetTrainId) {
    session = { ...session, activeScenario: { ...session.activeScenario, targetTrainId: '345' } }
  }

  for (const task of definition.tasks) {
    const name = `${definition.id} / ${task.id}`
    const hint = getStepHint(session, task)

    assert.ok(hint.how.length > 0 && hint.how.every(Boolean), `${name} has a hint`)
    assert.ok(!hint.how[0].startsWith('On Monitor'), `${name} says how, not only where: ${hint.how[0]}`)
    assert.ok(!hint.label.includes('{') && !hint.how.some((line) => line.includes('{')), `${name} is filled in`)
    // Every step done on a trainee monitor has something for Show me to outline.
    assert.ok(hint.monitors.length === 0 || hint.target, `${name} has a Show me target`)

    if (hint.target?.kind === 'stationButton' && (definition.fault || definition.heldAtStation)) {
      assert.equal(hint.target.station, location.station, `${name} points at the fault station's panel`)
    }
  }
}

// Show me and Locate are counted for the report, and only while tips show.
{
  let session = loadDoorFault('PRACTICE')

  session = apply(session, trainee, { aid: 'SHOW_ME', type: 'USE_TRAINING_AID' })
  session = apply(session, trainee, { aid: 'SHOW_ME', type: 'USE_TRAINING_AID' })
  session = apply(session, trainee, { aid: 'LOCATE', type: 'USE_TRAINING_AID' })
  assert.deepEqual(session.assessmentMetrics.aidsUsed, { locate: 1, showMe: 2 })
  assert.equal('score' in session.assessmentMetrics, false, 'no score')
  assert.deepEqual(buildScenarioReport(session).archiveSummary.aidsUsed, { locate: 1, showMe: 2 })

  // A new run starts from zero.
  session = apply(session, trainer, {
    duration: '06:00',
    faultLocation: location,
    incident: 'Door fault',
    kind: 'DOOR_FAULT',
    timetableName: session.timetableName,
    trainingMode: 'PRACTICE',
    type: 'LOAD_SCENARIO',
  })
  assert.deepEqual(session.assessmentMetrics.aidsUsed, { locate: 0, showMe: 0 })

  session = apply(session, trainer, { enabled: false, type: 'SET_TRAINING_AIDS' })
  assert.equal(applySessionCommand(session, { aid: 'SHOW_ME', type: 'USE_TRAINING_AID' }, { actor: trainee }).accepted, false)
  assert.equal(applySessionCommand(loadDoorFault('ASSESSMENT'), { aid: 'LOCATE', type: 'USE_TRAINING_AID' }, { actor: trainee }).accepted, false)
  assert.equal(applySessionCommand(session, { aid: 'PEEK', type: 'USE_TRAINING_AID' } as unknown as SessionCommand, { actor: trainer }).accepted, false)
}
