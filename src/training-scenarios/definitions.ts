import type {
  TrainingScenarioDefinition,
  TrainingScenarioProcedureStep,
  TrainingScenarioTaskDefinition,
  TrainingScenarioWorkflowAction,
  TrainingScenarioWorkflowDefinition,
} from './types'
import { formatLessonTime, launchLessons } from './launchLessonTrains'
import type { LaunchLesson } from './launchLessonTrains'
import { withdrawalLessons } from './withdrawalLessonTrains'
import type { WithdrawalLesson } from './withdrawalLessonTrains'

// Building blocks for the SOP-based fault scenarios (train door and PSD faults).
// Fault text uses {train}, {station} and {bound}, filled in from the location
// chosen when the scenario is armed (see faultLocation.ts).
const FAULT_TRAIN_ID = '317'

function selectFaultTrainTask(id: string): TrainingScenarioTaskDefinition {
  return { id, label: 'Select affected train', mappedTaskId: 'selectTrain', monitor: 'Monitor 02 Line Map', weight: 5 }
}

function acknowledgeFaultTask(id: string, label: string): TrainingScenarioTaskDefinition {
  return { critical: true, id, label, mappedTaskId: 'ackAlarm', monitor: 'Alarms', weight: 10 }
}

function callTask(
  id: string,
  label: string,
  commsMessageIds: readonly string[],
  options: { critical?: boolean; weight?: number } = {},
): TrainingScenarioTaskDefinition {
  return { commsMessageIds, critical: options.critical, id, label, monitor: 'Calls', weight: options.weight ?? 10 }
}

// critical: false where the SOP holds the train only "if required" / "when applicable".
function holdTrainTask(id: string, label = 'Apply platform hold on the train', critical = true): TrainingScenarioTaskDefinition {
  return { completesOnHold: true, critical, id, label, monitor: 'Line Map', runtimeOnly: true, weight: 10 }
}

function releaseTrainTask(id: string, label: string, critical = false): TrainingScenarioTaskDefinition {
  return { critical, id, label, mappedTaskId: 'dispatchTrain', monitor: 'Line Map', weight: 10 }
}

function reviewFaultTask(id: string): TrainingScenarioTaskDefinition {
  return { id, label: 'Review final incident state', mappedTaskId: 'completeScenario', monitor: 'IOS', weight: 5 }
}

// Train loop & shuttle service during a disruption (NEL/OPS/TRA/OP/DEG/14.001.46).
// One definition per service pattern in section 7; OCC's part is 7.3 and 7.5.
type DisruptionPattern = {
  buses: string
  id: string
  incident: string
  loops: string
  shuttle?: string
  terminals: string
}

function serviceDisruptionDefinition(pattern: DisruptionPattern): TrainingScenarioDefinition {
  const service = [pattern.loops, pattern.shuttle].filter(Boolean).join('; ')

  return {
    armNotice: `Service disruption: ${service}. Free regular & bridging bus ${pattern.buses}. Intermediate terminal ${pattern.terminals}. Implement as per SOP.`,
    defaultTargetTrainId: FAULT_TRAIN_ID,
    duration: '06:00',
    id: pattern.id,
    incident: pattern.incident,
    kind: 'SERVICE_DISRUPTION',
    noTargetTrain: true,
    objective: `Implement the ${pattern.incident.toLowerCase()} (${service}) with free regular & bridging bus ${pattern.buses}: broadcast it, inform the intermediate terminal station, record the disruption PA and send the disruption notice.`,
    target: service,
    title: pattern.incident,
    tasks: [
      callTask(`broadcast-${pattern.id}`, 'Radio broadcast the loop service and bridging buses to stations & trains', ['broadcast-loop-service'], { critical: true, weight: 20 }),
      callTask(`inform-terminal-${pattern.id}`, 'Inform the intermediate terminal station(s) via PABX or Tetra', ['station-loop-terminal'], { critical: true, weight: 15 }),
      callTask(`disruption-pa-${pattern.id}`, 'Prepare and record the disruption PA for stations and trains', ['coc-disruption-pa'], { critical: true, weight: 15 }),
      ...(pattern.shuttle
        ? [callTask(`shuttle-pa-${pattern.id}`, 'Prepare and record the PA for the shuttle train service', ['coc-shuttle-pa'], { critical: true, weight: 15 })]
        : []),
      callTask(`disruption-notice-${pattern.id}`, 'Disseminate the Train Disruption Notice to all stations', ['coc-disruption-notice'], { weight: 15 }),
      callTask(`train-local-pa-${pattern.id}`, 'Instruct CSOs to make local PA every 4 minutes', ['broadcast-train-local-pa'], { weight: 5 }),
      reviewFaultTask(`review-${pattern.id}`),
    ],
  }
}

// Building blocks for Train Launch and Train Withdrawal: one checklist step per
// step of the client's procedure document (procedure.ts completes them).
// Scoring: each trainee action step has the same weight; with the trainer's
// Review step they add up to 100. Observe steps (the simulator does them) and
// the step that gives the train (the withdrawal's timetable row) carry no weight.
const TRAIN_CONTROL = 'Line Map Train Control'

