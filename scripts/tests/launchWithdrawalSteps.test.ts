import assert from 'node:assert/strict'
import { setLessonStartTrafficForTests } from '../../src/session-commands/trainerCommands'

// Server-only lesson runs: no Line Map moves timetable traffic, so lessons load onto an empty line.
setLessonStartTrafficForTests(false)
import { applySessionCommand } from '../../src/session-commands/applySessionCommand'
import type { SessionActor, SessionCommand } from '../../src/session-commands/types'
import { platformData } from '../../src/screens/line-map/model'
import { RT1_S655_TO_SKG_LAUNCH_ROUTE_STEPS, TRAIN_MARKER_UPPER_ROUTE_Y } from '../../src/screens/line-map/trainMovementRoutes'
import { createInitialSession } from '../../src/sessionState'
import { getAlarmRowKey } from '../../src/session-commands/types'
import { getStepHint } from '../../src/training-scenarios/hints'
import { getLaunchLessonTrain } from '../../src/training-scenarios/launchLesson'
import {
  applyTrainingScenarioProcedure,
  applyTrainingScenarioRuntimeEvent,
  completeTrainingScenarioDefinitionTask,
  getPendingTrainingScenarioMessage,
  getTrainingScenarioDefinition,
  scoreTrainingScenario,
} from '../../src/trainingScenarios'
import type { TrainingScenarioKind, TrainingScenarioRuntimeEvent } from '../../src/training-scenarios/types'
import type { OccSessionState } from '../../src/types'
import { atLessonTime, depart, hms, runMove, skgHandoverPatch, startRun, tickTo } from './support/lesson'
import { setWrongCommandChecksForTests } from '../../src/training-scenarios/wrongCommand'

// This test runs a lesson's commands in any order: the wrong-command rule is off.
setWrongCommandChecksForTests(false)

// Train Launch (13 steps per train, three trains a lesson) and Train
// Withdrawal (15 steps) as in the client's procedure document, run through the
// session commands to a PASS.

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

// Load, then the trainer's Start.
function load(kind: TrainingScenarioKind, incident: string) {
  const session = createInitialSession()

  return startRun(apply(session, trainer, {
    duration: '06:00',
    incident,
    kind,
    timetableName: session.timetableName,
    trainingMode: 'PRACTICE',
    type: 'LOAD_SCENARIO',
  }))
}

const done = (session: OccSessionState) => scoreTrainingScenario(session).taskResults
  .filter((task) => task.complete)
  .map((task) => task.id)
const isDone = (session: OccSessionState, taskId: string) => done(session).includes(taskId)

// Weights: equal per trainee action step, 0 for observe steps, adding up to
// 100 with the trainer's review.
for (const id of ['train-launch', 'train-launch-pm', 'train-withdrawal', 'train-withdrawal-pm']) {
  const { tasks } = getTrainingScenarioDefinition(id)
  const review = tasks[tasks.length - 1]
  const actions = tasks.filter((task) => task.weight > 0 && task !== review)

  assert.equal(tasks.reduce((total, task) => total + task.weight, 0), 100, id)
  assert.equal(new Set(actions.map((task) => task.weight)).size, 1, `${id}: action steps weigh the same`)
  assert.equal(review.mappedTaskId, 'completeScenario', id)
}

assert.deepEqual(
  getTrainingScenarioDefinition('train-launch').tasks.filter((task) => task.critical).map((task) => task.id),
  ['313', '316', '319'].flatMap((trainId) => [`launch-set-r655-${trainId}`, `launch-issue-times-${trainId}`]),
)
assert.deepEqual(
  getTrainingScenarioDefinition('train-withdrawal').tasks.filter((task) => task.critical).map((task) => task.id),
  ['336', '338', '341', '343'].flatMap((trainId) => ['withdrawal-set-r1104', 'withdrawal-set-r608-803', 'withdrawal-issue-times'].map((stepId) => stepId + '-' + trainId)),
)

