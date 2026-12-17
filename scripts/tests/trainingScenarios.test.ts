import assert from 'node:assert/strict'
import { createInitialSession } from '../../src/sessionState'
import {
  applyTrainingScenarioRuntimeEvent,
  applyTrainingScenarioWorkflowAction,
  completeTrainingScenarioDefinitionTask,
  createTrainingScenarioStartSession,
  getTrainingScenarioCompletionBlockers,
  getTrainingScenarioDefinition,
  getTrainingScenarioTrainActionDetail,
  resetTrainingScenarioRuntime,
  scoreTrainingScenario,
} from '../../src/trainingScenarios'
import { RT1_S655_TO_SKG_LAUNCH_ROUTE_STEPS } from '../../src/screens/line-map/trainMovementRoutes'
import type { OccSessionState } from '../../src/types'
import type { TrainingScenarioRuntimeEvent } from '../../src/training-scenarios/types'
import { applySessionCommand } from '../../src/session-commands/applySessionCommand'
import { markRunLedgerStep } from '../../src/training-scenarios/runLedger'
import { completeRun, finish, hms, startRun, tickTo } from './support/lesson'

// A live event, finished as the server finishes a change (ledger and stamps).
function liveEvent(session: OccSessionState, event: Parameters<typeof applyTrainingScenarioRuntimeEvent>[1]) {
  return finish(session, applyTrainingScenarioRuntimeEvent(session, event).next)
}

{
  // The AM launch lesson with 313 at RT1.
  const loaded = applySessionCommand(createInitialSession(), {
    duration: '15:00',
    incident: 'AM peak',
    kind: 'TRAIN_LAUNCH',
    timetableName: 'NEL_OTES_Weekday_03',
    trainingMode: 'PRACTICE',
    type: 'LOAD_SCENARIO',
  }, { actor: { name: 'Trainer', role: 'trainer' } }).session
  const launch = tickTo(startRun(loaded), hms(7, 1))

  assert.equal(
    getTrainingScenarioTrainActionDetail(launch, '313', 'Train 313 timetable row selected'),
    'Train 313 timetable row selected for Manual train launch – AM peak.',
  )
  assert.equal(
    getTrainingScenarioTrainActionDetail(launch, '309', 'Train 309 timetable row selected'),
    'Train 309 timetable row selected. Active scenario target remains Train 313.',
  )
  assert.equal(
    getTrainingScenarioTrainActionDetail(createInitialSession(), '301', 'Train 301 timetable row selected'),
    'Train 301 timetable row selected.',
  )
}

{
  // The AM withdrawal lesson with 336 at PGC NB. Selecting another train does
  // not change the lesson's train; a trainer cannot tick a procedure step; and
  // runtime events alone complete no trainee step.
  const loaded = applySessionCommand(createInitialSession(), {
    duration: '20:00',
    incident: 'AM peak',
    kind: 'TRAIN_WITHDRAWAL',
    timetableName: 'NEL_OTES_Weekday_03',
    trainingMode: 'PRACTICE',
    type: 'LOAD_SCENARIO',
  }, { actor: { name: 'Trainer', role: 'trainer' } }).session
  const withdrawal = tickTo(startRun(loaded), hms(9, 0, 1))
  const otherTrain = applyTrainingScenarioRuntimeEvent(withdrawal, { source: 'Monitor 02 Line Map', trainId: '342', type: 'TRAIN_SELECTED' })
  const ticked = completeTrainingScenarioDefinitionTask(withdrawal, 'withdrawal-set-r608-803-336', 'IOS Scenario Runtime')
  const events = ([
    { routeLabel: 'Route R608_803', source: 'Monitor 02 Line Map', trainId: '336', type: 'ROUTE_SET' },
    { platformSiding: 'RT2D', source: 'Line Map Train Control', station: 'NED', trainId: '336', type: 'ARRIVAL_DESTINATION_SET' },
    { routeLabel: 'Route R608_803', source: 'Line Map Train Control', trainId: '336', type: 'DEPARTURE_TIME_CONFIRMED' },
    { routeLabel: 'Route R608_803', source: 'Monitor 02 Line Map', trainId: '336', type: 'DEPOT_ENDPOINT_REACHED' },
  ] as TrainingScenarioRuntimeEvent[]).reduce((session, event) => applyTrainingScenarioRuntimeEvent(session, event).next, withdrawal)
  const done = (session: OccSessionState) => scoreTrainingScenario(session).taskResults.filter((task) => task.complete).map((task) => task.id)

  assert.equal(withdrawal.activeScenario.targetTrainId, '336')
  assert.equal(otherTrain.next.activeScenario.targetTrainId, '336')
  assert.equal(
    getTrainingScenarioTrainActionDetail(withdrawal, '342', 'Train 342 timetable row selected'),
    'Train 342 timetable row selected. Active scenario target remains Train 336.',
  )
  assert.equal(ticked.allowed, false)
  assert.equal(ticked.next.scenarioNotice.tone, 'warning')
  assert.deepEqual(done(ticked.next), ['withdrawal-arrived-pgc-336'])
  assert.deepEqual(done(events), ['withdrawal-arrived-pgc-336'], 'the observe step only')
}