function actionTask(
  id: string,
  label: string,
  monitor: string,
  weight: number,
  procedure: TrainingScenarioProcedureStep,
  critical = false,
): TrainingScenarioTaskDefinition {
  return { ...(critical ? { critical } : {}), id, label, monitor, procedure, runtimeOnly: true, weight }
}

function observeTask(id: string, label: string, procedure: TrainingScenarioProcedureStep): TrainingScenarioTaskDefinition {
  return { id, label, monitor: 'Monitor 02 Line Map', procedure, runtimeOnly: true, weight: 0 }
}

function reviewTask(id: string, label: string, weight: number): TrainingScenarioTaskDefinition {
  return { id, label, mappedTaskId: 'completeScenario', monitor: 'IOS', weight }
}

// Train Launch steps 1-13 for one train (client document "OCC Sims Scenario
// 1&2"). Steps 5-7 (SKG routing, UNFLEET and UNSET R613_617) are done for
// every train (Haziq, 11 Dec): after each train stops at SKG NB the system sets
// and fleets R613_617 and puts SKG back to Auto (launchLesson.ts), so a later
// train's steps 5-7 wait for that give-back (afterPreviousGiveBack).
function launchTrainSteps(_firstTrain: boolean, weight: number): TrainingScenarioTaskDefinition[] {
  return [
    actionTask('launch-refer-timetable', 'Refer to the Train Service information from Train Timetable', 'Monitor 03 Timetable', weight, {
      on: { type: 'TIMETABLE_ROW_SELECTED' },
    }),
    observeTask('launch-arrived-rt1', 'Train arrived at RT1', { on: { type: 'AT_RT1' } }),
    actionTask('launch-open-inspector', 'Open train inspector panel to check status of train', 'Monitor 02 Line Map', weight, {
      on: { type: 'INSPECTOR_OPENED' },
    }),
    actionTask('launch-readiness-mainline', 'Change Train Readiness Mode to "Mainline service"', TRAIN_CONTROL, weight, {
      on: { mode: 'MAINLINE_SERVICE', type: 'READINESS_SET' },
    }),
    actionTask('launch-pti', 'Input Train Service & Schedule number according to Train Timetable via "PTI Initialisation"', TRAIN_CONTROL, weight, {
      on: { type: 'PTI_INITIALISED' },
    }),
    actionTask('launch-routing-skg', 'Set "Routing" mode at SKG from "Auto (OCCA)" to "Manual (OCCM)"', 'Monitor 02 Line Map', weight, {
      afterPreviousGiveBack: true,
      on: { mode: 'OCCM', station: 'SKG', type: 'ROUTING_MODE_SET' },
    }),
    actionTask('launch-unfleet-r613', 'UNFLEET route from Signal S613 (before SKG NB) to S617 (at SKG NB)', 'Monitor 02 Line Map', weight, {
      afterPreviousGiveBack: true,
      on: { routeLabel: 'Route R613_617', type: 'ROUTE_UNFLEETED' },
    }),
    actionTask('launch-unset-r613', 'UNSET route from Signal S613 (before SKG NB) to S617 (at SKG NB)', 'Monitor 02 Line Map', weight, {
      afterPreviousGiveBack: true,
      on: { routeLabel: 'Route R613_617', type: 'ROUTE_UNSET' },
    }),
    actionTask('launch-set-r655', 'Set route from Signal S655 (at RT1) to S617 (at SKG NB)', 'Monitor 02 Line Map', weight, {
      on: { routeLabel: 'Route R655_617', type: 'ROUTE_SET' },
    }, true),
    actionTask('launch-issue-times', 'Issue Arrival & Departure Time', TRAIN_CONTROL, weight, {
      on: { type: 'TIMES_ISSUED' },
    }, true),
    observeTask('launch-action-needed-no', 'Check Train information page, "Action Needed" from "YES" changed to "NO"', {
      after: 'launch-issue-times',
      on: { type: 'ACTION_NEEDED_CLEARED' },
    }),
    observeTask('launch-departs-rt1', 'Train departs from RT1 to SKG NB', {
      after: 'launch-issue-times',
      on: { type: 'DEPARTED' },
    }),
    observeTask('launch-route-normalised', 'Observe route from S655 to S617 normalised', {
      after: 'launch-departs-rt1',
      on: { type: 'STOPPED_AT_SKG_NB' },
    }),
  ]
}

