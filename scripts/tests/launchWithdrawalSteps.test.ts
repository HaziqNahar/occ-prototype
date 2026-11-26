import assert from 'node:assert/strict'
import { applySessionCommand } from '../../src/session-commands/applySessionCommand'
import type { SessionActor, SessionCommand } from '../../src/session-commands/types'
import { platformData } from '../../src/screens/line-map/model'
import { RT1_S655_TO_SKG_LAUNCH_ROUTE_STEPS, TRAIN_MARKER_UPPER_ROUTE_Y } from '../../src/screens/line-map/trainMovementRoutes'
import { createInitialSession } from '../../src/sessionState'
import { getAlarmRowKey } from '../../src/session-commands/types'
import { getStepHint } from '../../src/training-scenarios/hints'
import {
  applyTrainingScenarioProcedure,
  applyTrainingScenarioRuntimeEvent,
  completeTrainingScenarioDefinitionTask,
  getEligibleLaunchScenarioTargetOptions,
  getPendingTrainingScenarioMessage,
  getTrainingScenarioDefinition,
  scoreTrainingScenario,
} from '../../src/trainingScenarios'
import type { TrainingScenarioKind, TrainingScenarioRuntimeEvent } from '../../src/training-scenarios/types'
import type { OccSessionState } from '../../src/types'

// Train Launch (13 steps) and Train Withdrawal (15 steps) as in the client's
// procedure document, run through the session commands to a PASS.

const trainer: SessionActor = { name: 'Trainer', role: 'trainer' }
const trainee: SessionActor = { id: 'alex.tan@trainee.local', name: 'Alex Tan', role: 'trainee' }

function run(session: OccSessionState, actor: SessionActor, command: SessionCommand) {
  return applySessionCommand(session, command, { actor })
}

function apply(session: OccSessionState, actor: SessionActor, command: SessionCommand) {
  const result = run(session, actor, command)

  assert.equal(result.accepted, true, `${command.type}: ${result.reason}`)
  return result.session
}

function load(kind: TrainingScenarioKind, incident: string) {
  const session = createInitialSession()

  return apply(session, trainer, {
    duration: '06:00',
    incident,
    kind,
    timetableName: session.timetableName,
    trainingMode: 'PRACTICE',
    type: 'LOAD_SCENARIO',
  })
}

const done = (session: OccSessionState) => scoreTrainingScenario(session).taskResults
  .filter((task) => task.complete)
  .map((task) => task.id)
const isDone = (session: OccSessionState, taskId: string) => done(session).includes(taskId)

// Weights: equal per trainee action step, 0 for observe steps and the
// trainer's step, adding up to 100 with the trainer's review.
for (const id of ['train-launch', 'train-withdrawal']) {
  const { tasks } = getTrainingScenarioDefinition(id)
  const review = tasks[tasks.length - 1]
  const actions = tasks.filter((task) => task.weight > 0 && task !== review)

  assert.equal(tasks.reduce((total, task) => total + task.weight, 0), 100, id)
  assert.equal(new Set(actions.map((task) => task.weight)).size, 1, `${id}: action steps weigh the same`)
  assert.equal(review.mappedTaskId, 'completeScenario', id)
  assert.deepEqual(
    tasks.filter((task) => task.critical).map((task) => task.id),
    id === 'train-launch'
      ? ['launch-set-r655', 'launch-issue-times']
      : ['withdrawal-set-r1104', 'withdrawal-set-r608-803', 'withdrawal-issue-times'],
  )
  // Observe steps weigh nothing; every step has a hint before a train is given.
  const loaded = id === 'train-launch' ? load('TRAIN_LAUNCH', 'Train launch') : load('TRAIN_WITHDRAWAL', 'Train withdrawal')

  for (const task of tasks) {
    if (task.monitor === 'Monitor 02 Line Map' && task.weight === 0) {
      assert.match(getStepHint({ ...loaded, activeScenario: { ...loaded.activeScenario, targetTrainId: '306' } }, task).how.at(-1) ?? '', /completes by itself|by itself/, task.id)
    }

    assert.ok(getStepHint(loaded, task).how.length > 0, task.id)
  }
}