{
  const current = createTrainingScenarioStartSession(createInitialSession(), 'TRAIN_WITHDRAWAL')
  const selected = applyTrainingScenarioRuntimeEvent(current, {
    source: 'Monitor 02 Line Map',
    trainId: '312',
    type: 'TRAIN_SELECTED',
  })

  assert.equal(selected.allowed, false)
  assert.equal(selected.next.activeScenario.targetTrainId, undefined)
  assert.equal(selected.next.scenarioNotice.tone, 'warning')
}

{
  const current = createTrainingScenarioStartSession(createInitialSession(), 'TRAIN_WITHDRAWAL')
  const confirmed = completeTrainingScenarioDefinitionTask(
    current,
    'select-withdrawal-train',
    'IOS Scenario Runtime',
  )

  assert.equal(confirmed.allowed, false)
  assert.equal(confirmed.next.scenarioTasks.selectTrain, false)
  assert.equal(confirmed.next.scenarioNotice.tone, 'warning')
}

{
  const definition = getTrainingScenarioDefinition('train-withdrawal')

  assert.equal(definition.kind, 'TRAIN_WITHDRAWAL')
  assert.equal(definition.tasks.some((task) => task.id === 'withdrawal-issue-times-336'), true)
}

{
  const score = scoreTrainingScenario(createInitialSession())

  assert.equal(score.totalTasks, 0)
  assert.deepEqual(score.taskResults, [])
}

{
  let session = createTrainingScenarioStartSession(createInitialSession(), 'DOOR_FAULT')

  // Arming raises the door fault alarm and holds the faulted train.
  assert.equal(session.alarmSummaryRows[0].description, 'Train 317 Car 3: Saloon Door Failure in Open/Close')
  assert.equal(session.alarmSummaryRows[0].tone, 'red')
  assert.equal(session.trains.find((train) => train.id === '317')?.doorFailureState, 'FAULT_ALARM')
  assert.equal(session.trains.find((train) => train.id === '317')?.status, 'HOLD')

  session = liveEvent(session, {
    source: 'Monitor 02 Line Map',
    trainId: '317',
    type: 'TRAIN_SELECTED',
  })
  session = liveEvent(session, {
    source: 'Monitor 01 Alarms',
    trainId: '317',
    type: 'ALARM_ACKNOWLEDGED',
  })
  session = liveEvent(session, {
    commandLabel: 'Confirm Closed/Locked',
    source: 'Monitor 02 Line Map',
    summaryStatus: 'CLOSED/LOCKED',
    trainId: '317',
    type: 'DOOR_COMMAND_CONFIRMED',
  })
  session = liveEvent(session, {
    routeLabel: 'Line Map route command',
    source: 'Monitor 02 Line Map',
    trainId: '317',
    type: 'ROUTE_SET',
  })
  session = liveEvent(session, {
    commandLabel: 'Authorize Movement',
    source: 'Monitor 02 Line Map',
    summaryStatus: 'AUTHORIZED',
    trainId: '317',
    type: 'DOOR_COMMAND_CONFIRMED',
  })
  session = completeRun(session)

  const score = scoreTrainingScenario(session)

  assert.equal(session.scenarioTasks.selectTrain, true)
  assert.equal(session.scenarioTasks.ackAlarm, true)
  assert.equal(session.scenarioTasks.setRoute, true)
  assert.equal(session.scenarioTasks.dispatchTrain, true)
  assert.equal(session.scenarioTasks.completeScenario, true)
  assert.equal(score.taskResults.find((task) => task.id === 'apply-door-procedure')?.complete, true)
  assert.equal(score.taskResults.find((task) => task.id === 'route-after-door-fault')?.complete, true)
  assert.equal(score.result, 'PASS')
}