// Observe steps weigh nothing; every step has a hint.
{
  const launch = tickTo(load('TRAIN_LAUNCH', 'AM peak'), hms(7, 1))
  const withdrawal = tickTo(load('TRAIN_WITHDRAWAL', 'AM peak'), hms(9, 0, 1))

  for (const [session, id] of [[launch, 'train-launch'], [withdrawal, 'train-withdrawal']] as const) {
    for (const task of getTrainingScenarioDefinition(id).tasks) {
      if (task.monitor === 'Monitor 02 Line Map' && task.weight === 0) {
        const withTarget = { ...session, activeScenario: { ...session.activeScenario, targetTrainId: '313' } }

        assert.match(getStepHint(withTarget, task).how.at(-1) ?? '', /completes by itself|by itself/, task.id)
      }

      assert.ok(getStepHint(session, task).how.length > 0, task.id)
    }
  }
}

// A lesson: 13 SOP steps per train, labelled with the train; steps 5–7
// (routing at SKG, unfleet and unset R613_617) only for the first train; no
// trainer step to assign a train; the trainer's review last.
{
  const { tasks } = getTrainingScenarioDefinition('train-launch')
  const forTrain = (trainId: string) => tasks.filter((task) => task.trainId === trainId)

  assert.equal(tasks.length, 13 + 13 + 13 + 1)
  assert.equal(forTrain('313').length, 13)
  assert.equal(forTrain('316').length, 13)
  assert.equal(forTrain('319').length, 13)
  assert.equal(tasks.some((task) => task.id.startsWith('assign-')), false, 'no Assign the launch train step')
  assert.deepEqual(tasks.filter((task) => task.id.startsWith('launch-routing-skg')).map((task) => task.id), ['launch-routing-skg-313', 'launch-routing-skg-316', 'launch-routing-skg-319'])
  assert.deepEqual(tasks.filter((task) => task.id.startsWith('launch-unfleet-r613')).map((task) => task.id), ['launch-unfleet-r613-313', 'launch-unfleet-r613-316', 'launch-unfleet-r613-319'])
  assert.deepEqual(tasks.filter((task) => task.id.startsWith('launch-unset-r613')).map((task) => task.id), ['launch-unset-r613-313', 'launch-unset-r613-316', 'launch-unset-r613-319'])
  assert.ok(forTrain('316').every((task) => task.label.startsWith('316 – ')))
  assert.equal(tasks.at(-1)!.id, 'review-launch-outcome')
  assert.equal(tasks.at(-1)!.label, 'Review final launch state')
  // 27 action steps of 3, and the review's 19.
  assert.equal(tasks.filter((task) => task.weight === 3).length, 27)
  assert.equal(tasks.at(-1)!.weight, 19)
  assert.equal(getTrainingScenarioDefinition('train-launch').title, 'Manual train launch – AM peak')
  assert.equal(getTrainingScenarioDefinition('train-launch-pm').title, 'Manual train launch – PM peak')
  assert.equal(getTrainingScenarioDefinition('train-launch-pm').tasks.filter((task) => task.trainId).map((task) => task.trainId)
    .filter((trainId, index, all) => all.indexOf(trainId) === index).join(','), '353,356,360')
}

assert.equal(getTrainingScenarioDefinition('train-withdrawal').tasks.length, 15 + 11 * 3 + 1, '15 steps for the first train, 11 for each other, review')
assert.equal(
  getTrainingScenarioDefinition('train-launch').armNotice,
  'AM peak from 07:00:00. Launch 313, 316, 319 from RT1 manually, in timetable order, each to SKG NB ahead of the next through train.',
)
assert.equal(
  getTrainingScenarioDefinition('train-withdrawal').armNotice,
  'AM peak from 09:00:00. Withdraw 336, 338, 341, 343 from PGC NB manually to the depot, in timetable order, each before the next train arrives at PGC NB.',
)

function refuse(session: OccSessionState, command: SessionCommand) {
  const result = run(session, trainee, command)

  assert.equal(result.accepted, false, `${command.type} refused`)
  return result.session
}