assert.equal(getTrainingScenarioDefinition('train-launch').tasks.length, 15, 'trainer step + 13 steps + review')
assert.equal(getTrainingScenarioDefinition('train-withdrawal').tasks.length, 17, 'trainer step + 15 steps + review')
assert.equal(getTrainingScenarioDefinition('train-launch').armNotice, 'Train at RT1. Launch it manually according to the train timetable.')
assert.equal(getTrainingScenarioDefinition('train-withdrawal').armNotice, 'Train arrived at PGC NB. Withdraw it manually to the depot.')

// Train Launch – Manually & According to Train Timetable, steps 1-13.
{
  let session = load('TRAIN_LAUNCH', 'Train launch')
  const trainId = '306'

  assert.equal(session.scenarioNotice.text, 'Train at RT1. Launch it manually according to the train timetable.')
  assert.deepEqual(done(session), [])

  session = apply(session, trainer, { trainId, type: 'ASSIGN_LAUNCH_TRAIN' })
  // Step 2 is an observe step: it completes by itself once the train is at RT1.
  assert.deepEqual(done(session), ['assign-launch-train', 'launch-arrived-rt1'])

  session = apply(session, trainee, { trainId, type: 'SELECT_TRAIN', view: 'timetable' }) // 1
  session = apply(session, trainee, { page: 'information', trainId, type: 'SELECT_TRAIN', view: 'inspector' }) // 3
  session = apply(session, trainee, { command: 'MAINLINE SERVICE', trainId, type: 'TRAIN_READINESS' }) // 4
  // PTI numbers come from the launch train's timetable row (a wrong input alerts).
  const scheduleNumber = getEligibleLaunchScenarioTargetOptions(session).find((option) => option.trainId === trainId)!.scheduleNumber
  session = apply(session, trainee, { scheduleNumber, trainId, trainNumber: trainId, type: 'PTI_INITIALISATION' }) // 5

  // Routing mode at another station does not count.
  session = apply(session, trainee, { mode: 'OCCM', panelCode: 'PGL', type: 'SET_ROUTE_MODE' })
  assert.equal(isDone(session, 'launch-routing-skg'), false)
  session = apply(session, trainee, { mode: 'OCCM', panelCode: 'SKG', type: 'SET_ROUTE_MODE' }) // 6
  assert.equal(run(session, trainee, { mode: 'OCCM', panelCode: 'XYZ', type: 'SET_ROUTE_MODE' }).accepted, false)

  session = apply(session, trainee, { fleet: false, routeLabel: 'Route R613_617', signalLabel: 'S613', type: 'SIGNAL_ROUTE_FLEET' }) // 7
  session = apply(session, trainee, { routeLabel: 'Route R613_617', set: false, signalLabel: 'S613', type: 'SIGNAL_ROUTE' }) // 8
  session = apply(session, trainee, { routeLabel: 'Route R655_617', set: true, signalLabel: 'S655', type: 'SIGNAL_ROUTE' }) // 9

  assert.equal(isDone(session, 'launch-issue-times'), false)
  session = apply(session, trainee, { direction: 'right', platformSiding: 'SKGN', station: 'SKG', trainId, type: 'ARRIVAL_DESTINATION' })
  assert.equal(isDone(session, 'launch-issue-times'), false, 'Arrival alone is not step 10')
  session = apply(session, trainee, { routeLabel: 'Route R655_617', trainId, type: 'TRAIN_DEPARTURE' }) // 10
  // Step 11 observes Action Needed turn NO.
  assert.equal(isDone(session, 'launch-issue-times'), true)
  assert.equal(isDone(session, 'launch-action-needed-no'), true)
  assert.equal(isDone(session, 'launch-departs-rt1'), false)

  // The Line Map steps the train; steps 12-13 complete by themselves.
  const step = (index: number, isMoving: boolean) => ({
    id: trainId,
    isMoving,
    occupancySegmentId: RT1_S655_TO_SKG_LAUNCH_ROUTE_STEPS[index].segmentId,
    x: RT1_S655_TO_SKG_LAUNCH_ROUTE_STEPS[index].point.x,
    y: RT1_S655_TO_SKG_LAUNCH_ROUTE_STEPS[index].point.y,
  })
  session = apply(session, trainee, { patch: { trains: [step(2, true)] }, type: 'SIM_UPDATE' })
  assert.equal(isDone(session, 'launch-departs-rt1'), true, 'step 12: the train departs RT1')
  assert.equal(isDone(session, 'launch-route-normalised'), false)
  session = apply(session, trainee, { patch: { trains: [step(RT1_S655_TO_SKG_LAUNCH_ROUTE_STEPS.length - 1, false)] }, type: 'SIM_UPDATE' })
  session = apply(session, trainee, { depotLeg: false, launchHandoff: true, routeLabel: 'Route R655_617', trainId, type: 'MANUAL_ROUTE_COMPLETED' })
  assert.equal(isDone(session, 'launch-route-normalised'), true, 'step 13: stopped at SKG NB')

  session = apply(session, trainer, { state: 'COMPLETE', type: 'SET_SCENARIO_STATE' })
  const score = scoreTrainingScenario(session)

  assert.equal(score.completedTasks, 15)
  assert.equal(score.score, 100)
  assert.equal(score.result, 'PASS')
  assert.equal(session.assessmentMetrics.result, 'PASS')
}