{
  const current = createTrainingScenarioStartSession(createInitialSession(), 'TRAIN_LAUNCH')
  const initialScore = scoreTrainingScenario(current)
  const scoreWithLooseEvidence = scoreTrainingScenario({
    ...current,
    evidenceLog: [
      {
        action: 'Route and departure note',
        detail: 'A route, launch, mainline service, timetable service, dispatch, and departure were mentioned before trainee action.',
        id: 'loose-launch-evidence',
        result: 'accepted',
        source: 'IOS Scenario Control',
        time: '00:00:00',
      },
    ],
  })
  assert.equal(initialScore.completedTasks, 0, 'no tasks should be complete upon starting train launch scenario')
  assert.equal(scoreWithLooseEvidence.completedTasks, 0, 'loose launch evidence should not complete launch tasks')
  for (const task of initialScore.taskResults) {
    assert.equal(task.complete, false, `task ${task.id} should not be complete upon starting train launch scenario`)
  }
}

{
  const current = createTrainingScenarioStartSession(createInitialSession(), 'DOOR_FAULT')
  const armedScore = scoreTrainingScenario(current)
  const rejectedAck = applyTrainingScenarioWorkflowAction(current, 'ACKNOWLEDGE_DOOR_FAULT')
  const injected = applyTrainingScenarioWorkflowAction(current, 'INJECT_DOOR_FAULT')
  const acknowledged = applyTrainingScenarioWorkflowAction(injected.next, 'ACKNOWLEDGE_DOOR_FAULT')
  const procedure = applyTrainingScenarioWorkflowAction(acknowledged.next, 'APPLY_DOOR_FAULT_PROCEDURE')
  const recovery = applyTrainingScenarioWorkflowAction(procedure.next, 'AUTHORISE_DOOR_FAULT_RECOVERY')
  const complete = applyTrainingScenarioWorkflowAction(recovery.next, 'COMPLETE_DOOR_FAULT_REVIEW')
  const train317 = complete.next.trains.find((train) => train.id === '317')
  // The review step does not end the run; the trainer's Complete does.
  const ended = completeRun(finish(current, complete.next))
  const score = scoreTrainingScenario(ended)

  assert.equal(armedScore.taskResults.find((task) => task.id === 'apply-door-procedure')?.complete, false)
  assert.equal(rejectedAck.allowed, false)
  assert.equal(rejectedAck.next.scenarioNotice.tone, 'warning')
  assert.equal(injected.allowed, true)
  assert.equal(injected.next.scenarioTasks.selectTrain, true)
  assert.equal(injected.next.trains.find((train) => train.id === '317')?.doorFailureState, 'FAULT_ALARM')
  assert.equal(injected.next.trains.find((train) => train.id === '317')?.status, 'HOLD')
  assert.equal(injected.next.alarmSummaryRows[0].tone, 'red')
  assert.equal(acknowledged.allowed, true)
  assert.equal(acknowledged.next.scenarioTasks.ackAlarm, true)
  assert.equal(procedure.allowed, true)
  assert.equal(procedure.next.trains.find((train) => train.id === '317')?.doorFailureState, 'CLOSED_LOCKED_CONFIRMED')
  assert.equal(recovery.allowed, true)
  assert.equal(recovery.next.scenarioTasks.setRoute, true)
  assert.equal(recovery.next.scenarioTasks.dispatchTrain, true)
  assert.equal(recovery.next.trains.find((train) => train.id === '317')?.doorFailureState, 'AUTHORIZED_TO_MOVE')
  assert.equal(complete.allowed, true)
  assert.equal(complete.next.scenarioTasks.completeScenario, true)
  assert.equal(complete.next.scenarioMode, 'RUNNING')
  assert.equal(ended.scenarioMode, 'COMPLETE')
  assert.equal(train317?.doorFailureState, 'AUTHORIZED_TO_MOVE')
  assert.equal(train317?.status, 'WAIT')
  assert.equal(train317?.isMoving, false)
  assert.equal(score.taskResults.find((task) => task.id === 'apply-door-procedure')?.complete, true)
  assert.equal(score.taskResults.find((task) => task.id === 'review-door-fault-outcome')?.complete, true)
  assert.equal(score.result, 'PASS')
}