// One train's 13 steps, from RT1 to SKG NB, the
// departure at lesson time `seconds`. With `wrong`, three wrong choices on
// the way (each alerts and is refused).
function launchTrain(session: OccSessionState, trainId: string, seconds: number, { wrong = false } = {}) {
  const scheduleNumber = getLaunchLessonTrain(session, trainId)!.scheduleNumber

  session = apply(session, trainee, { trainId, type: 'SELECT_TRAIN', view: 'timetable' }) // 1
  assert.equal(isDone(session, `launch-arrived-rt1-${trainId}`), true, 'step 2: at RT1')
  session = apply(session, trainee, { page: 'information', trainId, type: 'SELECT_TRAIN', view: 'inspector' }) // 3
  if (wrong) session = refuse(session, { command: 'MAINLINE OFF SERVICE', trainId, type: 'TRAIN_READINESS' })
  session = apply(session, trainee, { command: 'MAINLINE SERVICE', trainId, type: 'TRAIN_READINESS' }) // 4
  if (wrong) session = refuse(session, { scheduleNumber: '9999', trainId, trainNumber: trainId, type: 'PTI_INITIALISATION' })
  session = apply(session, trainee, { scheduleNumber, trainId, trainNumber: trainId, type: 'PTI_INITIALISATION' }) // PTI

  // Every train: SKG Manual, UNFLEET and UNSET R613_617 (the system gave them back after the train before).
  session = apply(session, trainee, { mode: 'OCCM', panelCode: 'SKG', type: 'SET_ROUTE_MODE' }) // 5
  session = apply(session, trainee, { fleet: false, routeLabel: 'Route R613_617', signalLabel: 'S613', type: 'SIGNAL_ROUTE_FLEET' }) // 6
  session = apply(session, trainee, { routeLabel: 'Route R613_617', set: false, signalLabel: 'S613', type: 'SIGNAL_ROUTE' }) // 7
  assert.equal(isDone(session, `launch-routing-skg-${trainId}`), true)
  assert.equal(isDone(session, `launch-unfleet-r613-${trainId}`), true)
  assert.equal(isDone(session, `launch-unset-r613-${trainId}`), true)

  session = apply(session, trainee, { routeLabel: 'Route R655_617', set: true, signalLabel: 'S655', type: 'SIGNAL_ROUTE' })
  if (wrong) session = refuse(session, { direction: 'right', platformSiding: 'SKGS', station: 'SKG', trainId, type: 'ARRIVAL_DESTINATION' })
  session = apply(session, trainee, { direction: 'right', platformSiding: 'SKGN', station: 'SKG', trainId, type: 'ARRIVAL_DESTINATION' })
  assert.equal(isDone(session, `launch-issue-times-${trainId}`), false, 'Arrival alone is not the step')
  const now = atLessonTime(session, seconds)
  const departure = depart(session, trainee, trainId, now)

  assert.equal(departure.accepted, true, departure.reason)
  session = departure.session
  assert.equal(isDone(session, `launch-issue-times-${trainId}`), true)
  assert.equal(isDone(session, `launch-action-needed-no-${trainId}`), true)

  // The server runs the move: the train leaves RT1, then stops at SKG NB.
  session = runMove(session, trainId, now, (current) => isDone(current, `launch-departs-rt1-${trainId}`)).session
  assert.ok(session.trains.find((train) => train.id === trainId)?.movement, 'departed RT1, still moving')
  session = runMove(session, trainId, now).session
  assert.equal(session.trains.find((train) => train.id === trainId)?.occupancySegmentId, RT1_S655_TO_SKG_LAUNCH_ROUTE_STEPS.at(-1)!.segmentId)
  assert.equal(isDone(session, `launch-route-normalised-${trainId}`), true, 'stopped at SKG NB')

  // The last train in ends the lesson (a Pass): nothing is handed over.
  if (session.scenarioMode !== 'RUNNING') {
    return session
  }

  // Handed over: the Line Map's timetable traffic moves it on, which frees
  // SKG NB for the next train.
  return apply(session, trainee, { patch: skgHandoverPatch(session, trainId), type: 'SIM_UPDATE' })
}

// Manual train launch – AM peak: 313, 316, 319 each in at SKG NB in time: the
// lesson ends by itself with a PASS when 319 has stopped.
{
  let session = load('TRAIN_LAUNCH', 'AM peak')

  assert.equal(session.activeScenario.id, 'train-launch')
  assert.deepEqual(done(session), [])
  session = tickTo(session, hms(7, 1))
  session = launchTrain(session, '313', hms(7, 1, 30))
  assert.equal(session.activeScenario.targetTrainId, '316', 'the coach and console move on to 316')

  // After 313 stopped at SKG NB the system gave SKG back to Auto and set and
  // fleeted R613_617 (the trainer saw a notice).
  assert.equal(session.routeControlModes?.SKG, 'OCCA')
  assert.equal(session.routeFleetStatuses?.['Route R613_617'], 'Fleet')
  assert.ok(session.runLedger.lessonStops?.['313'] !== undefined)
  assert.equal(session.trainerPopups?.at(-1)?.text, 'SKG back in Auto, S613–S617 set. (In real operation the controller does this.)')
  assert.equal(session.scenarioMode, 'RUNNING')

  session = tickTo(session, hms(7, 4, 46))
  session = launchTrain(session, '316', hms(7, 5))
  session = tickTo(session, hms(7, 8, 32))
  session = launchTrain(session, '319', hms(7, 9))
  // 319 stopped in time: the lesson passed by itself, no Complete needed.
  assert.equal(session.scenarioMode, 'COMPLETE')
  assert.equal(session.runLedger.outcome?.result, 'PASS')
  assert.equal(session.runLedger.outcome?.text, undefined, 'no minus points')
  const score = scoreTrainingScenario(session)

  assert.equal(score.completedTasks, 40)
  assert.equal(score.result, 'PASS')
  assert.equal(session.assessmentMetrics.result, 'PASS')
}