// Launch: a step a trainer cannot tick, and steps on the wrong train or route do not count.
{
  let session = apply(load('TRAIN_LAUNCH', 'Train launch'), trainer, { trainId: '306', type: 'ASSIGN_LAUNCH_TRAIN' })

  assert.equal(run(session, trainer, { label: 'x', taskId: 'launch-routing-skg', type: 'CONFIRM_TASK' }).accepted, false)
  session = apply(session, trainee, { command: 'MAINLINE SERVICE', trainId: '317', type: 'TRAIN_READINESS' })
  // A wrong readiness choice on the launch train is refused (wrong-choice alert).
  assert.equal(run(session, trainee, { command: 'ASLEEP', trainId: '306', type: 'TRAIN_READINESS' }).accepted, false)
  session = apply(session, trainee, { fleet: false, routeLabel: 'Route R608_600', signalLabel: 'S608', type: 'SIGNAL_ROUTE_FLEET' })
  assert.equal(isDone(session, 'launch-readiness-mainline'), false)
  assert.equal(isDone(session, 'launch-unfleet-r613'), false)
}

// Train Withdrawal – Manually, steps 1-15, as one run from PGC NB to the depot.
function startWithdrawal() {
  const pgc = platformData.find((platform) => platform.code === 'PGC')!
  let session = load('TRAIN_WITHDRAWAL', 'Train withdrawal')

  assert.equal(session.scenarioNotice.text, 'Train arrived at PGC NB. Withdraw it manually to the depot.')
  session = apply(session, trainee, {
    patch: {
      trains: [{
        direction: 'right',
        id: '312',
        isMoving: false,
        lineMapVisible: true,
        service: 'NB',
        status: 'WAIT',
        timetablePlayback: true,
        x: pgc.x,
        y: TRAIN_MARKER_UPPER_ROUTE_Y,
      }],
    },
    type: 'SIM_UPDATE',
  })
  session = apply(session, trainee, { trainId: '312', type: 'SELECT_TRAIN', view: 'timetable' })
  // Step 1 is an observe step: the train is at PGC NB.
  assert.deepEqual(done(session), ['assign-withdrawal-train', 'withdrawal-arrived-pgc'])

  session = apply(session, trainee, { command: 'MAINLINE OFF SERVICE', trainId: '312', type: 'TRAIN_READINESS' }) // 2
  assert.equal(isDone(session, 'withdrawal-doors-closed'), true, 'step 3 completes by itself')

  // Step 5's CSO message waits for step 4.
  assert.equal(getPendingTrainingScenarioMessage(session), undefined)
  assert.equal(run(session, trainee, { messageId: 'withdrawal-cso-train-clear', type: 'SCENARIO_MESSAGE_ACK' }).accepted, false)
  // Granting ITAMA before it is removed is not step 12.
  session = apply(session, trainee, { step: 'authorised', trainId: '312', type: 'ITAMA_CONFIRM' })
  assert.equal(isDone(session, 'withdrawal-grant-itama'), false)

  session = apply(session, trainee, { step: 'not-authorised-preparation', trainId: '312', type: 'ITAMA_CONFIRM' })
  session = apply(session, trainee, { step: 'not-authorised', trainId: '312', type: 'ITAMA_CONFIRM' }) // 4
  assert.equal(isDone(session, 'withdrawal-remove-itama'), true)

  const message = getPendingTrainingScenarioMessage(session)

  assert.deepEqual(message, {
    from: 'CSO',
    id: 'withdrawal-cso-train-clear',
    text: 'CSO onboard declared train clear completed, and the train is ready to be sent back to Depot.',
    trainId: '312',
  })
  session = apply(session, trainee, { messageId: message!.id, type: 'SCENARIO_MESSAGE_ACK' }) // 5
  assert.equal(isDone(session, 'withdrawal-cso-train-clear'), true)
  assert.equal(getPendingTrainingScenarioMessage(session), undefined, 'the message closes')
  assert.ok(session.evidenceLog.some((row) => row.action === 'CSO message acknowledged' && row.result === 'accepted' && row.actor === 'Alex Tan'))
  assert.equal(run(session, trainee, { messageId: message!.id, type: 'SCENARIO_MESSAGE_ACK' }).accepted, false)

  session = apply(session, trainee, { mode: 'OCCM', panelCode: 'PGC', type: 'SET_ROUTE_MODE' }) // 6
  session = apply(session, trainee, { routeLabel: 'Route R1104_704', set: true, signalLabel: 'S1104', type: 'SIGNAL_ROUTE' }) // 7
  session = apply(session, trainee, { mode: 'OCCM', panelCode: 'SKG', type: 'SET_ROUTE_MODE' }) // 8
  session = apply(session, trainee, { fleet: false, routeLabel: 'Route R608_600', signalLabel: 'S608', type: 'SIGNAL_ROUTE_FLEET' }) // 9
  session = apply(session, trainee, { routeLabel: 'Route R608_600', set: false, signalLabel: 'S608', type: 'SIGNAL_ROUTE' }) // 10
  session = apply(session, trainee, { routeLabel: 'Route R608_803', set: true, signalLabel: 'S608', type: 'SIGNAL_ROUTE' }) // 11

  // Times issued before ITAMA is granted are not step 13.
  session = apply(session, trainee, { direction: 'left', platformSiding: 'RT2D', station: 'NED', trainId: '312', type: 'ARRIVAL_DESTINATION' })
  session = apply(session, trainee, { routeLabel: 'Route R608_803', trainId: '312', type: 'TRAIN_DEPARTURE' })
  assert.equal(isDone(session, 'withdrawal-issue-times'), false)

  session = apply(session, trainee, { step: 'authorised-preparation', trainId: '312', type: 'ITAMA_CONFIRM' })
  session = apply(session, trainee, { step: 'authorised', trainId: '312', type: 'ITAMA_CONFIRM' }) // 12
  assert.equal(isDone(session, 'withdrawal-grant-itama'), true)
  assert.equal(isDone(session, 'withdrawal-issue-times'), false)

  return session
}

