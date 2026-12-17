import type { NelTimetableName } from './data/nelTimetable'

export type AppRoute =
  | '/'
  | '/login'
  | '/screen/alarms'
  | '/screen/line-map'
  | '/screen/timetable'
  | '/ios'
  | '/ios/modules'
  | '/ios/scenarios'
  | '/ios/assessment'
  | '/session/join'
  | '/report'
  | '/admin'
  | '/history'
  | '/progress'

export type ScreenRole = {
  number: string
  title: string
  description: string
  path: AppRoute
  featured?: boolean
}

export type CycleMode = 'NONE' | 'AUTO'
export type RouteControlMode = 'OCCA' | 'OCCM'
// READY: loaded, waiting for the trainer's Start.
export type ScenarioMode = 'IDLE' | 'READY' | 'RUNNING' | 'PAUSED' | 'COMPLETE'
export type ScenarioNoticeTone = 'info' | 'success' | 'warning'
export type ScenarioTaskId = 'selectTrain' | 'ackAlarm' | 'setRoute' | 'dispatchTrain' | 'completeScenario'
export type TrainingMode = 'PRACTICE' | 'ASSESSMENT' | 'PLAYER'
export type TrainCommand = 'ROUTE' | 'DISPATCH' | 'HOLD'
export type TrainDirection = 'left' | 'right'
export type TrainReadinessMode = 'ASLEEP' | 'DEPOT_MOVEMENT' | 'MAINLINE_SERVICE' | 'MAINLINE_OFF_SERVICE' | 'HV_ISOLATED'
export type TrainStatus = 'RUN' | 'HOLD' | 'WAIT'
export type TrainItamaStatus = 'GRANTED' | 'NOT_GRANTED'
export type TrainDoorFailureState =
  | 'NORMAL'
  | 'FAULT_ALARM'
  | 'CYCLE_DOOR_REQUESTED'
  | 'CLOSED_LOCKED_CONFIRMED'
  | 'ISOLATION_REQUIRED'
  | 'DOOR_ISOLATED'
  | 'AUTHORIZED_TO_MOVE'
  | 'WITHDRAW_FROM_SERVICE'
export type SessionLifecycle = 'CREATED' | 'RUNNING' | 'PAUSED' | 'COMPLETE'
export type SessionScreenRole = 'ALARM' | 'LINE_MAP' | 'TIMETABLE' | 'IOS' | 'TRAINEE' | 'LOBBY' | 'REPORT'
export type MonitorLaunchRoute = '/screen/alarms' | '/screen/timetable'
export type MonitorLaunchTransport = 'backend' | 'broadcast-channel' | 'shared-worker'
export type SessionTransportHealth = 'CONNECTED' | 'AVAILABLE' | 'UNAVAILABLE' | 'ERROR'
export type SessionUpdateTransport = 'backend' | 'broadcast-channel' | 'local' | 'shared-worker' | 'storage'
export type SessionTransportEventType =
  | 'monitor_launch_requested'
  | 'scenario_action_accepted'
  | 'scenario_action_rejected'
  | 'screen_joined'
  | 'session_reset'
  | 'session_runtime_cleared'
  | 'session_updated'
  | 'sse_connected'
  | 'sse_disconnected'

export type TrainState = {
  id: string
  x: number
  y: number
  direction: TrainDirection
  status: TrainStatus
  service: string
  isMoving?: boolean
  lineMapVisible?: boolean
  occupancySegmentId?: string
  readinessMode?: TrainReadinessMode
  scheduleNumber?: string
  timetablePlayback?: boolean
  trainNumber?: string
  itamaAuthorisedPreparationConfirmed?: boolean
  itamaGranted?: boolean
  itamaNotAuthorisedPreparationConfirmed?: boolean
  itamaStatus?: TrainItamaStatus
  doorFailureState?: TrainDoorFailureState
  // When the current hold started (epoch ms), and lateness from earlier holds.
  heldSince?: number
  lateSeconds?: number
  // Train Launch / Withdrawal scenario train: Action Needed stays YES until ITAMA
  // is granted and an Arrival and a Departure Time are issued after that grant.
  recoveryPending?: boolean
  recoveryArrivalIssued?: boolean
  recoveryDepartureIssued?: boolean
  // Launch / Withdrawal scenario train at a platform with its saloon doors
  // open: the rail it stands on, and when they close (epoch ms) once
  // Mainline Off Service is requested (components/train-control/scenarioTrainDisplay.ts).
  saloonDoorsOpenAt?: string
  // Lesson time (seconds into the timetable day) the doors close, so a pause holds it.
  // Lesson time (seconds of day) the doors close by themselves.
  saloonDoorsCloseAt?: number
  // The Arrival Time destination the trainee issued for this train. It is the
  // destination a departure moves the train to (kept by the server, so every
  // Line Map shows it and a reload keeps it).
  arrivalDestination?: TrainArrivalDestination
  // A commanded move the server runs (training-scenarios/trainMovement.ts).
  movement?: TrainMovement
}