// Launch: a step a trainer cannot tick, and steps on the wrong train or route do not count.
{
  let session = tickTo(load('TRAIN_LAUNCH', 'AM peak'), hms(7, 1))

  assert.equal(run(session, trainer, { label: 'x', taskId: 'launch-routing-skg-313', type: 'CONFIRM_TASK' }).accepted, false)
  session = apply(session, trainee, { mode: 'OCCM', panelCode: 'PGL', type: 'SET_ROUTE_MODE' })
  assert.equal(isDone(session, 'launch-routing-skg-313'), false, 'routing mode at another station')
  assert.equal(run(session, trainee, { mode: 'OCCM', panelCode: 'XYZ', type: 'SET_ROUTE_MODE' }).accepted, false)
  session = apply(session, trainee, { command: 'MAINLINE SERVICE', trainId: '317', type: 'TRAIN_READINESS' })
  // A wrong readiness choice on the launch train is refused (wrong-choice alert).
  assert.equal(run(session, trainee, { command: 'MAINLINE OFF SERVICE', trainId: '313', type: 'TRAIN_READINESS' }).accepted, false)
  session = apply(session, trainee, { fleet: false, routeLabel: 'Route R608_600', signalLabel: 'S608', type: 'SIGNAL_ROUTE_FLEET' })
  assert.equal(isDone(session, 'launch-readiness-mainline-313'), false)
  assert.equal(isDone(session, 'launch-unfleet-r613-313'), false)
}