// Train Withdrawal steps 1-15 for one train (client document "OCC Sims
// Scenario 1&2"). Steps 6, 8, 9 and 10 (routing at PGC and SKG, UNFLEET and
// UNSET R608_600) are done once, for the first train (Haziq, 11 Dec). The
// train counts as withdrawn the moment it departs PGC NB for the depot (step
// 15, Haziq, 11 Dec).
function withdrawalTrainSteps(firstTrain: boolean, weight: number): TrainingScenarioTaskDefinition[] {
  return [
    observeTask('withdrawal-arrived-pgc', 'Train arrived at PGC NB platform, doors opened', {
      on: { station: 'PGC', type: 'AT_PLATFORM_NB' },
    }),
    actionTask('withdrawal-readiness-off-service', 'Open train window and change the Train Readiness Mode to "Mainline Off Service"', TRAIN_CONTROL, weight, {
      on: { mode: 'MAINLINE_OFF_SERVICE', type: 'READINESS_SET' },
    }),
    observeTask('withdrawal-doors-closed', 'Observe train doors closed', {
      after: 'withdrawal-readiness-off-service',
      on: { type: 'DOORS_CLOSED' },
    }),
    actionTask('withdrawal-remove-itama', 'Remove the ITAMA', TRAIN_CONTROL, weight, {
      on: { status: 'NOT_GRANTED', type: 'ITAMA_SET' },
    }),
    actionTask('withdrawal-cso-train-clear', 'CSO onboard declared train clear completed: Acknowledge', 'Monitor 02 Line Map', weight, {
      after: 'withdrawal-remove-itama',
      on: {
        from: 'CSO',
        text: 'CSO onboard declared train clear completed, and the train is ready to be sent back to Depot.',
        type: 'MESSAGE_ACKNOWLEDGED',
      },
    }),
    ...(firstTrain
      ? [
          actionTask('withdrawal-routing-pgc', 'Set "Routing" mode at PGC from "Auto (OCCA)" to "Manual (OCCM)"', 'Monitor 02 Line Map', weight, {
            on: { mode: 'OCCM', station: 'PGC', type: 'ROUTING_MODE_SET' },
          }),
        ]
      : []),
    actionTask('withdrawal-set-r1104', 'Set route from Signal S1104 (PGC NB) to S704 (near PGL SB)', 'Monitor 02 Line Map', weight, {
      on: { routeLabel: 'Route R1104_704', type: 'ROUTE_SET' },
    }, true),
    ...(firstTrain
      ? [
          actionTask('withdrawal-routing-skg', 'Set "Routing" mode at SKG from "Auto (OCCA)" to "Manual (OCCM)"', 'Monitor 02 Line Map', weight, {
            on: { mode: 'OCCM', station: 'SKG', type: 'ROUTING_MODE_SET' },
          }),
          actionTask('withdrawal-unfleet-r608', 'UNFLEET route from Signal S608 (SKG SB) to S600 (BGK SB)', 'Monitor 02 Line Map', weight, {
            on: { routeLabel: 'Route R608_600', type: 'ROUTE_UNFLEETED' },
          }),
          actionTask('withdrawal-unset-r608', 'UNSET route from Signal S608 (SKG SB) to S600 (BGK SB)', 'Monitor 02 Line Map', weight, {
            on: { routeLabel: 'Route R608_600', type: 'ROUTE_UNSET' },
          }),
        ]
      : []),
    actionTask('withdrawal-set-r608-803', 'SET route from Signal S608 (SKG SB) to S803 (Depot)', 'Monitor 02 Line Map', weight, {
      on: { routeLabel: 'Route R608_803', type: 'ROUTE_SET' },
    }, true),
    actionTask('withdrawal-grant-itama', 'Grant the ITAMA', TRAIN_CONTROL, weight, {
      after: 'withdrawal-remove-itama',
      on: { status: 'GRANTED', type: 'ITAMA_SET' },
    }),
    actionTask('withdrawal-issue-times', 'Issue Arrival & Departure Time', TRAIN_CONTROL, weight, {
      after: 'withdrawal-grant-itama',
      on: { type: 'TIMES_ISSUED' },
    }, true),
    observeTask('withdrawal-action-needed-no', 'Check Train information page, "Action Needed" from "YES" changed to "NO"', {
      after: 'withdrawal-issue-times',
      on: { type: 'ACTION_NEEDED_CLEARED' },
    }),
    observeTask('withdrawal-departs-depot', 'Train departs from PGC NB to Depot', {
      after: 'withdrawal-issue-times',
      on: { type: 'DEPARTED' },
    }),
  ]
}

// Each lesson train's steps, ids suffixed and labels prefixed with its number
// ("313 – ..."). A later train's steps start once the train before it has
// done its deadline step (departed RT1, departed PGC NB): the trains are
// done in timetable order.
// Scoring: every trainee action step has the same weight; the trainer's Review
// step takes the rest of the 100.
function lessonTasks(
  trainIds: readonly string[],
  trainSteps: (firstTrain: boolean, weight: number) => TrainingScenarioTaskDefinition[],
  deadlineStepId: string,
  review: { id: string; label: string },
): TrainingScenarioTaskDefinition[] {
  const steps = trainIds.flatMap((trainId, index) => trainSteps(index === 0, 1).map((task) => ({ index, task, trainId })))
  const actionCount = steps.filter(({ task }) => task.weight > 0).length
  const weight = Math.floor(100 / (actionCount + 1))

  return [
    ...steps.map(({ index, task, trainId }) => {
      const id = (taskId: string) => `${taskId}-${trainId}`
      const previousDone = index > 0 ? `${deadlineStepId}-${trainIds[index - 1]}` : undefined
      const after = task.procedure?.after ? id(task.procedure.after) : previousDone
      // A later launch train's SKG steps wait for the give-back after the train before.
      const afterStopOf = task.procedure?.afterPreviousGiveBack && index > 0 ? trainIds[index - 1] : undefined
      const procedure = { ...task.procedure! }

      delete procedure.afterPreviousGiveBack

      return {
        ...task,
        id: id(task.id),
        label: `${trainId} – ${task.label}`,
        procedure: { ...procedure, ...(after ? { after } : {}), ...(afterStopOf ? { afterStopOf } : {}) },
        trainId,
        weight: task.weight > 0 ? weight : 0,
      }
    }),
    reviewTask(review.id, review.label, 100 - actionCount * weight),
  ]
}