function finishWithdrawal(session: OccSessionState) {
  const completed = apply(session, trainer, { state: 'COMPLETE', type: 'SET_SCENARIO_STATE' })
  const score = scoreTrainingScenario(completed)

  assert.equal(score.completedTasks, 17)
  assert.equal(score.score, 100)
  assert.equal(score.result, 'PASS')
}

// One NED / RT2D pair after the grant is step 13; a SKG / SKGS arrival (the old
// two-leg path) now alerts.
{
  let session = startWithdrawal()

  assert.equal(run(session, trainee, { direction: 'left', platformSiding: 'SKGS', station: 'SKG', trainId: '312', type: 'ARRIVAL_DESTINATION' }).accepted, false)
  session = apply(session, trainee, { direction: 'left', platformSiding: 'RT2D', station: 'NED', trainId: '312', type: 'ARRIVAL_DESTINATION' })
  session = apply(session, trainee, { routeLabel: 'Route R1104_704', trainId: '312', type: 'TRAIN_DEPARTURE' }) // 13
  assert.equal(isDone(session, 'withdrawal-issue-times'), true)
  assert.equal(isDone(session, 'withdrawal-action-needed-no'), true, 'step 14 completes by itself')
  session = apply(session, trainee, { depotLeg: true, launchHandoff: false, routeLabel: 'Route R1104_704', trainId: '312', type: 'MANUAL_ROUTE_COMPLETED' }) // 15
  assert.equal(isDone(session, 'withdrawal-departs-depot'), true)

  finishWithdrawal(session)
}