// Train Withdrawal – Manually, steps 1-15, as one run from PGC NB to the depot.
function startWithdrawal() {
  let session = load('TRAIN_WITHDRAWAL', 'AM peak')

  assert.equal(
    session.scenarioNotice.text,
    'AM peak from 09:00:00. Withdraw 336, 338, 341, 343 from PGC NB manually to the depot, in timetable order, each before the next train arrives at PGC NB.',
  )
  // 336 arrives at PGC NB at its timetable arrival, 09:00:01. Step 1 is an
  // observe step: the train is at PGC NB.
  session = tickTo(session, hms(9, 0, 1))
  assert.deepEqual(done(session), ['withdrawal-arrived-pgc-336'])

  session = apply(session, trainee, { command: 'MAINLINE OFF SERVICE', trainId: '336', type: 'TRAIN_READINESS' }) // 2
  assert.equal(isDone(session, 'withdrawal-doors-closed-336'), true, 'step 3 completes by itself')

  // Step 5's CSO message waits for step 4.
  assert.equal(getPendingTrainingScenarioMessage(session), undefined)
  assert.equal(run(session, trainee, { messageId: 'withdrawal-cso-train-clear-336', type: 'SCENARIO_MESSAGE_ACK' }).accepted, false)
  // Granting ITAMA before it is removed is not step 12.
  session = apply(session, trainee, { step: 'authorised', trainId: '336', type: 'ITAMA_CONFIRM' })
  assert.equal(isDone(session, 'withdrawal-grant-itama-336'), false)

  session = apply(session, trainee, { step: 'not-authorised-preparation', trainId: '336', type: 'ITAMA_CONFIRM' })
  session = apply(session, trainee, { step: 'not-authorised', trainId: '336', type: 'ITAMA_CONFIRM' }) // 4
  assert.equal(isDone(session, 'withdrawal-remove-itama-336'), true)

  const message = getPendingTrainingScenarioMessage(session)

  assert.deepEqual(message, {
    from: 'CSO',
    id: 'withdrawal-cso-train-clear-336',
    text: 'CSO onboard declared train clear completed, and the train is ready to be sent back to Depot.',
    trainId: '336',
  })
  session = apply(session, trainee, { messageId: message!.id, type: 'SCENARIO_MESSAGE_ACK' }) // 5
  assert.equal(isDone(session, 'withdrawal-cso-train-clear-336'), true)
  assert.equal(getPendingTrainingScenarioMessage(session), undefined, 'the message closes')
  assert.ok(session.evidenceLog.some((row) => row.action === 'CSO message acknowledged' && row.result === 'accepted' && row.actor === 'Alex Tan'))
  assert.equal(run(session, trainee, { messageId: message!.id, type: 'SCENARIO_MESSAGE_ACK' }).accepted, false)

  session = apply(session, trainee, { mode: 'OCCM', panelCode: 'PGC', type: 'SET_ROUTE_MODE' }) // 6
  session = apply(session, trainee, { routeLabel: 'Route R1104_704', set: true, signalLabel: 'S1104', type: 'SIGNAL_ROUTE' }) // 7
  session = apply(session, trainee, { mode: 'OCCM', panelCode: 'SKG', type: 'SET_ROUTE_MODE' }) // 8
  session = apply(session, trainee, { fleet: false, routeLabel: 'Route R608_600', signalLabel: 'S608', type: 'SIGNAL_ROUTE_FLEET' }) // 9
  session = apply(session, trainee, { routeLabel: 'Route R608_600', set: false, signalLabel: 'S608', type: 'SIGNAL_ROUTE' }) // 10
  session = apply(session, trainee, { routeLabel: 'Route R608_803', set: true, signalLabel: 'S608', type: 'SIGNAL_ROUTE' }) // 11

  // Times issued before ITAMA is granted are not step 13: the server refuses
  // the departure, and it is in the record of refused actions.
  session = apply(session, trainee, { direction: 'left', platformSiding: 'RT2D', station: 'NED', trainId: '336', type: 'ARRIVAL_DESTINATION' })
  const early = run(session, trainee, { trainId: '336', type: 'TRAIN_DEPARTURE' })

  assert.equal(early.accepted, false)
  assert.equal(early.reason, 'Train 336 departure rejected. Train ITAMA status must be Granted before movement.')
  assert.equal(early.session.runLedger.refusals.length, session.runLedger.refusals.length + 1, 'kept in the record')
  session = early.session
  assert.equal(isDone(session, 'withdrawal-issue-times-336'), false)

  session = apply(session, trainee, { step: 'authorised-preparation', trainId: '336', type: 'ITAMA_CONFIRM' })
  session = apply(session, trainee, { step: 'authorised', trainId: '336', type: 'ITAMA_CONFIRM' }) // 12
  assert.equal(isDone(session, 'withdrawal-grant-itama-336'), true)
  assert.equal(isDone(session, 'withdrawal-issue-times-336'), false)

  return session
}

// The first train's 15 steps are done (the four-train PASS is in
// withdrawalLesson.test.ts).
function finishWithdrawal(session: OccSessionState) {
  const steps = scoreTrainingScenario(session).taskResults.filter((task) => task.trainId === '336')

  assert.equal(steps.length, 15)
  assert.deepEqual(steps.filter((task) => !task.complete).map((task) => task.id), [])
}

// One NED / RT2D pair after the grant is step 13; a SKG / SKGS arrival (the old
// two-leg path) now alerts. Step 15 is done the moment the train departs PGC
// NB for the depot (Haziq, 11 Dec).
{
  let session = startWithdrawal()

  assert.equal(run(session, trainee, { direction: 'left', platformSiding: 'SKGS', station: 'SKG', trainId: '336', type: 'ARRIVAL_DESTINATION' }).accepted, false)
  session = apply(session, trainee, { direction: 'left', platformSiding: 'RT2D', station: 'NED', trainId: '336', type: 'ARRIVAL_DESTINATION' })
  const now = atLessonTime(session, hms(9, 1))
  const departure = depart(session, trainee, '336', now) // 13

  assert.equal(departure.accepted, true, departure.reason)
  session = departure.session
  assert.equal(isDone(session, 'withdrawal-issue-times-336'), true)
  assert.equal(isDone(session, 'withdrawal-action-needed-no-336'), true, 'step 14 completes by itself')
  // 15: it moves off PGC NB at once (the crossover is free).
  assert.equal(session.trains.find((train) => train.id === '336')?.isMoving, true)
  assert.equal(isDone(session, 'withdrawal-departs-depot-336'), true, 'departed PGC NB')

  finishWithdrawal(session)
}