{
  const current = createTrainingScenarioStartSession(createInitialSession(), 'TRAIN_LAUNCH')
  const mismatch = applyTrainingScenarioWorkflowAction(current, 'INJECT_DOOR_FAULT')

  assert.equal(mismatch.allowed, false)
  assert.equal(mismatch.next.scenarioNotice.tone, 'warning')
}

{
  const current = createTrainingScenarioStartSession(createInitialSession(), 'TRAIN_LAUNCH')
  const reviewed = completeTrainingScenarioDefinitionTask(
    current,
    'review-launch-outcome',
    'IOS Scenario Runtime',
  )
  const score = scoreTrainingScenario(reviewed.next)

  assert.equal(reviewed.allowed, false)
  assert.equal(reviewed.next.scenarioTasks.completeScenario, false)
  assert.equal(reviewed.next.scenarioMode, 'RUNNING')
  assert.equal(reviewed.next.scenarioNotice.tone, 'warning')
  assert.equal(score.taskResults.some((task) => task.id === 'confirm-service-mode'), false)
  assert.equal(score.taskResults.find((task) => task.id === 'review-launch-outcome')?.complete, false)
  assert.deepEqual(
    getTrainingScenarioCompletionBlockers(current).map((task) => task.id),
    getTrainingScenarioDefinition('train-launch').tasks
      .filter((task) => task.id !== 'review-launch-outcome')
      .map((task) => task.id),
  )
}

{
  const current = createInitialSession()
  const staleSession = {
    ...current,
    eventRows: [
      {
        asset: 'EMU/312/TRN/OCC',
        level: 'S',
        message: 'Set arrival time destination NED RT2D',
        time: '05/11 11:00:00',
        tone: 'yellow' as const,
        value: 'ARRIVAL TIME',
      },
      {
        asset: 'EMU/312/TRN/OCC',
        level: 'S',
        message: 'Departure time confirmed',
        time: '05/11 11:00:20',
        tone: 'yellow' as const,
        value: 'DEPARTURE TIME',
      },
    ],
    scenarioTasks: {
      ...current.scenarioTasks,
      dispatchTrain: true,
      selectTrain: true,
      setRoute: true,
    },
  }
  const session = createTrainingScenarioStartSession(staleSession, 'TRAIN_WITHDRAWAL')

  const score = scoreTrainingScenario(session)
  const depotDestinationTask = score.taskResults.find((task) => task.id === 'withdrawal-issue-times-336')
  const departureTask = score.taskResults.find((task) => task.id === 'withdrawal-departs-depot-336')

  assert.equal(session.scenarioTasks.dispatchTrain, false)
  assert.equal(session.scenarioTasks.selectTrain, false)
  assert.equal(session.scenarioTasks.setRoute, false)
  assert.equal(depotDestinationTask?.complete, false)
  assert.equal(departureTask?.complete, false)
  assert.equal(score.completedTasks, 0)
}