// Client document "OCC Sims Scenario 1&2": Train Launch – Manually & According
// to Train Timetable, steps 1-13, for each train of the lesson.
function launchLessonDefinition(lesson: LaunchLesson): TrainingScenarioDefinition {
  const trainIds = lesson.trains.map((train) => train.trainId)
  const lastDeadline = lesson.trains.at(-1)?.deadlineSeconds ?? lesson.startSeconds

  return {
    armNotice: `${lesson.incident} from ${formatLessonTime(lesson.startSeconds)}. Launch ${trainIds.join(', ')} from RT1 manually, in timetable order, each to SKG NB ahead of the next through train.`,
    defaultTargetTrainId: trainIds[0] ?? '',
    // Run time target: from the start to the last Fail line.
    duration: formatLessonTime(lastDeadline - lesson.startSeconds).slice(3),
    id: lesson.id,
    incident: lesson.incident,
    kind: 'TRAIN_LAUNCH',
    objective: `Launch ${trainIds.join(', ')} from RT1 manually according to the train timetable, to SKG NB, each ahead of the next through train.`,
    target: 'RT1 to SKG NB',
    title: lesson.title,
    tasks: lessonTasks(trainIds, launchTrainSteps, 'launch-departs-rt1', { id: 'review-launch-outcome', label: 'Review final launch state' }),
  }
}

// Client document "OCC Sims Scenario 1&2": Train Withdrawal – Manually,
// steps 1-15, for each train of the lesson.
function withdrawalLessonDefinition(lesson: WithdrawalLesson): TrainingScenarioDefinition {
  const trainIds = lesson.trains.map((train) => train.trainId)
  const lastDeadline = lesson.trains.at(-1)?.deadlineSeconds ?? lesson.startSeconds

  return {
    armNotice: `${lesson.incident} from ${formatLessonTime(lesson.startSeconds)}. Withdraw ${trainIds.join(', ')} from PGC NB manually to the depot, in timetable order, each before the next train arrives at PGC NB.`,
    defaultTargetTrainId: trainIds[0] ?? '',
    // Run time target: from the start to the last deadline.
    duration: formatLessonTime(lastDeadline - lesson.startSeconds).slice(3),
    id: lesson.id,
    incident: lesson.incident,
    kind: 'TRAIN_WITHDRAWAL',
    objective: `Withdraw ${trainIds.join(', ')} from PGC NB manually to the depot, each before the next train arrives at PGC NB.`,
    target: 'PGC NB to the depot',
    title: lesson.title,
    tasks: lessonTasks(trainIds, withdrawalTrainSteps, 'withdrawal-departs-depot', { id: 'review-withdrawal-outcome', label: 'Review final withdrawal state' }),
  }
}

export const idleTrainingScenarioDefinition: TrainingScenarioDefinition = {
  defaultTargetTrainId: '317',
  duration: '00:00',
  id: 'idle',
  incident: 'None',
  kind: 'DOOR_FAULT',
  objective: 'Select a scenario to arm a training exercise.',
  target: 'No active scenario',
  title: 'Idle',
  tasks: [],
}