// Withdrawal step 1 needs the train stopped at PGC NB, not anywhere on the line.
{
  const started = load('TRAIN_WITHDRAWAL', 'AM peak')
  const pgl = platformData.find((platform) => platform.code === 'PGL')!
  const pgc = platformData.find((platform) => platform.code === 'PGC')!
  // The lesson train, wherever it is: the observe step checks only where it is.
  const at = (x: number, isMoving: boolean) => applyTrainingScenarioProcedure({
    ...started,
    trains: started.trains.map((train) => (train.id === '336' ? { ...train, isMoving, lineMapVisible: true, x, y: TRAIN_MARKER_UPPER_ROUTE_Y } : train)),
  })

  assert.equal(isDone(at(pgl.x, false), 'withdrawal-arrived-pgc-336'), false, 'at PGL')
  assert.equal(isDone(at(pgc.x, true), 'withdrawal-arrived-pgc-336'), false, 'still moving')
  assert.equal(isDone(at(pgc.x, false), 'withdrawal-arrived-pgc-336'), true, 'stopped at PGC NB')
}

// The movement work's simulator events complete the same observe steps:
// SALOON_DOORS_CLOSED (Withdrawal 3) and ROUTE_NORMALISED /
// TRAIN_STOPPED_AT_PLATFORM (Launch 13); the server's move completes
// Withdrawal 15 as the train departs PGC NB.
{
  const simEvent = (event: Record<string, string>) => event as unknown as TrainingScenarioRuntimeEvent
  let withdrawal = startWithdrawal()

  // Step 2 done on a train whose saloon doors are open: step 3 waits for them to close.
  const loaded = tickTo(load('TRAIN_WITHDRAWAL', 'AM peak'), hms(9, 0, 1))
  const readiness = completeTrainingScenarioDefinitionTask(
    loaded,
    'withdrawal-readiness-off-service-336',
    'Line Map Train Control',
    { allowRuntimeOnly: true },
  )
  assert.equal(readiness.allowed, true)
  const openDoors = {
    ...readiness.next,
    trains: readiness.next.trains.map((train) => (train.id === '336' ? { ...train, saloonDoorsOpenAt: 'rail-1109' } : train)),
  }
  const closeDoors = (closeAt: number) => ({
    ...openDoors,
    trains: openDoors.trains.map((train) => (train.id === '336' ? { ...train, saloonDoorsCloseAt: closeAt } : train)),
  })

  assert.equal(isDone(applyTrainingScenarioProcedure(openDoors), 'withdrawal-doors-closed-336'), false, 'doors still open')
  assert.equal(isDone(applyTrainingScenarioProcedure(closeDoors(hms(9, 0, 3))), 'withdrawal-doors-closed-336'), true, 'doors commanded closed')
  assert.equal(
    isDone(applyTrainingScenarioRuntimeEvent(openDoors, simEvent({ source: 'Monitor 02 Line Map', trainId: '336', type: 'SALOON_DOORS_CLOSED' })).next, 'withdrawal-doors-closed-336'),
    true,
    'door-close event',
  )

  withdrawal = apply(withdrawal, trainee, { direction: 'left', platformSiding: 'RT2D', station: 'NED', trainId: '336', type: 'ARRIVAL_DESTINATION' })
  withdrawal = apply(withdrawal, trainee, { trainId: '336', type: 'TRAIN_DEPARTURE' })
  assert.equal(isDone(withdrawal, 'withdrawal-departs-depot-336'), true, 'moved off PGC NB at once: the platform crossover was free')

  let launch = tickTo(load('TRAIN_LAUNCH', 'AM peak'), hms(7, 1))
  launch = apply(launch, trainee, { command: 'MAINLINE SERVICE', trainId: '313', type: 'TRAIN_READINESS' })
  launch = apply(launch, trainee, { routeLabel: 'Route R655_617', set: true, signalLabel: 'S655', type: 'SIGNAL_ROUTE' })
  launch = apply(launch, trainee, { direction: 'right', platformSiding: 'SKGN', station: 'SKG', trainId: '313', type: 'ARRIVAL_DESTINATION' })
  const departAt = atLessonTime(launch, hms(7, 1, 30))

  launch = depart(launch, trainee, '313', departAt).session
  launch = runMove(launch, '313', departAt, (current) => isDone(current, 'launch-departs-rt1-313')).session
  assert.equal(isDone(launch, 'launch-route-normalised-313'), false, 'still on its way')

  const otherPlatform = applyTrainingScenarioRuntimeEvent(launch, simEvent({ platform: 'PGL NB', routeLabel: 'x', source: 'Monitor 02 Line Map', trainId: '313', type: 'TRAIN_STOPPED_AT_PLATFORM' })).next
  assert.equal(isDone(otherPlatform, 'launch-route-normalised-313'), false)
  const normalised = applyTrainingScenarioRuntimeEvent(launch, simEvent({ routeLabel: 'Route R655_617', source: 'Monitor 02 Line Map', trainId: '313', type: 'ROUTE_NORMALISED' })).next
  assert.equal(isDone(normalised, 'launch-route-normalised-313'), true)
  const stopped = applyTrainingScenarioRuntimeEvent(launch, simEvent({ platform: 'SKG NB', routeLabel: 'Route R655_617', source: 'Monitor 02 Line Map', trainId: '313', type: 'TRAIN_STOPPED_AT_PLATFORM' })).next
  assert.equal(isDone(stopped, 'launch-route-normalised-313'), true)
}