{
  const current = createTrainingScenarioStartSession(createInitialSession(), 'TRAIN_WITHDRAWAL')
  const withLiveState = {
    ...current,
    lineMap: {
      ...current.lineMap,
      routeSegments: {
        ...current.lineMap.routeSegments,
        'rail-619': {
          segmentId: 'rail-619',
          status: 'DISPATCHED' as const,
          trainId: '342',
          updatedAt: 1,
        },
      },
    },
    trains: current.trains.map((train) => (
      train.id === '312'
        ? {
            ...train,
            doorFailureState: 'FAULT_ALARM' as const,
            itamaAuthorisedPreparationConfirmed: false,
            itamaGranted: false,
            itamaNotAuthorisedPreparationConfirmed: false,
            itamaStatus: 'NOT_GRANTED' as const,
            readinessMode: 'MAINLINE_OFF_SERVICE' as const,
          }
        : train
    )),
  }

  const reset = resetTrainingScenarioRuntime(withLiveState)
  const resetTrain = reset.trains.find((train) => train.id === '312')

  assert.equal(reset.activeScenario.id, 'idle')
  assert.equal(reset.scenarioMode, 'IDLE')
  assert.deepEqual(reset.scenarioTasks, createInitialSession().scenarioTasks)
  assert.equal(reset.evidenceLog.length, 0)
  assert.equal(reset.lineMap.routeSegments['rail-619'], undefined)
  assert.equal(resetTrain?.itamaAuthorisedPreparationConfirmed, false)
  assert.equal(resetTrain?.doorFailureState, undefined)
  assert.equal(resetTrain?.itamaGranted, true)
  assert.equal(resetTrain?.itamaNotAuthorisedPreparationConfirmed, false)
  assert.equal(resetTrain?.itamaStatus, 'GRANTED')
  assert.equal(resetTrain?.readinessMode, 'MAINLINE_SERVICE')
}

// The AM launch lesson, started, with 313 at RT1 at 07:01.
function amLessonWith313AtRt1() {
  const loaded = applySessionCommand(createInitialSession(), {
    duration: '15:00',
    incident: 'AM peak',
    kind: 'TRAIN_LAUNCH',
    timetableName: 'NEL_OTES_Weekday_03',
    trainingMode: 'PRACTICE',
    type: 'LOAD_SCENARIO',
  }, { actor: { name: 'Trainer', role: 'trainer' } }).session

  return tickTo(startRun(loaded), hms(7, 1))
}

{
  const current = amLessonWith313AtRt1()
  // Setting R655_617 for the launch train at the S655 signal.
  const prepared = applyTrainingScenarioRuntimeEvent(current, {
    routeLabel: 'Route R655_617',
    source: 'Monitor 02 Line Map',
    trainId: '313',
    type: 'ROUTE_SET',
  }).next
  const stagedTrain = prepared.trains.find((train) => train.id === '313')

  const reset = resetTrainingScenarioRuntime(prepared)
  const resetTrain = reset.trains.find((train) => train.id === '313')

  assert.equal(prepared.activeScenario.targetTrainId, '313')
  assert.equal(stagedTrain?.lineMapVisible, true)
  assert.equal(stagedTrain?.occupancySegmentId, RT1_S655_TO_SKG_LAUNCH_ROUTE_STEPS[1].segmentId)
  assert.equal(stagedTrain?.trainNumber, '0')
  assert.equal(prepared.lineMap.routeSegments['route-r655-617-command']?.status, 'SET')
  assert.equal(reset.activeScenario.id, 'idle')
  assert.equal(reset.activeScenario.targetTrainId, undefined)
  assert.equal(reset.selectedTrainId, '317')
  assert.equal(reset.timetableClock.mode, 'LIVE')
  assert.deepEqual(reset.scenarioTasks, createInitialSession().scenarioTasks)
  assert.equal(reset.lineMap.routeSegments['route-r655-617-command'], undefined)
  // Not handed over: 313 leaves the map with its roster numbers back.
  assert.equal(resetTrain?.lineMapVisible, false)
  assert.equal(resetTrain?.occupancySegmentId, undefined)
  assert.equal(resetTrain?.isMoving, false)
  assert.notEqual(resetTrain?.trainNumber, '0')
  assert.equal(resetTrain?.readinessMode, 'MAINLINE_SERVICE')
  assert.equal(resetTrain?.itamaStatus, 'GRANTED')
  assert.equal(resetTrain?.doorFailureState, undefined)
}