// Withdrawal step 1 needs the train stopped at PGC NB, not anywhere on the line.
{
  const bound = apply(load('TRAIN_WITHDRAWAL', 'Train withdrawal'), trainee, {
    patch: { trains: [{ id: '312', lineMapVisible: true, timetablePlayback: true }] },
    type: 'SIM_UPDATE',
  })
  const pgl = platformData.find((platform) => platform.code === 'PGL')!
  const pgc = platformData.find((platform) => platform.code === 'PGC')!
  // The scenario train, wherever it is: the observe step checks only where it is.
  const at = (x: number, isMoving: boolean) => applyTrainingScenarioProcedure({
    ...bound,
    activeScenario: { ...bound.activeScenario, targetTrainId: '312' },
    trains: bound.trains.map((train) => (train.id === '312' ? { ...train, isMoving, x, y: TRAIN_MARKER_UPPER_ROUTE_Y } : train)),
  })

  assert.equal(isDone(at(pgl.x, false), 'assign-withdrawal-train'), true)
  assert.equal(isDone(at(pgl.x, false), 'withdrawal-arrived-pgc'), false, 'at PGL')
  assert.equal(isDone(at(pgc.x, true), 'withdrawal-arrived-pgc'), false, 'still moving')
  assert.equal(isDone(at(pgc.x, false), 'withdrawal-arrived-pgc'), true, 'stopped at PGC NB')
}