export const trainingScenarioDefinitions: readonly TrainingScenarioDefinition[] = [
  // SBST's timed lessons "Manual train launch – AM peak" and "– PM peak"
  // (launchLessonTrains.ts).
  ...launchLessons.map(launchLessonDefinition),
  // SBST's timed lessons "Train withdrawal – AM peak" and "– PM peak"
  // (withdrawalLessonTrains.ts).
  ...withdrawalLessons.map(withdrawalLessonDefinition),
  {
    defaultTargetTrainId: FAULT_TRAIN_ID,
    // The Train Door Fault's own time: the train away within 2 minutes
    // (doorFaultLesson.ts DOOR_FAULT_AWAY_SECONDS). Fixed: the console shows
    // this clock, not a time target (OCC-09).
    duration: '02:00',
    fault: {
      alarm: {
        asset: `EMU/{train}/TRN/XXXXXX`,
        description: `Train {train} Car 3: Saloon Door Failure in Open/Close`,
        value: 'FAILURE',
      },
      trainDoorFault: true,
    },
    id: 'door-fault',
    incident: 'Door fault',
    kind: 'DOOR_FAULT',
    objective: 'Handle train door failure using alarm acknowledgement and controlled train commands.',
    target: 'Faulted train on mainline',
    title: 'Train Door Fault',
    tasks: [
      {
        id: 'select-door-fault-train',
        label: 'Select affected train',
        mappedTaskId: 'selectTrain',
        monitor: 'Monitor 02 Line Map',
        weight: 15,
      },
      {
        critical: true,
        id: 'acknowledge-door-fault',
        label: 'Acknowledge door fault alarm',
        mappedTaskId: 'ackAlarm',
        monitor: 'Alarms',
        weight: 25,
      },
      {
        critical: true,
        doorCommandLabels: ['Cycle Door', 'Confirm Closed/Locked', 'Authorize Door Isolation'],
        doorSummaryStatuses: ['CLOSED/LOCKED', 'DOOR ISOLATED'],
        evidenceKeywords: ['closed/locked', 'isolate'],
        id: 'apply-door-procedure',
        label: 'Apply door fault procedure',
        monitor: 'Line Map Train Control',
        weight: 30,
      },
      {
        id: 'route-after-door-fault',
        label: 'Apply movement route after recovery',
        mappedTaskId: 'setRoute',
        monitor: 'Line Map',
        weight: 15,
      },
      {
        id: 'review-door-fault-outcome',
        label: 'Review final door fault state',
        mappedTaskId: 'completeScenario',
        monitor: 'IOS',
        weight: 15,
      },
    ],
  },
  {
    defaultTargetTrainId: FAULT_TRAIN_ID,
    duration: '05:00',
    fault: {
      alarm: {
        asset: `EMU/{train}/TRN/XXXXXX`,
        description: `Train {train} Car 2: Emergency Handle Switch (EHS) Activation`,
        value: 'ACTIVATED',
      },
    },
    id: 'door-fault-ehs',
    incident: 'EHS activation',
    kind: 'DOOR_FAULT',
    objective: 'A passenger activated an Emergency Handle Switch. Alert, hold at the next platform, investigate, reset the EHS and release the train when safe.',
    target: 'Train with EHS activated',
    title: 'EHS Activation',
    tasks: [
      selectFaultTrainTask('select-ehs-train'),
      acknowledgeFaultTask('acknowledge-ehs-alarm', 'Acknowledge EHS activation alarm'),
      callTask('alert-cc-wc-ehs', 'Alert CC and WC', ['cc-alert-incident', 'wc-alert-fault'], { critical: true }),
      callTask('driver-investigate-ehs', 'Instruct driver to investigate', ['driver-investigate'], { critical: true }),
      holdTrainTask('hold-ehs-train', 'Apply platform hold at the next platform'),
      callTask('driver-reset-ehs', 'Instruct driver to reset the EHS', ['driver-reset-ehs'], { critical: true }),
      releaseTrainTask('release-ehs-train', 'Release the train when safe'),
      reviewFaultTask('review-ehs-outcome'),
    ],
  },
  {
    defaultTargetTrainId: FAULT_TRAIN_ID,
    duration: '05:00',
    fault: {
      alarm: {
        asset: `EMU/{train}/TRN/XXXXXX`,
        description: `Train {train} Car 1: DT Detrainment Door Cover Status`,
        value: 'OPENED (ACTIVE)',
      },
    },
    id: 'door-fault-detrainment',
    incident: 'Detrainment door cover open',
    kind: 'DOOR_FAULT',
    objective: 'The detrainment door cover is reported open. Alert, hold, investigate and keep the driver at the location until OSC is on board.',
    target: 'Train with detrainment door cover open',
    title: 'Detrainment Door Cover Open',
    tasks: [
      selectFaultTrainTask('select-detrainment-train'),
      acknowledgeFaultTask('acknowledge-detrainment-alarm', 'Acknowledge detrainment door cover alarm'),
      callTask('alert-cc-wc-detrainment', 'Alert CC and WC', ['cc-alert-incident', 'wc-alert-fault'], { critical: true }),
      callTask('driver-investigate-detrainment', 'Instruct driver to investigate', ['driver-investigate'], { critical: true }),
      holdTrainTask('hold-detrainment-train', 'Apply platform hold at the next platform', false),
      callTask('driver-standby-osc', 'Instruct driver to standby until OSC is on board', ['driver-standby-osc']),
      reviewFaultTask('review-detrainment-outcome'),
    ],
  },
  {
    defaultTargetTrainId: FAULT_TRAIN_ID,
    duration: '05:00',
    fault: {
      alarm: {
        asset: `SIG/{station}/B2/PSD0507`,
        description: `PSD: {station} {bound} Door 07 Obstructed`,
        value: 'OBSTRUCTED',
      },
      psdIndicator: true,
    },
    id: 'psd-fault-obstructed',
    incident: 'PSD obstructed',
    kind: 'PSD_FAULT',
    objective: `A platform screen door at {station} {bound} reports obstructed. Hold the train, send station staff to clear it and report the fault.`,
    target: `{station} {bound} platform, PSD 07`,
    title: 'PSD Obstructed',
    tasks: [
      selectFaultTrainTask('select-psd-obstructed-train'),
      acknowledgeFaultTask('acknowledge-psd-obstructed', 'Acknowledge PSD obstructed alarm'),
      holdTrainTask('hold-psd-obstructed-train', undefined, false),
      callTask('station-investigate-psd-obstructed', 'Send station staff to the affected PSD', ['station-investigate-psd'], { critical: true }),
      callTask('report-wc-cc-psd-obstructed', 'Report fault to WC and inform CC', ['wc-alert-fault', 'cc-alert-incident']),
      callTask('driver-standby-psd-obstructed', 'Driver to standby at leading cab, console open', ['driver-standby-console']),
      reviewFaultTask('review-psd-obstructed-outcome'),
    ],
  },
  {
    defaultTargetTrainId: FAULT_TRAIN_ID,
    duration: '06:00',
    fault: {
      alarm: {
        asset: `SIG/{station}/B2/PSD0504`,
        description: `PSD: {station} {bound} Door 04 Failed to Open`,
        value: 'NOT OPEN',
      },
      psdIndicator: true,
    },
    id: 'psd-fault-fail-open',
    incident: 'Single PSD failed to open',
    kind: 'PSD_FAULT',
    objective: `A single PSD at {station} {bound} failed to open. Investigate with station staff and, if it repeats, isolate it in the closed position.`,
    target: `{station} {bound} platform, PSD 04`,
    title: 'PSD Failed to Open',
    tasks: [
      selectFaultTrainTask('select-psd-fail-open-train'),
      acknowledgeFaultTask('acknowledge-psd-fail-open', 'Acknowledge PSD failed to open alarm'),
      holdTrainTask('hold-psd-fail-open-train', undefined, false),
      callTask('station-investigate-psd-fail-open', 'Send station staff to the affected PSD', ['station-investigate-psd'], { critical: true }),
      callTask('report-wc-cc-psd-fail-open', 'Report fault to WC and inform CC', ['wc-alert-fault', 'cc-alert-incident']),
      callTask('driver-standby-psd-fail-open', 'Driver to standby at leading cab, console open', ['driver-standby-console']),
      callTask('isolate-psd-closed', 'Authorise isolation of the PSD in closed position', ['station-isolate-psd-closed'], { critical: true }),
      reviewFaultTask('review-psd-fail-open-outcome'),
    ],
  },
  {
    defaultTargetTrainId: FAULT_TRAIN_ID,
    duration: '06:00',
    fault: {
      alarm: {
        asset: `SIG/{station}/B2/PSD0504`,
        description: `PSD: {station} {bound} Door 04 Failed to Close`,
        value: 'NOT CLOSED',
      },
      psdIndicator: true,
    },
    id: 'psd-fault-fail-close',
    incident: 'Single PSD failed to close',
    kind: 'PSD_FAULT',
    objective: `A single PSD at {station} {bound} failed to close. Investigate, isolate it in the open position, then issue IDT once the summary light is on.`,
    target: `{station} {bound} platform, PSD 04`,
    title: 'PSD Failed to Close',
    tasks: [
      selectFaultTrainTask('select-psd-fail-close-train'),
      acknowledgeFaultTask('acknowledge-psd-fail-close', 'Acknowledge PSD failed to close alarm'),
      holdTrainTask('hold-psd-fail-close-train', undefined, false),
      callTask('station-investigate-psd-fail-close', 'Send station staff to the affected PSD', ['station-investigate-psd'], { critical: true }),
      callTask('report-wc-cc-psd-fail-close', 'Report fault to WC and inform CC', ['wc-alert-fault', 'cc-alert-incident']),
      callTask('driver-standby-psd-fail-close', 'Driver to standby at leading cab, console open', ['driver-standby-console']),
      callTask('isolate-psd-open', 'Authorise isolation of the PSD in open position', ['station-isolate-psd-open'], { critical: true }),
      releaseTrainTask('release-psd-fail-close-train', 'Issue IDT once the PSD summary light is on', true),
      reviewFaultTask('review-psd-fail-close-outcome'),
    ],
  },
  {
    defaultTargetTrainId: FAULT_TRAIN_ID,
    duration: '05:00',
    fault: {
      alarm: {
        asset: `SIG/{station}/B2/PSDSUM`,
        description: `PSD: {station} {bound} PSD Summary Light Not Available`,
        value: 'NOT AVAILABLE',
      },
      psdIndicator: true,
    },
    id: 'psd-fault-override',
    incident: 'PSD summary light not available',
    kind: 'PSD_FAULT',
    objective: `The train at {station} {bound} cannot depart because the PSD summary light is not available after isolation. Use the PSD Override Switch, then issue IDT.`,
    target: `{station} {bound} platform headwall/tailwall`,
    title: 'PSD Override Switch',
    tasks: [
      selectFaultTrainTask('select-psd-override-train'),
      acknowledgeFaultTask('acknowledge-psd-override', 'Acknowledge PSD summary light alarm'),
      callTask('authorise-psd-override', 'Authorise PSD Override Switch to bypass', ['station-psd-override'], { critical: true }),
      releaseTrainTask('release-psd-override-train', 'Issue IDT once the PSD summary light is on', true),
      reviewFaultTask('review-psd-override-outcome'),
    ],
  },
  {
    defaultTargetTrainId: FAULT_TRAIN_ID,
    duration: '07:00',
    fault: {
      alarm: {
        asset: `EMU/{train}/TRN/XXXXXX`,
        description: `Train {train}: Restricted Manual, PSD auto open/close not available at {station}`,
        value: 'RM',
      },
      psdIndicator: true,
    },
    id: 'psd-fault-manual',
    incident: 'Manual PSD operation (RM train)',
    kind: 'PSD_FAULT',
    objective: `Signalling cannot command the PSDs for an RM train at {station}. Arrange manual operation of PSDs and train doors, and authorise RM driving.`,
    target: `{station} {bound} platform, manual PSD operation`,
    title: 'Manual PSD Operation',
    tasks: [
      selectFaultTrainTask('select-psd-manual-train'),
      acknowledgeFaultTask('acknowledge-psd-manual', 'Acknowledge RM / PSD alarm'),
      holdTrainTask('hold-psd-manual-train', undefined, false),
      callTask('alert-cc-wc-psd-manual', 'Alert CC and WC', ['cc-alert-incident', 'wc-alert-fault']),
      callTask('driver-manual-doors-psd', 'Driver to leading cab for manual PSD/train door operation', ['driver-manual-doors'], { critical: true }),
      callTask('station-manual-psd', 'Authorise station staff to operate PSD manually', ['station-manual-psd'], { critical: true }),
      callTask('station-standby-psd-manual', 'Station staff to standby at the platform', ['station-standby-platform'], { weight: 5 }),
      callTask('authorise-rm-psd-manual', 'Authorise RM driving', ['driver-authorise-rm'], { critical: true }),
      reviewFaultTask('review-psd-manual-outcome'),
    ],
  },
  {
    defaultTargetTrainId: FAULT_TRAIN_ID,
    duration: '08:00',
    fault: {
      alarm: {
        asset: `SIG/{station}/B2/DMS0401`,
        description: `PSD: {station} {bound} Multiple Doors Isolated (DCU communication fault)`,
        value: 'ISOLATED',
      },
      psdIndicator: true,
    },
    id: 'psd-fault-multiple',
    incident: 'Multiple PSD failed to open',
    kind: 'PSD_FAULT',
    objective: `Several PSDs at {station} {bound} failed to open. Isolate the first faulty PSD, then run doors manually in RMF with station staff until Signalling resets it.`,
    target: `{station} {bound} platform, multiple PSDs`,
    title: 'Multiple PSD Failure',
    tasks: [
      selectFaultTrainTask('select-psd-multiple-train'),
      acknowledgeFaultTask('acknowledge-psd-multiple', 'Acknowledge multiple PSD alarm'),
      callTask('driver-standby-psd-multiple', 'Driver to open driving console at leading cab', ['driver-standby-console']),
      callTask('report-wc-cc-psd-multiple', 'Report fault to WC and inform CC', ['wc-alert-fault', 'cc-alert-incident']),
      callTask('station-manual-psd-multiple', 'Station staff to HW/TW unit for manual PSD operation', ['station-manual-psd'], { critical: true }),
      callTask('isolate-first-psd', 'Authorise isolation of the first faulty PSD (closed)', ['station-isolate-psd-closed'], { critical: true }),
      callTask('authorise-rmf-doors', 'Authorise train doors in RMF with read-back', ['driver-rmf-doors'], { critical: true }),
      reviewFaultTask('review-psd-multiple-outcome'),
    ],
  },
  // Sections 7.1, 7.2, 7.6, 7.7 and 7.8 of the train loop & shuttle SOP.
  serviceDisruptionDefinition({
    buses: 'HBF – PTP',
    id: 'disruption-single-loop',
    incident: 'Single train loop service',
    loops: 'loop PGC – PTP',
    terminals: 'PTP',
  }),
  serviceDisruptionDefinition({
    buses: 'OTP – DBG',
    id: 'disruption-dual-loop',
    incident: 'Dual train loop service',
    loops: 'loops PGC – DBG and HBF – OTP',
    terminals: 'OTP & DBG',
  }),
  serviceDisruptionDefinition({
    buses: 'FRP – SKG',
    id: 'disruption-single-loop-shuttle',
    incident: 'Single train loop with shuttle',
    loops: 'loop HBF – FRP',
    shuttle: 'shuttle PGC – SKG',
    terminals: 'FRP',
  }),
  serviceDisruptionDefinition({
    buses: 'FRP – SER',
    id: 'disruption-dual-loop-shuttle',
    incident: 'Dual train loop with shuttle',
    loops: 'loops PGC – HGN and HBF – FRP',
    shuttle: 'shuttle HGN – SER',
    terminals: 'FRP & HGN',
  }),
  serviceDisruptionDefinition({
    buses: 'BGK – PGC',
    id: 'disruption-single-platform',
    incident: 'Loop with shuttle (single platform)',
    loops: 'loop HBF – BGK',
    shuttle: 'shuttle PGC – BGK on the same platform',
    terminals: 'BGK',
  }),
  // Unscheduled withdrawal at a station (NEL/OPS/TRA/OP/OCC/03.001.9, section 7.2).
  {
    armNotice: 'Unscheduled withdrawal: CC has decided to withdraw Train {train} at {station} {bound}. Respond as per SOP.',
    defaultTargetTrainId: FAULT_TRAIN_ID,
    duration: '07:00',
    heldAtStation: true,
    id: 'unscheduled-withdrawal',
    incident: 'Unscheduled withdrawal at station',
    kind: 'UNSCHEDULED_WITHDRAWAL',
    objective: 'CC has decided to withdraw the train at {station} {bound} from service. Alert the driver and station staff, have CoC make the PA, close doors and PSDs for train clear, then route the train to its destination.',
    target: 'Train {train} at {station} {bound}',
    title: 'Unscheduled Train Withdrawal',
    tasks: [
      selectFaultTrainTask('select-unscheduled-withdrawal-train'),
      callTask('driver-unscheduled-withdrawal', 'Alert the driver: train out of service, train clear at the station', ['driver-withdraw-train-clear'], { critical: true }),
      callTask('station-unscheduled-withdrawal', 'Inform station staff to assist in train clear', ['station-assist-train-clear'], { critical: true }),
      callTask('coc-unscheduled-withdrawal', 'Alert CoC to make PA on the withdrawal train', ['coc-withdrawal-pa'], { critical: true }),
      callTask('dtc-unscheduled-withdrawal', 'Alert DTC: withdrawal train returning to depot', ['dtc-withdrawal-return'], { weight: 5 }),
      {
        critical: true,
        evidenceKeywords: ['doors and psds closed for train clear'],
        id: 'close-doors-unscheduled-withdrawal',
        label: 'Close all train doors & PSDs for train clear',
        // IOS: the trainer confirms it on the console (no simulator command for it).
        monitor: 'IOS',
        weight: 10,
      },
      callTask('train-clear-unscheduled-withdrawal', 'Receive Train Clear from the driver', ['driver-train-clear-received'], { critical: true }),
      {
        critical: true,
        id: 'route-unscheduled-withdrawal',
        label: 'Route the train to the designated destination',
        mappedTaskId: 'setRoute',
        monitor: 'Line Map',
        weight: 10,
      },
      reviewFaultTask('review-unscheduled-withdrawal'),
    ],
  },
] as const