{
  // 313 handed over to the timetable at SKG NB: Stop leaves it running there.
  const current = amLessonWith313AtRt1()
  const handedOff = {
    ...current,
    lineMap: {
      ...current.lineMap,
      routeSegments: {
        ...current.lineMap.routeSegments,
        'rail-617': {
          segmentId: 'rail-617',
          status: 'DISPATCHED' as const,
          trainId: '313',
          updatedAt: 1,
        },
      },
    },
    trains: current.trains.map((train) => (
      train.id === '313'
        ? {
            ...train,
            isMoving: false,
            lineMapVisible: true,
            occupancySegmentId: 'rail-617',
            readinessMode: 'MAINLINE_SERVICE' as const,
            status: 'WAIT' as const,
            timetablePlayback: true,
          }
        : train
    )),
  }

  const reset = resetTrainingScenarioRuntime(handedOff)
  const resetTrain = reset.trains.find((train) => train.id === '313')

  assert.equal(reset.activeScenario.id, 'idle')
  assert.equal(reset.lineMap.routeSegments['rail-617'], undefined)
  assert.equal(resetTrain?.lineMapVisible, true)
  assert.equal(resetTrain?.occupancySegmentId, 'rail-617')
  assert.equal(resetTrain?.isMoving, false)
  assert.equal(resetTrain?.timetablePlayback, true)
}

{
  // Step 13 done but the playback flag not yet set: still handed over.
  const current = amLessonWith313AtRt1()
  // Step 13 is in the run's ledger.
  const stepped = markRunLedgerStep(current, 'launch-route-normalised-313')
  const handedOffWithStalePlaybackFlag = {
    ...stepped,
    trains: stepped.trains.map((train) => (
      train.id === '313'
        ? {
            ...train,
            isMoving: false,
            lineMapVisible: true,
            occupancySegmentId: 'rail-617',
            readinessMode: 'MAINLINE_SERVICE' as const,
            status: 'WAIT' as const,
            timetablePlayback: false,
          }
        : train
    )),
  }

  const reset = resetTrainingScenarioRuntime(handedOffWithStalePlaybackFlag)
  const resetTrain = reset.trains.find((train) => train.id === '313')

  assert.equal(reset.activeScenario.id, 'idle')
  assert.equal(resetTrain?.lineMapVisible, true)
  assert.equal(resetTrain?.occupancySegmentId, 'rail-617')
  assert.equal(resetTrain?.isMoving, false)
  assert.equal(resetTrain?.timetablePlayback, true)
}

{
  const withdrawal = createTrainingScenarioStartSession(createInitialSession(), 'TRAIN_WITHDRAWAL')
  const reset = resetTrainingScenarioRuntime(withdrawal)
  const launch = createTrainingScenarioStartSession(reset, 'TRAIN_LAUNCH')

  assert.equal(reset.scenarioMode, 'IDLE')
  assert.equal(reset.activeScenario.id, 'idle')
  assert.equal(launch.activeScenario.id, 'train-launch')
  assert.equal(launch.activeScenario.targetTrainId, undefined)
  assert.equal(launch.selectedTrainId, reset.selectedTrainId)
  assert.equal(launch.scenarioTasks.selectTrain, false)
}