// The movement work's simulator events complete the same observe steps:
// SALOON_DOORS_CLOSED (Withdrawal 3), ROUTE_NORMALISED / TRAIN_STOPPED_AT_PLATFORM
// (Launch 13) and DEPOT_ENDPOINT_REACHED (Withdrawal 15).
{
  const simEvent = (event: Record<string, string>) => event as unknown as TrainingScenarioRuntimeEvent
  let withdrawal = startWithdrawal()

  // Step 2 done on a train whose saloon doors are open: step 3 waits for them to close.
  const loaded = load('TRAIN_WITHDRAWAL', 'Train withdrawal')
  const readiness = completeTrainingScenarioDefinitionTask(
    { ...loaded, activeScenario: { ...loaded.activeScenario, targetTrainId: '312' } },
    'withdrawal-readiness-off-service',
    'Line Map Train Control',
    { allowRuntimeOnly: true },
  )
  assert.equal(readiness.allowed, true)
  const openDoors = {
    ...readiness.next,
    trains: readiness.next.trains.map((train) => (train.id === '312' ? { ...train, saloonDoorsOpenAt: 'rail-1109' } : train)),
  }
  const closeDoors = (closeAt: number) => ({
    ...openDoors,
    trains: openDoors.trains.map((train) => (train.id === '312' ? { ...train, saloonDoorsCloseAt: closeAt } : train)),
  })

  assert.equal(isDone(applyTrainingScenarioProcedure(openDoors), 'withdrawal-doors-closed'), false, 'doors still open')
  assert.equal(isDone(applyTrainingScenarioProcedure(closeDoors(Date.now() + 3000)), 'withdrawal-doors-closed'), true, 'doors commanded closed')
  assert.equal(
    isDone(applyTrainingScenarioRuntimeEvent(openDoors, simEvent({ source: 'Monitor 02 Line Map', trainId: '312', type: 'SALOON_DOORS_CLOSED' })).next, 'withdrawal-doors-closed'),
    true,
    'door-close event',
  )

  withdrawal = apply(withdrawal, trainee, { direction: 'left', platformSiding: 'RT2D', station: 'NED', trainId: '312', type: 'ARRIVAL_DESTINATION' })
  withdrawal = apply(withdrawal, trainee, { routeLabel: 'Manual PGC NB to RT2 depot', trainId: '312', type: 'TRAIN_DEPARTURE' })
  withdrawal = applyTrainingScenarioRuntimeEvent(withdrawal, simEvent({ routeLabel: 'Manual PGC NB to RT2 depot', source: 'Monitor 02 Line Map', trainId: '312', type: 'DEPOT_ENDPOINT_REACHED' })).next
  assert.equal(isDone(withdrawal, 'withdrawal-departs-depot'), true)

  let launch = apply(load('TRAIN_LAUNCH', 'Train launch'), trainer, { trainId: '306', type: 'ASSIGN_LAUNCH_TRAIN' })
  launch = apply(launch, trainee, { command: 'MAINLINE SERVICE', trainId: '306', type: 'TRAIN_READINESS' })
  launch = apply(launch, trainee, { routeLabel: 'Route R655_617', set: true, signalLabel: 'S655', type: 'SIGNAL_ROUTE' })
  launch = apply(launch, trainee, { direction: 'right', platformSiding: 'SKGN', station: 'SKG', trainId: '306', type: 'ARRIVAL_DESTINATION' })
  launch = apply(launch, trainee, { routeLabel: 'Route R655_617', trainId: '306', type: 'TRAIN_DEPARTURE' })
  launch = apply(launch, trainee, { patch: { trains: [{ id: '306', isMoving: true }] }, type: 'SIM_UPDATE' })
  assert.equal(isDone(launch, 'launch-departs-rt1'), true)

  const otherPlatform = applyTrainingScenarioRuntimeEvent(launch, simEvent({ platform: 'PGL NB', routeLabel: 'x', source: 'Monitor 02 Line Map', trainId: '306', type: 'TRAIN_STOPPED_AT_PLATFORM' })).next
  assert.equal(isDone(otherPlatform, 'launch-route-normalised'), false)
  const normalised = applyTrainingScenarioRuntimeEvent(launch, simEvent({ routeLabel: 'Route R655_617', source: 'Monitor 02 Line Map', trainId: '306', type: 'ROUTE_NORMALISED' })).next
  assert.equal(isDone(normalised, 'launch-route-normalised'), true)
  const stopped = applyTrainingScenarioRuntimeEvent(launch, simEvent({ platform: 'SKG NB', routeLabel: 'Route R655_617', source: 'Monitor 02 Line Map', trainId: '306', type: 'TRAIN_STOPPED_AT_PLATFORM' })).next
  assert.equal(isDone(stopped, 'launch-route-normalised'), true)
}

// Other scenarios have no procedure steps and no CSO message.
{
  const session = load('DOOR_FAULT', 'Door fault')

  assert.equal(getTrainingScenarioDefinition(session.activeScenario.id).tasks.some((task) => task.procedure), false)
  assert.equal(getPendingTrainingScenarioMessage(session), undefined)
  assert.equal(run(session, trainee, { messageId: 'withdrawal-cso-train-clear', type: 'SCENARIO_MESSAGE_ACK' }).accepted, false)
}