export type TrainArrivalDestination = {
  command: string
  kind: 'arrival'
  platformSiding: string
  station: string
}

// A commanded move, run by the server on lesson time: the train stands on rail
// stepIndex of the path and the next rail is due at nextStepAtSeconds.
export type TrainMovement = {
  kind: 'DEPARTURE'
  lastStepIndex: number
  nextStepAtSeconds: number
  pathId: string
  routeLabel: string
  // MOVING: stepping on. WAITING_FOR_TRACK: the next rail is occupied; it tries again.
  state: 'MOVING' | 'WAITING_FOR_TRACK'
  stepIndex: number
  // Set once the train has started to move off the rail it departed from.
  departedAtSeconds?: number
  // The route grants the move departed on (route marker id: when it was set).
  // Arrival normalises only these, so a newer grant on the same route stays.
  grants?: Record<string, number>
}

export type AlarmSummaryRow = {
  ack: 'Y' | 'N'
  acknowledgedAt?: string
  avl: string
  mms: string
  timestamp: string
  asset: string
  description: string
  value: string
  tone: 'yellow' | 'red' | 'grey'
  // The incident alarm raised when a fault scenario is armed.
  scenarioAlarm?: boolean
}

export type MonitorAlarmRow = {
  level: string
  time: string
  asset: string
  message: string
  value: string
  tone: 'orange' | 'red' | 'yellow'
}

export type TimetableRow = {
  state: string
  train: string
  sched: string
  originPoint: string
  originTime: string
  selectedStation?: string
  stationPoint: string
  stationTime: string
  dwell: string
  run: string
  // Run time from the selected station to the next one, m:ss.
  runTime?: string
  destinationPoint: string
  destinationTime: string
  revision: string
  speed: string
  minDwell?: string
  selected?: boolean
}

export type TimetableViewDirection = 'NB' | 'SB'

export type TimetableViewState = {
  direction: TimetableViewDirection
  station: string
}

// HELD: stopped at playbackStartSeconds (a loaded or paused lesson).
export type TimetableClockMode = 'LIVE' | 'PLAYBACK' | 'HELD'

export type TimetableClockState = {
  mode: TimetableClockMode
  playbackSpeed: number
  playbackStartEpochMs: number
  playbackStartSeconds: number
}

export type ScenarioTaskState = Record<ScenarioTaskId, boolean>
// Pass or Fail; Stopped when the trainer ended the run before it finished.
export type AssessmentResult = 'INCOMPLETE' | 'PASS' | 'FAIL' | 'STOPPED'
export type AssessmentTaskStatus = 'PENDING' | 'ON_TIME' | 'LATE'

// Evidence rows are the audit trail shown in the report and populated by both
// UI exploration and backend-scored operator actions.
export type TrainerPopup = {
  // Stamped with the server's instant as the change is finished.
  at?: number
  id: string
  text: string
}

export type ScenarioNotice = {
  text: string
  tone: ScenarioNoticeTone
}

export type ScenarioEvidence = {
  action: string
  // Who did it: the trainee or trainer whose command added this row.
  actor?: string
  // Whether that person was the trainer or the trainee; a trainer's refused
  // command is not one of the trainee's wrong actions.
  actorRole?: 'trainer' | 'trainee'
  detail: string
  id: string
  result: 'accepted' | 'info' | 'rejected'
  source: string
  // Lesson time of day, HH:MM:SS, stamped by the server when the row is made.
  time: string
  // Server instant (real time) the row was made, for the audit trail.
  at?: number
  // Lesson time (seconds into the timetable day) the row was made.
  simSeconds?: number
  // A trainer's run control (Pause, Resume, Complete, Confirm) or a system
  // pause: shown in the console's Live feed, never on the SCADA monitors.
  kind?: 'run-control'
}

// What the trainee did in a run, kept as facts (not re-read from the
// 400-row evidence log): steps done, calls made, wrong actions, and the
// result once the run has ended (training-scenarios/runLedger.ts).
export type RunLedgerStep = {
  actor?: string
  at?: number
  by?: 'trainee' | 'trainer' | 'simulator'
  simSeconds?: number
  status: 'DONE'
}