// Other scenarios have no procedure steps and no CSO message.
{
  const session = load('DOOR_FAULT', 'Door fault')

  assert.equal(getTrainingScenarioDefinition(session.activeScenario.id).tasks.some((task) => task.procedure), false)
  assert.equal(getPendingTrainingScenarioMessage(session), undefined)
  assert.equal(run(session, trainee, { messageId: 'withdrawal-cso-train-clear', type: 'SCENARIO_MESSAGE_ACK' }).accepted, false)
}

// No points: every refused trainee action is kept in the run's record, the
// result is Pass or Fail only, and the trainer's Complete with steps open
// ends the run Stopped.
{
  let session = tickTo(load('TRAIN_LAUNCH', 'AM peak'), hms(7, 1))

  session = launchTrain(session, '313', hms(7, 1, 30), { wrong: true })
  session = tickTo(session, hms(7, 4, 46))
  session = launchTrain(session, '316', hms(7, 5))
  session = tickTo(session, hms(7, 8, 32))
  session = launchTrain(session, '319', hms(7, 9))

  const launchScore = scoreTrainingScenario(session)

  assert.equal(session.runLedger.refusals.length, 3, 'three wrong choices kept in the record')
  assert.equal(launchScore.result, 'PASS')
  assert.equal('score' in launchScore, false, 'no score')
  assert.equal('score' in session.assessmentMetrics, false)
  assert.equal(session.assessmentMetrics.result, 'PASS')

  // Door Fault: acknowledging the alarm before selecting the train is refused
  // (out of order), and kept in the record.
  let doorFault = load('DOOR_FAULT', 'Door fault')
  const faultTrainId = doorFault.activeScenario.targetTrainId!
  const alarm = doorFault.alarmSummaryRows.find((row) => row.scenarioAlarm)!

  assert.equal(run(doorFault, trainee, { rowKeys: [getAlarmRowKey(alarm)], type: 'ACK_ALARMS' }).session.evidenceLog[0].result, 'rejected')
  doorFault = apply(doorFault, trainee, { trainId: faultTrainId, type: 'SELECT_TRAIN', view: 'menu' })

  const outOfOrder = run(doorFault, trainee, { command: 'DISPATCH', trainId: faultTrainId, type: 'SCADA_TRAIN_COMMAND' })

  assert.equal(outOfOrder.accepted, false, 'dispatch before acknowledging refused')
  assert.equal(outOfOrder.reason, 'Acknowledge the door fault before dispatch.')
  assert.equal(outOfOrder.session.runLedger.refusals.length, 1)

  // The trainer's Complete with steps open is not the trainee's mistake; the
  // run ends Stopped.
  const ended = run(outOfOrder.session, trainer, { state: 'COMPLETE', type: 'SET_SCENARIO_STATE' }).session

  assert.equal(ended.runLedger.refusals.length, 1)
  assert.equal(scoreTrainingScenario(ended).result, 'STOPPED')
}

setWrongCommandChecksForTests(true)

setLessonStartTrafficForTests(true)