// Scoring rule: every refused trainee action is recorded and shown as Wrong, but
// only an out-of-order step refused by the scenario workflow (a scoring error)
// costs 5 points. Wrong-choice alerts and other refusals cost nothing.
{
  const refuse = (session: OccSessionState, command: SessionCommand) => {
    const result = run(session, trainee, command)

    assert.equal(result.accepted, false, `${command.type} refused`)
    return result.session
  }
  const trainId = '306'
  let session = apply(load('TRAIN_LAUNCH', 'Train launch'), trainer, { trainId, type: 'ASSIGN_LAUNCH_TRAIN' })
  const scheduleNumber = getEligibleLaunchScenarioTargetOptions(session).find((option) => option.trainId === trainId)!.scheduleNumber

  session = apply(session, trainee, { trainId, type: 'SELECT_TRAIN', view: 'timetable' })
  session = apply(session, trainee, { page: 'information', trainId, type: 'SELECT_TRAIN', view: 'inspector' })
  session = refuse(session, { command: 'HV ISOLATED', trainId, type: 'TRAIN_READINESS' })
  session = apply(session, trainee, { command: 'MAINLINE SERVICE', trainId, type: 'TRAIN_READINESS' })
  session = refuse(session, { scheduleNumber: '9999', trainId, trainNumber: trainId, type: 'PTI_INITIALISATION' })
  session = apply(session, trainee, { scheduleNumber, trainId, trainNumber: trainId, type: 'PTI_INITIALISATION' })
  session = apply(session, trainee, { mode: 'OCCM', panelCode: 'SKG', type: 'SET_ROUTE_MODE' })
  session = apply(session, trainee, { fleet: false, routeLabel: 'Route R613_617', signalLabel: 'S613', type: 'SIGNAL_ROUTE_FLEET' })
  session = apply(session, trainee, { routeLabel: 'Route R613_617', set: false, signalLabel: 'S613', type: 'SIGNAL_ROUTE' })
  session = apply(session, trainee, { routeLabel: 'Route R655_617', set: true, signalLabel: 'S655', type: 'SIGNAL_ROUTE' })
  session = refuse(session, { direction: 'right', platformSiding: 'SKGS', station: 'SKG', trainId, type: 'ARRIVAL_DESTINATION' })
  session = apply(session, trainee, { direction: 'right', platformSiding: 'SKGN', station: 'SKG', trainId, type: 'ARRIVAL_DESTINATION' })
  session = apply(session, trainee, { routeLabel: 'Route R655_617', trainId, type: 'TRAIN_DEPARTURE' })
  session = apply(session, trainee, { patch: { trains: [{ id: trainId, isMoving: true }] }, type: 'SIM_UPDATE' })
  session = apply(session, trainee, { depotLeg: false, launchHandoff: true, routeLabel: 'Route R655_617', trainId, type: 'MANUAL_ROUTE_COMPLETED' })
  session = apply(session, trainer, { state: 'COMPLETE', type: 'SET_SCENARIO_STATE' })

  const launchScore = scoreTrainingScenario(session)

  assert.equal(launchScore.rejectedActions, 3, 'three wrong choices shown as Wrong')
  assert.equal(session.evidenceLog.some((row) => row.scoringError), false, 'no scoring error')
  assert.equal(launchScore.score, 100)
  assert.equal(launchScore.result, 'PASS')
  assert.equal(session.assessmentMetrics.score, 100)
  assert.equal(session.assessmentMetrics.rejectedActions, 3)

  // Door Fault: acknowledging the alarm before selecting the train is out of
  // order. (A train is selected first so the score has points to lose.)
  let doorFault = load('DOOR_FAULT', 'Door fault')
  const faultTrainId = doorFault.activeScenario.targetTrainId!
  const alarm = doorFault.alarmSummaryRows.find((row) => row.scenarioAlarm)!

  assert.equal(run(doorFault, trainee, { rowKeys: [getAlarmRowKey(alarm)], type: 'ACK_ALARMS' }).session.evidenceLog[0].scoringError, true)
  doorFault = apply(doorFault, trainee, { trainId: faultTrainId, type: 'SELECT_TRAIN', view: 'menu' })
  assert.ok(scoreTrainingScenario(doorFault).score >= 5)

  const outOfOrder = run(doorFault, trainee, { command: 'DISPATCH', trainId: faultTrainId, type: 'SCADA_TRAIN_COMMAND' })
  const doorScore = scoreTrainingScenario(outOfOrder.session)

  assert.equal(outOfOrder.accepted, false, 'dispatch before acknowledging refused')
  assert.equal(outOfOrder.reason, 'Acknowledge the door fault before dispatch.')
  assert.equal(outOfOrder.session.evidenceLog.filter((row) => row.scoringError && row.actorRole === 'trainee').length, 1)
  assert.equal(doorScore.rejectedActions, 1)
  assert.equal(doorScore.score, scoreTrainingScenario(doorFault).score - 5, 'a scoring error costs 5')

  // The trainer's refused Complete is not the trainee's: no Wrong, no points.
  const refusedComplete = run(outOfOrder.session, trainer, { state: 'COMPLETE', type: 'SET_SCENARIO_STATE' }).session

  assert.equal(scoreTrainingScenario(refusedComplete).rejectedActions, 1)
  assert.equal(scoreTrainingScenario(refusedComplete).score, doorScore.score)
}