export type RunOutcome = {
  at?: number
  // Steps still open when the run ended (recorded as Not done).
  openStepIds: string[]
  // COMPLETED: every train done (or the trainer's Complete with every step
  // done). DEADLINE_MISSED: a Fail line passed. WRONG_COMMAND: an Assessment
  // lesson ended at the trainee's first wrong command. STOPPED: the trainer
  // ended the run with steps still open.
  reason: 'COMPLETED' | 'DEADLINE_MISSED' | 'WRONG_COMMAND' | 'STOPPED'
  result: 'PASS' | 'FAIL' | 'STOPPED'
  simSeconds?: number
  // Why a lesson failed: e.g. "313 late: 314 held".
  text?: string
  trainId?: string
  deadlineTrainId?: string
  deadlineSeconds?: number
}

export type RunLedger = {
  // Server instant of each call logged from the Calls panel, by message id.
  calls: Record<string, number>
  // Train Door Fault: the server instant the train was released (it departs).
  doorFaultDepartedAt?: number
  // Train Door Fault: the faulted train whose release this run accepted
  // (DISPATCH, a departure time or Authorize Movement on that train). Only
  // this marks the train away: no other train and no Monitor 03 action does.
  doorFaultReleasedTrainId?: string
  kind: 'SCORED'
  // A launch lesson: the lesson time (seconds) each lesson train stopped at
  // SKG NB, by train. The system's give-back to Auto follows each stop.
  lessonStops?: Record<string, number>
  outcome?: RunOutcome
  // The texts of the run's refused actions, the first 500.
  refusals: string[]
  steps: Record<string, RunLedgerStep>
}

// Why a run is paused (session-commands/pauseReason.ts reads it for every screen):
// TRAINER: the trainer pressed Pause. SERVER_RESTART: the server stopped and
// came back. LINE_MAP_LOST: the trainee's Line Map window closed (it said so,
// or its browser went). CONNECTION_LOST: the trainee's Line Map fell silent
// (no heartbeat), as when the network drops. TRAINEE_SIGNED_OUT: the trainee
// pressed Sign out (the server is told by the sign-out itself).
export type RunPauseReason = 'TRAINER' | 'SERVER_RESTART' | 'LINE_MAP_LOST' | 'CONNECTION_LOST' | 'TRAINEE_SIGNED_OUT'

export type RunPause = {
  at: number
  reason: RunPauseReason
  simSeconds: number
}

export type ActiveScenario = {
  duration: string
  // Where a fault scenario's incident is, chosen when it is armed.
  faultLocation?: { station: string; track: 'NB' | 'SB' }
  id: string
  incident: string
  target: string
  targetTrainId?: string
  title: string
}

export type TraineeRole = 'Traffic Controller'

export type TraineeParticipant = {
  email: string
  joinedAt: string
  monitor: string
  name: string
  role: TraineeRole
  // Set when the trainee pressed Sign out while in the exercise; cleared when
  // one of their windows reports in again (sessionStore.registerScreen).
  signedOutAt?: string
  status: 'Joined' | 'Waiting'
}

export type SessionScreenJoin = {
  joinedAt: string
  label: string
  lastSeenAt: string
  role: SessionScreenRole
  route: AppRoute
  sourceId?: string
  // OFFLINE: the window's event stream closed.
  status: 'ONLINE' | 'OFFLINE'
  transport?: SessionTransportSnapshot
  // Who the window is signed in as.
  userId?: string
  userRole?: 'trainer' | 'trainee'
}

// One monitor orchestration command. Monitor 02 emits this when the Line Map
// view should bring up Monitor 01 and Monitor 03 through the available bus.
export type SessionMonitorLaunch = {
  launchId: string
  // The exercise whose Line Map asked; other exercises' screens ignore it.
  sessionId?: string
  originRoute: '/screen/line-map'
  requestedAt: number
  sourceId: string
  targets: MonitorLaunchRoute[]
}

// Browser capability heartbeat sent with each screen registration. It lets the
// backend tell whether a screen has SSE, SharedWorker, BroadcastChannel, and
// localStorage available without relying on visual inspection.
export type SessionTransportSnapshot = {
  backendSse: SessionTransportHealth
  broadcastChannel: SessionTransportHealth
  lastMonitorLaunchTransport?: MonitorLaunchTransport
  lastSessionTransport: SessionUpdateTransport
  reportedAt: string
  sharedWorker: SessionTransportHealth
  sourceId: string
  storage: SessionTransportHealth
}

export type SessionTransportEvent = {
  detail?: string
  id: string
  role?: SessionScreenRole
  route?: AppRoute
  sourceId?: string
  time: string
  transport?: MonitorLaunchTransport | SessionUpdateTransport
  type: SessionTransportEventType
}