const scenarioDefinitionById = new Map(trainingScenarioDefinitions.map((definition) => [definition.id, definition]))

export const launchRoutePathIds = new Set([
  'timetable-skg-to-pgl-upper-mainline',
  'timetable-skg-to-pgc-upper-mainline',
])

export const trainingScenarioWorkflowDefinitions: Record<TrainingScenarioWorkflowAction, TrainingScenarioWorkflowDefinition> = {
  INJECT_DOOR_FAULT: {
    kind: 'DOOR_FAULT',
    lineMapAction: 'INJECT_DOOR_FAULT',
    message: 'Door fault injected on Train 317 and train held for operator response.',
    summaryTone: 'red',
    taskIds: ['select-door-fault-train'],
    tone: 'red',
    value: 'YES',
  },
  ACKNOWLEDGE_DOOR_FAULT: {
    kind: 'DOOR_FAULT',
    lineMapAction: 'ACKNOWLEDGE_DOOR_FAULT',
    message: 'Door fault alarm acknowledged for Train 317.',
    taskIds: ['acknowledge-door-fault'],
    value: 'ACK',
  },
  APPLY_DOOR_FAULT_PROCEDURE: {
    kind: 'DOOR_FAULT',
    lineMapAction: 'APPLY_DOOR_FAULT_PROCEDURE',
    message: 'Door procedure applied: Cycle Door and Confirm Closed/Locked completed.',
    taskIds: ['apply-door-procedure'],
    value: 'CLOSED/LOCKED',
  },
  AUTHORISE_DOOR_FAULT_RECOVERY: {
    kind: 'DOOR_FAULT',
    lineMapAction: 'AUTHORISE_DOOR_FAULT_RECOVERY',
    message: 'Door fault recovery movement authorised after route protection.',
    scenarioTaskIds: ['dispatchTrain'],
    taskIds: ['route-after-door-fault'],
    value: 'AUTHORISED TO MOVE',
  },
  COMPLETE_DOOR_FAULT_REVIEW: {
    kind: 'DOOR_FAULT',
    lineMapAction: 'COMPLETE_DOOR_FAULT_REVIEW',
    message: 'Door fault scenario review completed. Scenario complete.',
    taskIds: ['review-door-fault-outcome'],
    value: 'DOOR FAULT COMPLETE',
  },
}

export function getTrainingScenarioDefinition(id: string | undefined) {
  return scenarioDefinitionById.get(id ?? '') ?? idleTrainingScenarioDefinition
}