// The one Line Map window that animates the timetable traffic for a session,
// chosen by the server (during a run with a trainee: the trainee's Line Map).
// Commanded moves are run by the server itself; any Line Map can command.
export type SimulationOwner = {
  label: string
  // Server time of the owner's last heartbeat.
  lastSeenAt: string
  since: string
  sourceId: string
  userId?: string
  userRole?: 'trainer' | 'trainee'
}

// Session metadata is backend-owned. It is what proves to reviewers that the
// three monitor routes joined one shared OCC session instead of independent tabs.
export type OccSessionMeta = {
  code: string
  completedAt?: string
  createdAt: string
  // Which of the trainer's exercises this is (1 or 2); kept by the server.
  exercise?: number
  lastMonitorLaunch?: SessionMonitorLaunch
  simulationOwner?: SimulationOwner
  lifecycle: SessionLifecycle
  screens: Partial<Record<SessionScreenRole, SessionScreenJoin>>
  startedAt?: string
  // While paused: when the pause began. pausedSeconds totals the earlier pauses.
  // Run time leaves both out.
  pausedAt?: string
  pausedSeconds?: number
  // Bumped whenever the server replaces the simulation wholesale (Load, Start,
  // Stop, a restart); screens reset their open dialogs and scheduler by it.
  simEpoch?: number
  trainer: string
}

// Timing of one checklist step. Thresholds are stored with the session so
// archived reports can be interpreted later.
export type AssessmentTaskMetric = {
  completedAt?: string
  label: string
  responseSeconds?: number
  source?: string
  status: AssessmentTaskStatus
  taskId: ScenarioTaskId
  thresholdSeconds: number
}

// The session's assessment, kept by the server after every command: the
// result from the scenario definition, plus step timings
// (session-commands/assessment.ts).
// How often the trainee used Show me and Locate in a Practice run. Recorded
// for the trainer (docs/training-layer-plan.md, piece 5).
export type TrainingAidUse = {
  locate: number
  showMe: number
}

export type OccAssessmentMetrics = {
  aidsUsed: TrainingAidUse
  completedAt?: string
  lateTasks: number
  onTimeTasks: number
  result: AssessmentResult
  startedAt?: string
  tasks: Record<ScenarioTaskId, AssessmentTaskMetric>
}

export type LineMapRouteSegmentStatus = 'UNSET' | 'SET' | 'DISPATCHED' | 'HELD'

export type LineMapRouteSegmentState = {
  segmentId: string
  status: LineMapRouteSegmentStatus
  trainId: string
  updatedAt: number
}

export type LineMapPlatformDoorStatus = 'NORMAL' | 'UNKNOWN' | 'CYCLING'

export type LineMapPlatformDoorState = {
  platformCode: string
  status: LineMapPlatformDoorStatus
  track: 'NB' | 'SB'
  trainId: string
  updatedAt: number
}

// A signal route's Fleet status on the Define Route window.
export type RouteFleetStatus = 'Fleet' | 'Not Fleet'

export type LineMapRuntimeState = {
  layoutVersion: number
  platformDoorStates: Record<string, LineMapPlatformDoorState>
  routeSegments: Record<string, LineMapRouteSegmentState>
}
// The complete state model rendered by all screens. Only the server changes it
// (session-commands/); screens receive it as a snapshot plus deltas over SSE.
export type OccSessionState = {
  activeScenario: ActiveScenario
  alarmSummaryRows: AlarmSummaryRow[]
  assessmentMetrics: OccAssessmentMetrics
  cycleMode: CycleMode
  evidenceLog: ScenarioEvidence[]
  lineMap: LineMapRuntimeState
  eventRows: MonitorAlarmRow[]
  scenarioMode: ScenarioMode
  sessionMeta: OccSessionMeta
  scenarioNotice: ScenarioNotice
  // Short notices for the trainer's console only, each shown for 10 seconds
  // (training-scenarios/trainerPopups.ts). The trainee's screens never show them.
  trainerPopups?: TrainerPopup[]
  scenarioRevision: number
  scenarioStep: number
  scenarioTasks: ScenarioTaskState
  // Fleet status by route label; a route not listed is Not Fleet.
  routeFleetStatuses?: Record<string, RouteFleetStatus>
  // Routing mode by station panel (SET_ROUTE_MODE); a station not listed is OCCA.
  routeControlModes?: Record<string, RouteControlMode>
  runLedger: RunLedger
  // Set while the run is PAUSED: why and when.
  runPause?: RunPause
  selectedTrainId: string
  timetableClock: TimetableClockState
  timetableName: NelTimetableName
  timetableRows: TimetableRow[]
  timetableView: TimetableViewState
  // The trainer's Aids switch. Aids only show in Practice (see trainingAids.ts).
  trainingAids: boolean
  trainingMode: TrainingMode
  trainees: TraineeParticipant[]
  trains: TrainState[]
  updatedAt: number
}
