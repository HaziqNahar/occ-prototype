import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { CSSProperties, PointerEvent as ReactPointerEvent, ReactNode } from 'react'
import './App.css'
import './styles/wave2.css'
import controlTabIcon from './assets/control-tab-icon.png'
import { getCommsLog } from './comms/commsCatalog'
import type { CommsChannel } from './comms/commsCatalog'
import MonitorWorkspace from './components/MonitorWorkspace'
import { useDocumentTitle } from './components/useDocumentTitle'
import { LINE_MAP_PAN_EVENT } from './components/coachTargets'
import { getStationPanelTrain } from './screens/line-map/stationTrains'
import type { LineMapPanRequest } from './components/coachTargets'
import { OperatorNameContext } from './components/operatorName'
import SignalRouteDefinitionWindow from './components/route-definition/SignalRouteDefinitionWindow'
import CommsDialog from './components/CommsDialog'
import ChangeEndsDialog from './components/train-control/ChangeEndsDialog'
import { SignalContextMenu, TrainAuxiliaryPanel, TrainContextMenu } from './components/train-control/LineMapContextMenus'
import PtiInitialisationDialog from './components/train-control/PtiInitialisationDialog'
import ScadaCommandDialog from './components/train-control/ScadaCommandDialog'
import SkipStopDialog from './components/train-control/SkipStopDialog'
import {
  InspectorCommandRow,
  InspectorCommandSection,
  InspectorInfoRow,
  ScadaDropdown,
  TrainInspectorScrollbar,
} from './components/train-control/TrainInspectorControls'
import TrainHoldDialog from './components/train-control/TrainHoldDialog'
import TrainTimeDialog from './components/train-control/TrainTimeDialog'
import {
  DEPARTURE_DESTINATION_REQUIRED_REASON,
  getTrainMarkerDirectionForTimeSelection,
  getTrainServiceDirectionLabel,
} from './components/train-control/trainTimeOptions'
import type { TrainTimeSelection } from './components/train-control/trainTimeOptions'
import { getTrainDeparturePlatform, getTrainDepartureTime, getTrainPlannedArrivalTime, getTrainStationaryPlatform } from './components/train-control/trainInspectorTrip'
import type { InspectorPage, TrainAuxiliaryView } from './components/train-control/trainControlTypes'
import {
  getAllowedTrainDoorCommands,
  getTrainDoorCommandFromRequest,
  getTrainDoorCommandLabel,
  getTrainDoorCommandRejectionMessage,
  getTrainDoorCommandValue,
  getTrainDoorFailureState,
  getTrainDoorFaultDisplayValue,
  getTrainDoorIsolationStatus,
  getTrainDoorSummaryStatus,
} from './components/train-control/trainCommandState'
import type { TrainDoorCommand } from './components/train-control/trainCommandState'
import usePopupDrag from './components/train-control/usePopupDrag'
import Win98HtmlButton from './components/train-control/Win98HtmlButton'
import WrongChoiceAlert from './components/train-control/WrongChoiceAlert'
import {
  DEFAULT_LINE_MAP_PAN,
  MAP_PAN_MAX,
  MAP_PAN_STEP,
  MONITOR_HEIGHT,
  MONITOR_WIDTH,
  getLineMapPanMax,
  getLineMapPanStops,
  getTrainItamaStatusValue,
  getTrainReadinessDisplayValue,
  getTrainReadinessMode,
  platformData,
} from './screens/line-map/model'
import type { LineMapSignalData } from './screens/line-map/model'
import {
  getSignalRouteCommandLabels,
  getSignalRouteFleetControlDisabledLabels,
  getSignalRouteSetLabels,
} from './screens/line-map/signalRouteState'
import {
  normalizeLineMapRuntimeState,
} from './screens/line-map/lineMapRuntimeState'
import {
  createRouteAutomationSummary,
  createTrainOccupancyRouteSegmentStates,
  getSignalEquipmentLabel,
  getSignalRouteLabels,
} from './screens/line-map/lineMapRouteState'
import { TRAIN_ROUTE_RENDER_STEPS } from './screens/line-map/trainMovementRoutes'
import { hasSignalRouteCommand } from './screens/line-map/signalRouteCommands'
import {
  getTrainRouteStepFromTrainOccupancyOrLineMap,
} from './screens/line-map/trainRoutePlaybackState'
import { warnLineMapRouteValidationIssues } from './screens/line-map/routeValidation'
import { clearTimetableGuideRouteState } from './screens/line-map/timetableRouteStateCleanup'
import {
  createTimetableRouteDiagnostics,
  createTimetableRouteDiagnosticsSummary,
} from './screens/line-map/timetableDiagnostics'
import LineMapMonitorDom from './screens/line-map/LineMapDom'
import useTimetablePlaybackScheduler from './screens/line-map/useTimetablePlaybackScheduler'
import AlarmsScreen from './screens/AlarmsScreen'
import TimetableScreen from './screens/TimetableScreen'
import { isManualDestinationSelection } from './session-commands/lineMapCommands'
import { getServerControlledTrainIds, isTrainMovingNow } from './training-scenarios/trainMovement'
import { serverNowMs } from './serverTime'
import type { PublicUser } from './accounts'
import { getMonitorCommandBlockedReason } from './session-commands/runGuards'
import type { ItamaStep, SessionActor, SessionCommand } from './session-commands/types'
import { UNAVAILABLE_REASON } from './commandResult'
import type { CommandOutcome } from './commandResult'
import { useCommandResult } from './useCommandResult'
import { getWrongChoiceAlert, parseWrongChoiceReason } from './training-scenarios/wrongChoiceAlerts'
import type { WrongChoiceAlert as WrongChoiceAlertLines } from './training-scenarios/wrongChoiceAlerts'
import type { MonitorLaunchRequest, ScreenRegistration } from './sessionClient'
import {
  getAlarmBannerRows,
  getAlarmSummaryCounts,
  getTimetablePlaybackTrainIdSet,
} from './sessionState'
import { useOccSession } from './useOccSession'
import type { DispatchSessionCommand, SimulateSession } from './useOccSession'
import { getTimetableClockNow, getTimetableClockSeconds } from './timetableClockState'
import { getTrainingScenarioDefinition } from './trainingScenarios'
import { isRecoveryScenarioKind, isTrainActionNeeded } from './training-scenarios/actionNeeded'
import { isTimedLesson } from './training-scenarios/timedLesson'
import {
  SCENARIO_SALOON_DOORS_OPEN_STATUS,
  areScenarioTrainSaloonDoorsClosing,
  areScenarioTrainSaloonDoorsOpen,
  areTrainDoorsStandingOpen,
  getTrainDisplaySpeedKph,
} from './components/train-control/scenarioTrainDisplay'
import LoginPage from './screens/LoginPage'
import SignInPage, { AccessNotice, ChoosePasswordPage, WaitingPage } from './screens/SignInPage'
import MonitorLock, { MonitorOverlay } from './components/MonitorLock'
import { CONNECTING_TEXT, getMonitorOverlayVariant, getMonitorOverlayView, isMonitorOverlayShown } from './monitorLock'
import type { MonitorName } from './monitorLock'
import ConfirmDialog from './components/ConfirmDialog'
import { isRunActive } from './session-commands/runGuards'
import TrainingCoach from './components/TrainingCoach'
import ScenarioMessagePrompt from './components/ScenarioMessagePrompt'
import { useCommandFeedback } from './components/useCommandFeedback'
import type { TrainingAid } from './trainingAids'
import { exerciseApi } from './exerciseClient'
import { getWindowExercise, openMonitorWindow, releaseMonitorWindowName } from './occMonitors'
import { getRunId } from './history'
import { getSessionId } from './sessionCode'
import { getRunWindowsKey } from './runWindows'
import { useAuth } from './useAuth'
import type {
  AppRoute,
  LineMapRuntimeState,
  OccSessionState,
  TimetableClockState,
  RouteControlMode,
  RouteFleetStatus,
  TrainCommand,
  TrainReadinessMode,
  TrainState,
} from './types'

const NO_ROUTE_FLEET_STATUSES: Readonly<Record<string, RouteFleetStatus>> = {}

const IosModulesScreen = lazy(() => import('./screens/IosModulesScreen'))
const ReportScreen = lazy(() => import('./screens/ReportScreen'))
const TraineeScreen = lazy(() => import('./screens/TraineeScreen'))
const PeopleScreen = lazy(() => import('./screens/PeopleScreen'))
const HistoryScreen = lazy(() => import('./screens/HistoryScreen'))
const ProgressScreen = lazy(() => import('./screens/ProgressScreen'))

if (import.meta.env.DEV) {
  warnLineMapRouteValidationIssues()
}

const NO_ROUTE_CONTROL_MODES: Record<string, RouteControlMode> = {}

function toManualArrivalDestination(selection: TrainTimeSelection | undefined) {
  if (!selection || !isManualDestinationSelection(selection)) {
    return undefined
  }

  return {
    ...selection,
    kind: 'arrival' as const,
  }
}

type SignalMenuState = {
  signal: LineMapSignalData
  x: number
  y: number
}

// viewWidth: the map units the window shows across (it fills the browser width).
function clampPan(value: number, viewWidth: number) {
  return Math.min(getLineMapPanMax(viewWidth), Math.max(0, value))
}

function snapLineMapPan(value: number, viewWidth: number) {
  const clamped = clampPan(value, viewWidth)
  const stops = getLineMapPanStops(viewWidth)

  return stops.reduce((closest, pan) => (
    Math.abs(pan - clamped) < Math.abs(closest - clamped) ? pan : closest
  ), stops[0])
}

// The section view (as the pan arrows give) that shows world x nearest the middle.
function lineMapPanShowing(x: number, viewWidth: number) {
  const stops = getLineMapPanStops(viewWidth)
  const distance = (pan: number) => Math.abs(x - (pan + viewWidth / 2))

  return stops.reduce((best, pan) => (distance(pan) < distance(best) ? pan : best), stops[0])
}

function getCurrentRoute(): AppRoute {
  const path = window.location.pathname as AppRoute
  if (
    path === '/login' ||
    path === '/screen/alarms' ||
    path === '/screen/line-map' ||
    path === '/screen/timetable' ||
    path === '/ios' ||
    path === '/ios/modules' ||
    path === '/ios/scenarios' ||
    path === '/ios/assessment' ||
    path === '/session/join' ||
    path === '/report' ||
    path === '/admin' ||
    path === '/history' ||
    path === '/progress'
  ) {
    return path
  }

  return '/'
}

// Routes that should register as active backend participants in the OCC training session.
const screenRegistrationByRoute: Partial<Record<AppRoute, ScreenRegistration>> = {
  '/ios/modules': { label: 'Trainer Console', role: 'IOS', route: '/ios/modules' },
  '/report': { label: 'Post-Session Report', role: 'REPORT', route: '/report' },
  '/screen/alarms': { label: 'Monitor 01 - Alarms', role: 'ALARM', route: '/screen/alarms' },
  '/screen/line-map': { label: 'Monitor 02 - Line Map', role: 'LINE_MAP', route: '/screen/line-map', wantsSimulation: true },
  '/screen/timetable': { label: 'Monitor 03 - Timetable', role: 'TIMETABLE', route: '/screen/timetable' },
  '/session/join': { label: 'Trainee', role: 'LOBBY', route: '/session/join' },
}

const TRAINER_ROUTES = new Set<AppRoute>(['/ios', '/ios/modules', '/ios/scenarios', '/ios/assessment', '/report', '/admin'])
// Pages that show the live session and so need its event stream (OCC-20):
// each stream holds one of the browser's six connections to the server.
// The console follows each exercise itself, so it is not here.
const SESSION_ROUTES = new Set<AppRoute>(['/screen/alarms', '/screen/line-map', '/screen/timetable', '/session/join', '/report'])
// The monitors show only the server's session: until they have it their
// overlay says so, and nothing on them can be clicked.
const MONITOR_BY_ROUTE: Partial<Record<AppRoute, MonitorName>> = {
  '/screen/alarms': 'ALARMS',
  '/screen/line-map': 'LINE_MAP',
  '/screen/timetable': 'TIMETABLE',
}

// ?session=<code or id>: the exercise a monitor or report shows. Without it a page
// shows the signed-in trainee's own exercise, otherwise Exercise 1.
function getRequestedSession() {
  return new URLSearchParams(window.location.search).get('session')
}

// Without a backend there are no accounts: the page's role comes from its address.
const LOCAL_TRAINEE: PublicUser = { admin: false, createdAt: '', disabled: false, id: 'local-trainee', name: 'Trainee', role: 'trainee' }

function getLocalActor(route: AppRoute): SessionActor {
  return TRAINER_ROUTES.has(route) ? { name: 'Trainer', role: 'trainer' } : LOCAL_TRAINEE
}

// Where a signed-in person lands: there is no start page in between (M5).
function getHomeRoute(user: PublicUser): AppRoute {
  return user.role === 'trainer' ? '/ios/modules' : '/session/join'
}

function getHomeLabel(user: PublicUser) {
  return user.role === 'trainer' ? 'Go to Console' : 'Go to My session'
}

function App() {
  const [route, setRoute] = useState<AppRoute>(getCurrentRoute)
  const [sessionRef, setSessionRef] = useState(getRequestedSession)
  const auth = useAuth()
  const user = auth.state.status === 'signed-in' ? auth.state.user : null
  // Until a required new password is chosen, the server answers nothing else.
  const token = auth.state.status === 'signed-in' && !auth.state.user.mustChangePassword ? auth.state.token : null
  const getActor = useCallback((): SessionActor => (
    user ? { id: user.id, name: user.name, role: user.role } : getLocalActor(route)
  ), [route, user])
  const {
    claimSimulation,
    closeScreen,
    dispatch,
    linkLost,
    registerScreen,
    requestMonitorPeerLaunch,
    session,
    simulate,
    slowLink,
    subscribeMonitorLaunch,
    synced,
    unavailable,
  } = useOccSession(getActor, SESSION_ROUTES.has(route) ? token : null, auth.handleSignedOut, sessionRef)
  // The trainee monitors send through this, so the Practice coach can say why an action was refused.
  const { clearFeedback, dispatch: monitorDispatch, feedback } = useCommandFeedback(dispatch)
  // Counted for the run report; sent past the feedback wrapper as it is not a trainee action.
  const recordAidUse = useCallback((aid: TrainingAid) => void dispatch({ aid, type: 'USE_TRAINING_AID' }), [dispatch])
  // The overlay on a trainee's monitors (standby, pause, lost link, ended);
  // a trainer opening a monitor gets none. The coach hides while it shows.
  const monitorLocked = user?.role !== 'trainer' && isMonitorOverlayShown(session, linkLost)
  const monitorLock = (monitor: MonitorName) => (
    user?.role === 'trainer' ? null : <MonitorLock linkLost={linkLost} monitor={monitor} slowLink={slowLink} resultHref={user ? `/history?run=${encodeURIComponent(getRunId(getSessionId(session), session.sessionMeta.startedAt))}` : undefined} session={session} synced={synced} />
  )
  const trainingCoach = (monitor: MonitorName) => (
    monitorLocked ? null : <TrainingCoach feedback={feedback} linkLost={linkLost} lockShown={user?.role !== 'trainer'} monitor={monitor} onAidUsed={recordAidUse} onDismissFeedback={clearFeedback} session={session} />
  )
  // A monitor still connecting: the same overlay, over nothing yet.
  const monitorConnecting = (monitor: MonitorName) => (
    <MonitorOverlay view={getMonitorOverlayView({ linkLost: false, session, synced: false, unavailable, variant: getMonitorOverlayVariant(monitor) })!} />
  )
  const routeMonitor = MONITOR_BY_ROUTE[route]

  useEffect(() => {
    const handlePopState = () => {
      setRoute(getCurrentRoute())
      setSessionRef(getRequestedSession())
    }
    window.addEventListener('popstate', handlePopState)
    return () => window.removeEventListener('popstate', handlePopState)
  }, [])

  // A tab that was a monitor gives up the monitor's window name on any other
  // page, so opening that monitor never takes this tab over.
  useEffect(() => {
    releaseMonitorWindowName()
  }, [route, sessionRef])

  // The role this window last told the server it shows.
  const registeredRoleRef = useRef<ScreenRegistration['role'] | null>(null)

  useEffect(() => {
    const registration = screenRegistrationByRoute[route]
    const previousRole = registeredRoleRef.current

    registeredRoleRef.current = registration?.role ?? null

    // Leaving a monitor page (Exit, or another page in this window) closes
    // that monitor at once (OCC-08), before this window shows another.
    const closed = previousRole && previousRole !== registration?.role ? closeScreen() : Promise.resolve()

    if (!registration) {
      return undefined
    }

    void closed.then(() => registerScreen(registration))

    const heartbeat = window.setInterval(() => registerScreen(registration), 15000)

    return () => window.clearInterval(heartbeat)
  }, [closeScreen, registerScreen, route, token])

  // Closing the window (or reloading it) closes its monitor at once.
  useEffect(() => {
    const handlePageHide = () => {
      if (registeredRoleRef.current) {
        void closeScreen()
      }
    }

    window.addEventListener('pagehide', handlePageHide)

    return () => window.removeEventListener('pagehide', handlePageHide)
  }, [closeScreen])

  const navigate = (nextRoute: AppRoute, search = '') => {
    window.history.pushState(null, '', `${nextRoute}${search}`)
    setRoute(nextRoute)
    setSessionRef(getRequestedSession())
  }

  // A monitor or the trainee page tells the server it is closed while the
  // sign-in still works, then signs out (no refused request on the way out).
  const signOutNow = () => {
    const closing = registeredRoleRef.current ? closeScreen() : Promise.resolve()

    registeredRoleRef.current = null
    void closing.catch(() => undefined).then(() => {
      void auth.signOut()
      navigate('/')
    })
  }
  // A trainee in a running or paused lesson is asked first (R10): signing out
  // pauses the lesson and closes their monitors. Their exercise is this page's
  // session on the trainee page, or asked of the server on My runs.
  const [askSignOut, setAskSignOut] = useState(false)
  const signOut = () => {
    if (user?.role !== 'trainee') {
      signOutNow()
      return
    }

    const inLesson = (current: OccSessionState) => isRunActive(current) && current.trainees.some((trainee) => trainee.email === user.id)

    if (SESSION_ROUTES.has(route)) {
      if (inLesson(session)) setAskSignOut(true)
      else signOutNow()
      return
    }

    void exerciseApi.mine()
      .then(({ session: mine }) => (inLesson(mine) ? setAskSignOut(true) : signOutNow()))
      .catch(() => signOutNow())
  }
  const signOutConfirm = askSignOut && user?.role === 'trainee' ? (
    <ConfirmDialog
      onCancel={() => setAskSignOut(false)}
      request={{
        confirmLabel: 'Sign out',
        onConfirm: signOutNow,
        text: 'The lesson pauses until you sign in again and open your monitors.',
        title: 'Sign out during the lesson?',
      }}
    />
  ) : null

  const homeRoute = user ? getHomeRoute(user) : null
  const atStart = route === '/' || route === '/login'

  // "/" (a bookmark, or the address typed) opens the person's own page (M5):
  // the route is set while rendering, so no blank page shows first...
  if (homeRoute && atStart) {
    setRoute(homeRoute)
  }

  // ...and the address bar follows, without a step to go Back to.
  useEffect(() => {
    if (homeRoute && route === homeRoute && (window.location.pathname === '/' || window.location.pathname === '/login')) {
      window.history.replaceState(null, '', `${homeRoute}${window.location.search}`)
    }
  }, [homeRoute, route])

  // Checking the sign-in with the server: the page says so, never blank.
  if (auth.state.status === 'loading') {
    return routeMonitor ? monitorConnecting(routeMonitor) : <WaitingPage text={CONNECTING_TEXT} />
  }

  // Every page needs a signed-in account when there is a training server.
  if (auth.state.status !== 'local' && !user) {
    return (
      <SignInPage
        message={auth.state.status === 'signed-out' ? auth.state.message : undefined}
        needsSetup={auth.state.status === 'needs-setup'}
        onRetry={auth.reload}
        onSetup={auth.setup}
        onSignIn={auth.signIn}
        onSignedIn={(signedIn, firstRun) => {
          // A new host: the admin goes on to add people (set-up step 2).
          if (firstRun) {
            navigate('/admin')
          } else if (atStart) {
            navigate(getHomeRoute(signedIn))
          }
        }}
        unreachable={auth.state.status === 'unreachable'}
      />
    )
  }

  if (user?.mustChangePassword) {
    return <ChoosePasswordPage onChange={auth.changePassword} onSignOut={signOut} />
  }

  // On its way to the person's own page (above).
  if (user && atStart) {
    return null
  }

  const accessNotice = (signedIn: PublicUser, text: string) => (
    <AccessNotice homeLabel={getHomeLabel(signedIn)} onHome={() => navigate(getHomeRoute(signedIn))} onSignOut={signOut} text={text} user={signedIn} />
  )

  if (user && TRAINER_ROUTES.has(route) && user.role !== 'trainer') {
    return accessNotice(user, 'The Trainer Console, reports and people are for trainers.')
  }

  if (route === '/admin') {
    return user?.admin
      ? <Suspense fallback={null}><PeopleScreen onAccountChanged={auth.updateUser} onNavigate={navigate} onSignOut={signOut} user={user} /></Suspense>
      : user
        ? accessNotice(user, 'Only an admin trainer can manage people.')
        : <LoginPage onNavigate={navigate} />
  }

  // History and progress need accounts; trainees see only their own (the server enforces it).
  if (route === '/history' || route === '/progress') {
    if (!user) {
      return <LoginPage onNavigate={navigate} />
    }

    return (
      <Suspense fallback={null}>
        {route === '/history'
          ? <HistoryScreen onNavigate={navigate} onSignOut={signOut} user={user} />
          : <ProgressScreen onNavigate={navigate} onSignOut={signOut} user={user} />}
        {signOutConfirm}
      </Suspense>
    )
  }

  if (route === '/session/join' && user?.role === 'trainer') {
    return accessNotice(user, 'Trainees join here with their own account. Sign out, then sign in as the trainee.')
  }

  if (routeMonitor && !synced) {
    return monitorConnecting(routeMonitor)
  }

  if (route === '/screen/line-map') {
    return (
      <OperatorNameContext.Provider value={user?.id ?? ''}>
        <LineMapScreen
          onNavigate={navigate}
          requestMonitorPeerLaunch={requestMonitorPeerLaunch}
          claimSimulation={claimSimulation}
          dispatch={monitorDispatch}
          session={session}
          simulate={simulate}
          subscribeMonitorLaunch={subscribeMonitorLaunch}
        />
        <ScenarioMessagePrompt dispatch={monitorDispatch} session={session} />
        {trainingCoach('LINE_MAP')}
        {monitorLock('LINE_MAP')}
      </OperatorNameContext.Provider>
    )
  }

  if (route === '/screen/alarms') {
    return (
      <OperatorNameContext.Provider value={user?.id ?? ''}>
        <AlarmsScreen dispatch={monitorDispatch} onNavigate={navigate} session={session} />
        {trainingCoach('ALARMS')}
        {monitorLock('ALARMS')}
      </OperatorNameContext.Provider>
    )
  }

  if (route === '/screen/timetable') {
    return (
      <OperatorNameContext.Provider value={user?.id ?? ''}>
        <TimetableScreen dispatch={monitorDispatch} onNavigate={navigate} session={session} />
        {trainingCoach('TIMETABLE')}
        {monitorLock('TIMETABLE')}
      </OperatorNameContext.Provider>
    )
  }

  // The Trainer Console replaced the IOS window, Scenario setup and the rubric page;
  // their old addresses open the console so bookmarks keep working.
  if (route === '/ios' || route === '/ios/modules' || route === '/ios/scenarios' || route === '/ios/assessment') {
    return (
      <Suspense fallback={null}>
        <IosModulesScreen
          getActor={getActor}
          onNavigate={navigate}
          onSignOut={signOut}
          onSignedOut={auth.handleSignedOut}
          token={token}
          user={user}
        />
      </Suspense>
    )
  }

  if (route === '/session/join') {
    return (
      <Suspense fallback={null}>
        <TraineeScreen
          dispatch={dispatch}
          offline={!user}
          onJoin={user ? exerciseApi.join : undefined}
          onNavigate={navigate}
          onSignOut={signOut}
          session={session}
          user={user ?? LOCAL_TRAINEE}
        />
        {signOutConfirm}
      </Suspense>
    )
  }

  if (route === '/report') {
    return (
      <Suspense fallback={null}>
        <ReportScreen onNavigate={navigate} onSignOut={signOut} session={session} user={user} />
      </Suspense>
    )
  }

  return <LoginPage onNavigate={navigate} />
}

function LineMapScreen({
  claimSimulation,
  dispatch,
  onNavigate,
  requestMonitorPeerLaunch,
  session,
  simulate,
  subscribeMonitorLaunch,
}: {
  claimSimulation: (label: string) => Promise<boolean>
  dispatch: DispatchSessionCommand
  onNavigate: (route: AppRoute) => void
  requestMonitorPeerLaunch: () => string
  session: OccSessionState
  simulate: SimulateSession
  subscribeMonitorLaunch: (subscriber: (request: MonitorLaunchRequest) => void) => () => void
}) {
  useDocumentTitle('Monitor 02 Line Map')

  const [monitorLaunchStatus, setMonitorLaunchStatus] = useState('Peer monitors ready')
  const simulationOwner = session.sessionMeta.simulationOwner

  // One Line Map per session runs the timetable traffic; the server chooses
  // which (the trainee's own during a run). A free one is offered at once.
  useEffect(() => {
    if (!simulationOwner) {
      void claimSimulation('Monitor 02 - Line Map')
    }
  }, [claimSimulation, simulationOwner])
  const handledLaunchIdsRef = useRef(new Set<string>())
  const requestedLaunchRef = useRef(false)

  // Monitor 02 is the operator's main control screen, so it can launch the
  // peer monitor layout.
  const sessionId = getSessionId(session)
  const openPeerMonitorWindows = useCallback((targets: MonitorLaunchRequest['targets']) => {
    // A Line Map opened for one exercise (?session=) opens that exercise's
    // windows; one already open is brought forward, not reloaded.
    const exercise = getWindowExercise()
    const blockedTargets = targets.filter((target) => !openMonitorWindow(target, exercise))

    if (blockedTargets.length) {
      setMonitorLaunchStatus('Tabs/Pop-ups blocked: use button')
      return
    }

    setMonitorLaunchStatus('Alarms + Timetable opened')
  }, [])

  const launchPeerMonitors = useCallback(() => {
    const launchId = requestMonitorPeerLaunch()

    if (launchId) {
      handledLaunchIdsRef.current.add(launchId)
    }

    openPeerMonitorWindows(['/screen/alarms', '/screen/timetable'])
  }, [openPeerMonitorWindows, requestMonitorPeerLaunch])

  useEffect(() => subscribeMonitorLaunch((request) => {
    if (request.originRoute !== '/screen/line-map' || handledLaunchIdsRef.current.has(request.launchId)) {
      return
    }

    if (request.sessionId && request.sessionId !== sessionId) {
      return
    }

    handledLaunchIdsRef.current.add(request.launchId)
    openPeerMonitorWindows(request.targets)
  }), [openPeerMonitorWindows, sessionId, subscribeMonitorLaunch])

  useEffect(() => {
    if (requestedLaunchRef.current) {
      return undefined
    }

    requestedLaunchRef.current = true
    let attempts = 0
    let retryTimer: number | undefined

    const requestLaunch = () => {
      attempts += 1
      const launchId = requestMonitorPeerLaunch()

      if (!launchId && attempts < 10) {
        retryTimer = window.setTimeout(requestLaunch, 120)
      }
    }

    retryTimer = window.setTimeout(requestLaunch, 0)

    return () => {
      if (retryTimer) {
        window.clearTimeout(retryTimer)
      }
    }
  }, [requestMonitorPeerLaunch])

  return (
    <MonitorWorkspace
      extraActions={(
        <>
          <span className="monitor-peer-status">{monitorLaunchStatus}</span>
          <button type="button" onClick={launchPeerMonitors}>Open 01 + 03</button>
        </>
      )}
      monitorLabel="MONITOR 02 - LINE MAP"
      onNavigate={onNavigate}
      scadaFirst
      session={session}
      title="Line Map Monitor"
    >
      <MonitorCanvas
        dispatch={dispatch}
        onNavigate={onNavigate}
        session={session}
        simulate={simulate}
      />
    </MonitorWorkspace>
  )
}

function ItamaStatusPanel({
  onAcknowledge,
  onClose,
  train,
}: {
  // Resolves with the server's answer.
  onAcknowledge: () => Promise<CommandOutcome>
  onClose: () => void
  train: TrainState
}) {
  const popupDrag = usePopupDrag()
  const command = useCommandResult()
  const trainRef = `EMU/${train.id}/TRN/XXXXXXXX`
  const nearestPlatform = platformData.reduce((closest, platform) => (
    Math.abs(platform.x - train.x) < Math.abs(closest.x - train.x) ? platform : closest
  ))
  const statusText = train.status === 'HOLD'
    ? 'Train readiness mode request'
    : train.status === 'WAIT'
      ? 'Route command not confirmed'
      : 'ITAMA status normal'

  return (
    <div
      className="line-map-popup-window line-map-popup-window--itama"
      onContextMenu={(event) => event.preventDefault()}
      onPointerDown={(event) => event.stopPropagation()}
      style={{ left: 318, top: 510, width: 560, ...popupDrag.style }}
    >
      <div className="line-map-popup-titlebar" {...popupDrag.titleBarProps}>
        <span>Inspecting: {trainRef} CRT TR 0032 27/02</span>
        <button type="button" onClick={onClose}>x</button>
      </div>
      <div className="line-map-popup-body">
        <div className="line-map-popup-side">
          {['Information', 'PTI Initialis...', 'Departure', 'Train Hold', 'Train Readiness Request', 'ITAMA AM/CAT Auto...'].map((label) => (
            <button disabled key={label} title={UNAVAILABLE_REASON} type="button">{label}</button>
          ))}
        </div>
        <div className="line-map-popup-main">
          <strong>Train {train.id}</strong>
          <div className="line-map-popup-fieldset">
            <span>Information area</span>
            <small>Train readiness and command state shown for operator reference.</small>
            <dl>
              <dt>Station</dt>
              <dd>{nearestPlatform.code}</dd>
              <dt>Status</dt>
              <dd>{statusText}</dd>
            </dl>
          </div>
          <label className="line-map-popup-status">
            <span>Status</span>
            <output>{command.result.state === 'idle' ? <>{statusText}<br />Command not confirmed</> : command.text}</output>
          </label>
          <div className="line-map-popup-actions">
            <button disabled title={UNAVAILABLE_REASON} type="button">Help</button>
            <button disabled={command.pending} type="button" onClick={() => void command.run('ITAMA status acknowledge', onAcknowledge)}>Apply</button>
            <button type="button" onClick={onClose}>Close</button>
          </div>
        </div>
      </div>
    </div>
  )
}

type TrainControlSubDialog =
  | 'arrival-time'
  | 'departure-time'
  | 'pti'
  | 'change-ends'
  | 'train-hold'
  | 'skip-stop'

// The inspector's clock: how long the train has been moving (for its speed),
// and the time while its scenario doors are about to close. It only ticks
// while one of those can change.
const TRAIN_INSPECTOR_TICK_MS = 500

function useTrainInspectorClock(train: TrainState, scenarioTrain: boolean, timetableClock: TimetableClockState) {
  const movementKey = isTrainMovingNow({ timetableClock }, train) ? train.id : ''
  const [clock, setClock] = useState({ movementKey: '', movingSince: 0, nowMs: 0 })
  const doorsClosing = scenarioTrain && areScenarioTrainSaloonDoorsClosing(train, getTimetableClockSeconds(timetableClock, clock.nowMs))
  const ticking = Boolean(movementKey) || doorsClosing

  useEffect(() => {
    if (!ticking) {
      return undefined
    }

    const tick = () => {
      const nowMs = serverNowMs()

      setClock((current) => (
        current.movementKey === movementKey
          ? { ...current, nowMs }
          : { movementKey, movingSince: nowMs, nowMs }
      ))
    }
    const timeoutId = window.setTimeout(tick, 0)
    const intervalId = window.setInterval(tick, TRAIN_INSPECTOR_TICK_MS)

    return () => {
      window.clearTimeout(timeoutId)
      window.clearInterval(intervalId)
      // The next movement builds its speed up from the start again.
      setClock((current) => ({ ...current, movementKey: '' }))
    }
  }, [movementKey, ticking])

  return {
    movingForMs: movementKey && clock.movementKey === movementKey ? clock.nowMs - clock.movingSince : 0,
    nowMs: clock.nowMs,
  }
}

// The inspector's four ITAMA commands: Status label and server step.
const ITAMA_COMMANDS = {
  'itama-authorised-confirmation': { label: 'ITAMA authorised confirmation request', step: 'authorised' },
  'itama-authorised-preparation': { label: 'ITAMA authorised preparation request', step: 'authorised-preparation' },
  'itama-not-authorised-confirmation': { label: 'ITAMA not authorised confirmation request', step: 'not-authorised' },
  'itama-not-authorised-preparation': { label: 'ITAMA not authorised preparation request', step: 'not-authorised-preparation' },
} as const satisfies Record<string, { label: string; step: ItamaStep }>

function TrainInspectorPanel({
  arrivalTimeSelection,
  onClose,
  onConfirmItama,
  onConfirmArrivalTime,
  onConfirmDepartureTime,
  onConfirmDoorCommand,
  onConfirmPti,
  onConfirmTrainHold,
  onConfirmReadiness,
  onOpenDetails,
  onPageChange,
  page,
  scenarioTrain,
  timetableClock,
  train,
}: {
  arrivalTimeSelection?: TrainTimeSelection
  onClose: () => void
  // Each command resolves with the server's answer (commandResult.ts).
  onConfirmItama: (step: ItamaStep) => Promise<CommandOutcome>
  onConfirmArrivalTime: (selection: TrainTimeSelection) => Promise<CommandOutcome>
  onConfirmDepartureTime: (selection: TrainTimeSelection) => Promise<CommandOutcome>
  onConfirmDoorCommand: (command: TrainDoorCommand) => Promise<CommandOutcome>
  onConfirmPti: (numbers: { scheduleNumber: string; trainNumber: string }) => Promise<CommandOutcome>
  onConfirmTrainHold: (detail: string) => Promise<CommandOutcome>
  onConfirmReadiness: (command: string) => Promise<CommandOutcome>
  onOpenDetails: () => void
  onPageChange: (page: InspectorPage) => void
  page: InspectorPage
  // The Train Launch / Withdrawal scenario train: its saloon doors follow the procedure.
  scenarioTrain: boolean
  // The session's clock: the doors close on lesson time.
  timetableClock: TimetableClockState
  train: TrainState
}) {
  const popupDrag = usePopupDrag()
  const confirmationDrag = usePopupDrag()
  const trainNumber = train.trainNumber ?? '0'
  const trainIdentityLabel = trainNumber.padStart(3, '0')
  const scheduleNumber = train.scheduleNumber ?? '0'
  const trainRef = `EMU/${train.id}/TRN/XXXXXXXX`
  const nearestPlatform = platformData.reduce((closest, platform) => (
    Math.abs(platform.x - train.x) < Math.abs(closest.x - train.x) ? platform : closest
  ))
  const currentDirection = getTrainServiceDirectionLabel(train)
  const baseReadinessMode = getTrainReadinessMode(train)
  // What the server last confirmed (with this window's own command shown at
  // once while it is on its way): nothing here is kept on this screen alone.
  const itamaStatus = getTrainItamaStatusValue(train)
  const isItamaAuthorisedPreparationConfirmed = train.itamaAuthorisedPreparationConfirmed === true
  const isItamaNotAuthorisedPreparationConfirmed = train.itamaNotAuthorisedPreparationConfirmed === true
  const [readinessSelection, setReadinessSelection] = useState<{
    baseMode: TrainReadinessMode
    trainId: string
    value: string
  } | null>(null)
  const [doorRequest, setDoorRequest] = useState('')
  const [statusNote, setStatusNote] = useState('')
  const [activeTrainControlDialog, setActiveTrainControlDialog] = useState<TrainControlSubDialog | null>(null)
  const inspectorScrollRef = useRef<HTMLDivElement>(null)
  const [inspectorScroll, setInspectorScroll] = useState({
    clientHeight: 1,
    clientWidth: 1,
    left: 0,
    scrollHeight: 1,
    scrollWidth: 1,
    top: 0,
  })
  const [confirmationCommand, setConfirmationCommand] = useState<{
    attribute: string
    command: string
    kind:
      | 'itama-authorised-preparation'
      | 'itama-authorised-confirmation'
      | 'itama-not-authorised-preparation'
      | 'itama-not-authorised-confirmation'
      | 'door-command'
      | 'readiness-command'
    doorCommand?: TrainDoorCommand
  } | null>(null)
  const command = useCommandResult()
  const activeReadinessSelection = readinessSelection?.trainId === train.id
    && readinessSelection.baseMode === baseReadinessMode
    ? readinessSelection.value
    : null
  const readiness = activeReadinessSelection ?? ''
  const readinessInfoValue = getTrainReadinessDisplayValue({ readinessMode: baseReadinessMode })
  const isItamaGranted = itamaStatus === 'GRANTED'
  const isAuthorisedCommandSideAvailable = !isItamaGranted
  const isNotAuthorisedCommandSideAvailable = isItamaGranted
  // One command at a time: the next waits for the server's answer.
  const commandPending = command.pending
  const canRequestItamaAuthorisedPreparation = isAuthorisedCommandSideAvailable
    && !isItamaAuthorisedPreparationConfirmed && !commandPending
  const canRequestItamaAuthorisedConfirmation = isAuthorisedCommandSideAvailable
    && isItamaAuthorisedPreparationConfirmed && !commandPending
  const canRequestItamaNotAuthorisedPreparation = isNotAuthorisedCommandSideAvailable
    && !isItamaNotAuthorisedPreparationConfirmed && !commandPending
  const canRequestItamaNotAuthorisedConfirmation = isNotAuthorisedCommandSideAvailable
    && isItamaNotAuthorisedPreparationConfirmed && !commandPending
  const doorFailureState = getTrainDoorFailureState(train)
  const doorFaultActive = getTrainDoorFaultDisplayValue(doorFailureState) === 'YES'
  const { nowMs, movingForMs } = useTrainInspectorClock(train, scenarioTrain, timetableClock)
  const scenarioDoorsOpen = scenarioTrain && !doorFaultActive && areScenarioTrainSaloonDoorsOpen(train, getTimetableClockSeconds(timetableClock, nowMs || serverNowMs()))
  const doorSummaryStatus = scenarioDoorsOpen
    ? SCENARIO_SALOON_DOORS_OPEN_STATUS
    : getTrainDoorSummaryStatus(doorFailureState)
  const doorIsolationStatus = getTrainDoorIsolationStatus(doorFailureState)

  // The Status field: the last command's answer, or what was just selected.
  const showStatus = (message: string) => {
    command.reset()
    setStatusNote(message)
  }
  const statusMessage = command.result.state === 'idle' ? statusNote : command.text

  // Sends one command through the shared handler: Pending, then the server's
  // answer. Resolves with that answer, so a dialog closes only on acceptance.
  const runCommand = (label: string, send: () => Promise<CommandOutcome>) => command.run(label, send)

  const closeTrainControlDialog = () => setActiveTrainControlDialog(null)

  const openTrainControlDialog = (dialog: TrainControlSubDialog, status: string) => {
    setConfirmationCommand(null)
    setActiveTrainControlDialog(dialog)
    showStatus(status)
  }

  const openTrainTimeDialog = (kind: 'arrival' | 'departure') => {
    openTrainControlDialog(
      kind === 'arrival' ? 'arrival-time' : 'departure-time',
      `${kind === 'arrival' ? 'Arrival' : 'Departure'} time selected`,
    )
  }

  const openPtiDialog = () => {
    openTrainControlDialog('pti', 'PTI initialisation selected')
  }

  const openChangeEndsDialog = () => {
    openTrainControlDialog('change-ends', 'Change of ends request selected')
  }

  const openTrainHoldDialog = () => {
    openTrainControlDialog('train-hold', 'Train hold selected')
  }

  const openSkipStopDialog = () => {
    openTrainControlDialog('skip-stop', 'Skip stop selected')
  }

  const updateInspectorScroll = useCallback(() => {
    const scrollArea = inspectorScrollRef.current

    if (!scrollArea) {
      return
    }

    setInspectorScroll({
      clientHeight: Math.max(1, scrollArea.clientHeight),
      clientWidth: Math.max(1, scrollArea.clientWidth),
      left: scrollArea.scrollLeft,
      scrollHeight: Math.max(1, scrollArea.scrollHeight),
      scrollWidth: Math.max(1, scrollArea.scrollWidth),
      top: scrollArea.scrollTop,
    })
  }, [setInspectorScroll])

  const setInspectorScrollPosition = useCallback(
    (axis: 'vertical' | 'horizontal', nextValue: number) => {
      const scrollArea = inspectorScrollRef.current

      if (!scrollArea) {
        return
      }

      if (axis === 'vertical') {
        scrollArea.scrollTop = Math.max(0, Math.min(nextValue, scrollArea.scrollHeight - scrollArea.clientHeight))
      } else {
        scrollArea.scrollLeft = Math.max(0, Math.min(nextValue, scrollArea.scrollWidth - scrollArea.clientWidth))
      }

      updateInspectorScroll()
    },
    [updateInspectorScroll],
  )

  useEffect(() => {
    const scrollArea = inspectorScrollRef.current

    if (!scrollArea) {
      return
    }

    scrollArea.scrollTop = 0
    scrollArea.scrollLeft = 0
    updateInspectorScroll()
  }, [page, train.id, updateInspectorScroll])

  useEffect(() => {
    const scrollArea = inspectorScrollRef.current

    if (!scrollArea || typeof ResizeObserver === 'undefined') {
      return undefined
    }

    const observer = new ResizeObserver(updateInspectorScroll)
    observer.observe(scrollArea)

    return () => observer.disconnect()
  }, [updateInspectorScroll])

  const renderTab = (targetPage: InspectorPage, label: string) => (
    <button
      className={`train-inspector-tab ${page === targetPage ? 'is-active' : ''}`}
      onClick={() => onPageChange(targetPage)}
      type="button"
    >
      {targetPage === 'control' ? (
        <img alt="" className="train-inspector-tab__control-icon" src={controlTabIcon} />
      ) : (
        <span
          className={`train-inspector-tab__icon ${
            targetPage === 'tag' ? 'train-inspector-tab__icon--tag' : 'train-inspector-tab__icon--information'
          }`}
        />
      )}
      {label}
    </button>
  )

  const requestItamaCommand = (
    attribute: string,
    kind:
      | 'itama-authorised-preparation'
      | 'itama-authorised-confirmation'
      | 'itama-not-authorised-preparation'
      | 'itama-not-authorised-confirmation',
  ) => {
    setConfirmationCommand({
      attribute,
      command: 'OK',
      kind,
    })
  }

  const requestDoorCommand = (request: string) => {
    setDoorRequest(request)

    if (!request) {
      setConfirmationCommand(null)
      return
    }

    const doorCommand = getTrainDoorCommandFromRequest(request)

    if (!doorCommand) {
      setConfirmationCommand(null)
      return
    }

    if (!getAllowedTrainDoorCommands(doorFailureState).includes(doorCommand)) {
      // Refused here, nothing sent: the request shows the last confirmed state.
      setDoorRequest('')
      setConfirmationCommand(null)
      showStatus(getTrainDoorCommandRejectionMessage(doorFailureState, doorCommand))
      return
    }

    setConfirmationCommand({
      attribute: 'Train Door Open/Close Request',
      command: getTrainDoorCommandValue(doorCommand),
      doorCommand,
      kind: 'door-command',
    })
  }

  const handleReadinessChange = (nextReadiness: string) => {
    setReadinessSelection({
      baseMode: baseReadinessMode,
      trainId: train.id,
      value: nextReadiness,
    })

    const readinessCommand = nextReadiness.toUpperCase()

    setConfirmationCommand({
      attribute: 'Train Readiness Request',
      command: readinessCommand,
      kind: 'readiness-command',
    })
    showStatus(`Train readiness request ${readinessCommand} selected`)
  }

  const cancelCommand = () => {
    if (confirmationCommand?.kind === 'readiness-command') {
      setReadinessSelection(null)
    }

    setConfirmationCommand(null)
  }

  // Confirm closes the confirmation at once (no second send); the Status
  // field shows Pending, then the server's answer. On a refusal the screen
  // keeps what the server last confirmed.
  const confirmCommand = () => {
    const pending = confirmationCommand

    if (!pending || command.pending) {
      return
    }

    setConfirmationCommand(null)

    if (pending.kind === 'door-command') {
      const doorCommand = pending.doorCommand

      if (doorCommand) {
        void runCommand(`${getTrainDoorCommandLabel(doorCommand)} request`, () => onConfirmDoorCommand(doorCommand)).then((outcome) => {
          if (!outcome.accepted) {
            setDoorRequest('')
          }
        })
      }

      return
    }

    if (pending.kind === 'readiness-command') {
      setReadinessSelection(null)
      void runCommand(`Train readiness request ${pending.command}`, () => onConfirmReadiness(pending.command))
      return
    }

    const itama = ITAMA_COMMANDS[pending.kind]

    void runCommand(itama.label, () => onConfirmItama(itama.step))
  }

  // OCC-11: location from the rail the train occupies, the planned destination
  // from the issued Arrival Time, times from events; empty when unknown.
  const stationaryPlatform = getTrainStationaryPlatform(train)
  const plannedArrivalPlatform = arrivalTimeSelection?.platformSiding ?? stationaryPlatform
  const departurePlatform = getTrainDeparturePlatform(train)
  const trainHoldStatus = train.status === 'HOLD' ? 'REQUESTED' : 'RELEASED'
  const trainHoldValue = train.status === 'HOLD' ? 'APPLIED' : 'NOT APPLIED'
  const trainSpeed = String(getTrainDisplaySpeedKph(train.isMoving, movingForMs))
  const actionNeeded = isTrainActionNeeded(train, doorFaultActive)
  const computedDirection = currentDirection === 'NB' ? 'TO NORTH DIR' : 'TO SOUTH DIR'
  const trainInfoRows: Array<{
    disabled?: boolean
    label: string
    tone?: 'blue' | 'green' | 'red'
    value: string
  }> = [
    { label: 'Train number', value: trainNumber },
    { label: 'Schedule number, given by ATC', value: scheduleNumber },
    { label: 'Train Readiness State', value: train.status === 'HOLD' ? 'AUTO HOLD' : 'AUTO MODE' },
    { label: 'Train Readiness Mode: Manual', value: 'NONE' },
    { label: 'Train Readiness Mode: Auto', value: readinessInfoValue },
    { label: 'Train ITAMA Status', tone: itamaStatus === 'NOT GRANTED' ? 'red' : 'green', value: itamaStatus },
    { label: 'Action Needed (from operator for recovery)', tone: actionNeeded ? 'red' : 'green', value: actionNeeded ? 'YES' : 'NO' },
    { label: 'Train Emergency Brake', value: train.status === 'HOLD' || doorFaultActive ? 'APPLIED' : 'NOT APPLIED' },
    { label: 'Status of train hold request', tone: train.status === 'HOLD' ? 'green' : 'blue', value: trainHoldStatus },
    { label: 'Train hold', value: trainHoldValue },
    { label: 'Physical car number of the half-train/loco host ATC', value: '58' },
    { label: 'Physical car number of the half-train/loco host cab', value: '58' },
    { label: 'Availability', value: 'AVAILABLE' },
    { label: 'State of Train Localisation', value: 'LOCALISED' },
    { label: 'Speed of the train (Kph)', value: trainSpeed },
    { label: 'Train Saloon Doors Summary Status', tone: doorFaultActive ? 'red' : 'green', value: doorSummaryStatus },
    { label: 'Train Detrainment Doors Summary Status', value: 'CLOSED/LOCKED' },
    { label: 'Train Door Isolation Status', value: doorIsolationStatus },
    { label: 'Emergency Brake by ATC', value: 'INACTIVE CAB' },
    { label: 'Train creep mode', value: 'TRAIN STOP' },
    { label: 'Train Driving Mode Status', value: 'AM' },
    { label: 'Destination number, given by ATC', value: '1' },
    { label: 'Departure platform/siding name', value: departurePlatform },
    { label: 'Departure time', value: getTrainDepartureTime(train) },
    { label: 'Platform/siding name where train is stationary', value: stationaryPlatform },
    { label: 'Arrival time', value: getTrainPlannedArrivalTime(arrivalTimeSelection) },
    { label: 'Crew number, given by ATC', value: '0' },
    { label: 'Train Stalled in Interstation', value: 'NOT STALLED' },
    { label: 'Skip/stop platform/siding name', value: '' },
    { label: 'Train Skip Stop', value: 'NO' },
    { label: 'Platform/siding name for train hold', value: plannedArrivalPlatform },
    { label: 'Active Cab Auto-Test Status', value: 'NORMAL' },
    { label: 'Opposite Cab Auto-Test Status', value: 'NORMAL' },
    { label: 'On-board Communication Failure with C751A', value: 'NORMAL' },
    { label: 'On-board Communication Failure with C760', value: 'NORMAL' },
    { label: 'Trainborne ATC Communication State', value: 'TALKING' },
    { label: 'Physical car number of the half-train/locomotive', value: '57' },
    { label: 'Direction of Train Computed by ATC', value: computedDirection },
    { label: 'Train Wash Mode Status', tone: 'blue', value: '' },
  ]

  // Commands the simulator does not run: on screen as on SCADA, disabled,
  // with the reason on hover (OCC-12). Nothing here reports success.
  const renderControlDropdown = (key: string, options: readonly string[]) => (
    <ScadaDropdown disabled id={`train-control-${key}`} onChange={() => undefined} options={options} value="" />
  )

  const renderControlOkButton = () => (
    <Win98HtmlButton disabled title={UNAVAILABLE_REASON}>OK</Win98HtmlButton>
  )
  const trainTimeDialogKind = activeTrainControlDialog === 'arrival-time'
    ? 'arrival'
    : activeTrainControlDialog === 'departure-time'
      ? 'departure'
      : null

  return (
    <div
      aria-label={`Inspecting Train ${trainNumber}`}
      className="train-inspector-window"
      onContextMenu={(event) => event.preventDefault()}
      onPointerDown={(event) => event.stopPropagation()}
      style={popupDrag.style}
    >
      <div className="train-inspector-titlebar" {...popupDrag.titleBarProps}>
        Inspecting: {trainRef} &nbsp; (TRT_ - TR____{train.id.padStart(4, '0')} - 27/12)
      </div>
      <div className="train-inspector-body">
        <div className="train-inspector-train-label">Train {trainIdentityLabel}</div>
        <div className="train-inspector-tabs">
          {renderTab('information', 'Information')}
          {renderTab('control', 'Control')}
          {renderTab('tag', 'Tag')}
        </div>

        <section className="train-inspector-panel">
          <div className="train-inspector-scrollarea" onScroll={updateInspectorScroll} ref={inspectorScrollRef}>
            {page === 'information' ? (
              <div className="train-inspector-page train-inspector-page--information">
                {trainInfoRows.map((row) => (
                  <InspectorInfoRow
                    disabled={row.disabled}
                    key={row.label}
                    label={row.label}
                    tone={row.tone}
                    value={row.value}
                  />
                ))}
              </div>
            ) : null}

            {page === 'control' ? (
              <div className="train-inspector-page train-inspector-page--control">
                <fieldset className="train-inspector-fieldset">
                  <legend>CONTROL TRAIN ATC</legend>
                  <div className="train-inspector-atc">
                    <div className="train-inspector-command-grid">
                      <Win98HtmlButton onClick={openPtiDialog}>PTI Initialisation</Win98HtmlButton>
                      <Win98HtmlButton onClick={openChangeEndsDialog}>Change of Ends Request</Win98HtmlButton>
                      <Win98HtmlButton onClick={() => openTrainTimeDialog('departure')}>Departure Time</Win98HtmlButton>
                      <Win98HtmlButton onClick={() => openTrainTimeDialog('arrival')}>Arrival Time</Win98HtmlButton>
                      <Win98HtmlButton onClick={openTrainHoldDialog}>Train Hold</Win98HtmlButton>
                      <Win98HtmlButton onClick={openSkipStopDialog}>Skip Stop</Win98HtmlButton>
                    </div>
                    <div className="train-inspector-command-list">
                      <InspectorCommandRow label="Train Readiness Request">
                        <ScadaDropdown
                          id="train-readiness-request"
                          onChange={handleReadinessChange}
                          options={['Mainline service', 'Mainline off service']}
                          value={readiness}
                        />
                      </InspectorCommandRow>
                      <InspectorCommandRow disabled={!canRequestItamaAuthorisedPreparation} label="ITAMA AM/CM Authorised Preparation">
                        <Win98HtmlButton
                          disabled={!canRequestItamaAuthorisedPreparation}
                          onClick={() => requestItamaCommand('ITAMA AM/CM Authorised Preparation', 'itama-authorised-preparation')}
                        >
                          OK
                        </Win98HtmlButton>
                      </InspectorCommandRow>
                      <InspectorCommandRow disabled={!canRequestItamaAuthorisedConfirmation} label="ITAMA AM/CM Authorised Confirmation">
                        <Win98HtmlButton
                          disabled={!canRequestItamaAuthorisedConfirmation}
                          onClick={() => requestItamaCommand('ITAMA AM/CM Authorised Confirmation', 'itama-authorised-confirmation')}
                        >
                          OK
                        </Win98HtmlButton>
                      </InspectorCommandRow>
                      <InspectorCommandRow disabled={!canRequestItamaNotAuthorisedPreparation} label="ITAMA AM/CM Not Authorised Preparation">
                        <Win98HtmlButton
                          disabled={!canRequestItamaNotAuthorisedPreparation}
                          onClick={() => requestItamaCommand('ITAMA AM/CM Not Authorised Preparation', 'itama-not-authorised-preparation')}
                        >
                          OK
                        </Win98HtmlButton>
                      </InspectorCommandRow>
                      <InspectorCommandRow disabled={!canRequestItamaNotAuthorisedConfirmation} label="ITAMA AM/CM Not Authorised Confirmation">
                        <Win98HtmlButton
                          disabled={!canRequestItamaNotAuthorisedConfirmation}
                          onClick={() => requestItamaCommand('ITAMA AM/CM Not Authorised Confirmation', 'itama-not-authorised-confirmation')}
                        >
                          OK
                        </Win98HtmlButton>
                      </InspectorCommandRow>
                      <InspectorCommandRow label="Door Open/Close Request">
                        <ScadaDropdown
                          id="door-request"
                          onChange={requestDoorCommand}
                          options={['', 'Cycle Door', 'Confirm Closed/Locked', 'Authorize door isolation', 'Authorize movement', 'Withdraw from service']}
                          value={doorRequest}
                        />
                      </InspectorCommandRow>
                      <InspectorCommandRow disabled label="Emergency Brake Reset Request" title={UNAVAILABLE_REASON}>
                        {renderControlDropdown('brake-reset-request', ['', 'Reset', 'Cancel reset'])}
                      </InspectorCommandRow>
                      <InspectorCommandRow disabled label="Trainborne ATC Reset Request" title={UNAVAILABLE_REASON}>
                        {renderControlOkButton()}
                      </InspectorCommandRow>
                      <InspectorCommandRow disabled label="Trainborne ATC Changeover Request" title={UNAVAILABLE_REASON}>
                        {renderControlOkButton()}
                      </InspectorCommandRow>
                      <InspectorCommandRow disabled label="Creep Mode Request" title={UNAVAILABLE_REASON}>
                        {renderControlDropdown('creep-mode', ['', 'Train stop', 'Creep forward', 'Creep reverse'])}
                      </InspectorCommandRow>
                      <InspectorCommandRow disabled label="Wash Request" title={UNAVAILABLE_REASON}>
                        {renderControlDropdown('wash-request', ['', 'Wash on', 'Wash off'])}
                      </InspectorCommandRow>
                      <InspectorCommandSection label="ROLLING STOCK" />
                      <InspectorCommandRow disabled label="Reset Propulsion Equipment Isolation" title={UNAVAILABLE_REASON}>
                        {renderControlOkButton()}
                      </InspectorCommandRow>
                      <InspectorCommandRow disabled label="Reset Aux Con Equip (751C/851E) / Battery Charger Isolation" title={UNAVAILABLE_REASON}>
                        {renderControlOkButton()}
                      </InspectorCommandRow>
                      <InspectorCommandRow disabled label="Reset Battery Isolation" title={UNAVAILABLE_REASON}>
                        {renderControlOkButton()}
                      </InspectorCommandRow>
                      <InspectorCommandRow disabled label="Reset of 2 Pantographs (General Auto Drop)" title={UNAVAILABLE_REASON}>
                        {renderControlOkButton()}
                      </InspectorCommandRow>
                      <InspectorCommandRow disabled label="Reset of 1 Pantograph (Partial Auto Drop)" title={UNAVAILABLE_REASON}>
                        {renderControlOkButton()}
                      </InspectorCommandRow>
                      <InspectorCommandRow disabled label="Set Damper Position" title={UNAVAILABLE_REASON}>
                        {renderControlDropdown('damper-position', ['', 'Open', 'Close', 'Auto'])}
                      </InspectorCommandRow>
                      <InspectorCommandRow disabled label="Odd Exit Light" title={UNAVAILABLE_REASON}>
                        {renderControlDropdown('odd-exit-light', ['', 'On', 'Off'])}
                      </InspectorCommandRow>
                      <InspectorCommandRow disabled label="Even Exit Light" title={UNAVAILABLE_REASON}>
                        {renderControlDropdown('even-exit-light', ['', 'On', 'Off'])}
                      </InspectorCommandRow>
                      <InspectorCommandRow disabled label="Parking Brake" title={UNAVAILABLE_REASON}>
                        {renderControlDropdown('parking-brake', ['', 'Apply', 'Release'])}
                      </InspectorCommandRow>
                      <InspectorCommandRow disabled label="ATI Measurement Session" title={UNAVAILABLE_REASON}>
                        {renderControlDropdown('ati-measurement-session', [''])}
                      </InspectorCommandRow>
                      <InspectorCommandRow disabled label="ATI THMS-HC Measurement Session On" title={UNAVAILABLE_REASON}>
                        {renderControlOkButton()}
                      </InspectorCommandRow>
                      <InspectorCommandRow disabled label="ATI THMS-RC Measurement Session On" title={UNAVAILABLE_REASON}>
                        {renderControlOkButton()}
                      </InspectorCommandRow>
                      <InspectorCommandSection label="MAINTENANCE" />
                      <InspectorCommandRow disabled label="Download MA Table" title={UNAVAILABLE_REASON}>
                        {renderControlOkButton()}
                      </InspectorCommandRow>
                    </div>
                  </div>
                </fieldset>
              </div>
            ) : null}

            {page === 'tag' ? (
              <div className="train-inspector-page train-inspector-page--tag">
                <p>No active tag applied for Train {trainNumber}.</p>
                <Win98HtmlButton disabled title={UNAVAILABLE_REASON}>Tag</Win98HtmlButton>
              </div>
            ) : null}
          </div>
          <TrainInspectorScrollbar
            axis="vertical"
            contentSize={inspectorScroll.scrollHeight}
            onChange={(nextValue) => setInspectorScrollPosition('vertical', nextValue)}
            value={inspectorScroll.top}
            viewportSize={inspectorScroll.clientHeight}
          />
          <TrainInspectorScrollbar
            axis="horizontal"
            contentSize={inspectorScroll.scrollWidth}
            onChange={(nextValue) => setInspectorScrollPosition('horizontal', nextValue)}
            value={inspectorScroll.left}
            viewportSize={inspectorScroll.clientWidth}
          />
          <span className="train-inspector-scrollbar-corner" />
        </section>

        <fieldset className="train-inspector-status">
          <legend>Status</legend>
          <output className="train-inspector-status-field">{statusMessage}</output>
        </fieldset>

        <div className="train-inspector-actions">
          <Win98HtmlButton disabled title={UNAVAILABLE_REASON}>Help</Win98HtmlButton>
          <span />
          <Win98HtmlButton onClick={onOpenDetails}>Details...</Win98HtmlButton>
          <Win98HtmlButton onClick={onClose}>Close</Win98HtmlButton>
        </div>
      </div>

      {confirmationCommand ? (
        <div
          className="train-command-confirmation"
          onPointerDown={(event) => event.stopPropagation()}
          style={confirmationDrag.style}
        >
          <div className="train-command-confirmation__title" {...confirmationDrag.titleBarProps}>Command confirmation</div>
          <fieldset>
            <legend>Please confirm command...</legend>
            <div className="train-command-confirmation__grid">
              <label>Equipment</label>
              <div>{trainRef} Train {trainNumber}</div>
              <label>Attribute</label>
              <div>{confirmationCommand.attribute}</div>
              <label>Command</label>
              <div>{confirmationCommand.command}</div>
              <label>No wait</label>
              <input type="checkbox" />
            </div>
          </fieldset>
          <div className="train-command-confirmation__actions">
            <Win98HtmlButton disabled title={UNAVAILABLE_REASON}>Help</Win98HtmlButton>
            <span />
            <Win98HtmlButton onClick={confirmCommand}>Confirm</Win98HtmlButton>
            <Win98HtmlButton onClick={cancelCommand}>Cancel</Win98HtmlButton>
          </div>
        </div>
      ) : null}

      {trainTimeDialogKind ? (
        <TrainTimeDialog
          key={`${train.id}-${trainTimeDialogKind}`}
          kind={trainTimeDialogKind}
          onApply={(label, selection) => runCommand(label, () => (
            selection.kind === 'arrival' ? onConfirmArrivalTime(selection) : onConfirmDepartureTime(selection)
          ))}
          onClose={closeTrainControlDialog}
          train={train}
        />
      ) : null}

      {activeTrainControlDialog === 'pti' ? (
        <PtiInitialisationDialog
          key={`${train.id}-pti`}
          onApply={(label, numbers) => runCommand(label, () => onConfirmPti(numbers))}
          onClose={closeTrainControlDialog}
          train={train}
        />
      ) : null}

      {activeTrainControlDialog === 'change-ends' ? (
        <ChangeEndsDialog
          currentDirection={currentDirection}
          defaultStation={nearestPlatform.code}
          key={`${train.id}-${nearestPlatform.code}-${currentDirection}`}
          onClose={closeTrainControlDialog}
          train={train}
        />
      ) : null}

      {activeTrainControlDialog === 'train-hold' ? (
        <TrainHoldDialog
          currentDirection={currentDirection}
          key={`${train.id}-${currentDirection}-train-hold`}
          onApply={(label) => runCommand(label, () => onConfirmTrainHold(label))}
          onClose={closeTrainControlDialog}
          train={train}
        />
      ) : null}

      {activeTrainControlDialog === 'skip-stop' ? (
        <SkipStopDialog
          currentDirection={currentDirection}
          defaultStation={nearestPlatform.code}
          key={`${train.id}-${nearestPlatform.code}-${currentDirection}-skip-stop`}
          onClose={closeTrainControlDialog}
          train={train}
        />
      ) : null}
    </div>
  )
}

type MonitorWindowId = 'auxiliary' | 'comms' | 'define-route' | 'inspector' | 'itama' | 'scada-command'

// Context menus sit above every window; windows stack by when they were
// opened or last clicked.
const MONITOR_WINDOW_BASE_Z = 20
const MONITOR_MENU_Z = 200

// One Monitor 02 window in its own layer (OCC-07). A new window comes to the
// top and takes focus; clicking a window brings it back to the top. With a
// scale, the layer matches the map's own scaled 1275 x 1019 surface, so a
// window sits where it did on the map.
function MonitorWindowFrame({
  children,
  id,
  menu = false,
  onRaise,
  order = 0,
  scale,
}: {
  children: ReactNode
  id?: MonitorWindowId
  menu?: boolean
  onRaise?: (id: MonitorWindowId) => void
  order?: number
  scale?: number
}) {
  const frameRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (id && onRaise) {
      onRaise(id)
    }

    if (!menu) {
      frameRef.current?.focus({ preventScroll: true })
    }
  }, [id, menu, onRaise])

  return (
    <div
      className={`monitor-window-frame${scale === undefined ? '' : ' monitor-window-frame--scaled'}`}
      data-window={id ?? 'menu'}
      onPointerDownCapture={id && onRaise ? () => onRaise(id) : undefined}
      ref={frameRef}
      style={{
        zIndex: menu ? MONITOR_MENU_Z : MONITOR_WINDOW_BASE_Z + order,
        ...(scale === undefined ? {} : { '--line-map-scale': String(scale) }),
      } as CSSProperties}
      tabIndex={-1}
    >
      {children}
    </div>
  )
}

// The map's scale on this screen, as the line map works it out (canvas height
// over the 1019 px monitor), and how many map units it shows across, for the
// window layers.
function useMonitorScale() {
  const canvasRef = useRef<HTMLDivElement>(null)
  const [scale, setScale] = useState(1)
  const [viewWidth, setViewWidth] = useState(MONITOR_WIDTH)

  useEffect(() => {
    const canvas = canvasRef.current

    if (!canvas) {
      return undefined
    }

    const update = () => {
      const nextScale = canvas.clientHeight / MONITOR_HEIGHT || 1

      setScale(nextScale)
      setViewWidth(Math.max(MONITOR_WIDTH, canvas.clientWidth / nextScale))
    }

    update()

    if (typeof ResizeObserver === 'undefined') {
      return undefined
    }

    const observer = new ResizeObserver(update)

    observer.observe(canvas)

    return () => observer.disconnect()
  }, [])

  return { canvasRef, scale, viewWidth }
}

// Monitor 02. Operator actions, departures included, are commands to the
// server, which runs every commanded move; the timetable traffic is reported
// with simulate(). The map draws the session as it is: it keeps no copy.
// Trains standing with their doors open, for the platform door bars. Ticks
// only while scenario doors are about to close by themselves.
function useTrainsWithDoorsOpen(trains: readonly TrainState[], timetableClock: TimetableClockState) {
  const [nowMs, setNowMs] = useState(() => serverNowMs())
  const lessonSeconds = getTimetableClockSeconds(timetableClock, nowMs)
  const doorsClosing = trains.some((train) => areScenarioTrainSaloonDoorsClosing(train, lessonSeconds))

  useEffect(() => {
    if (!doorsClosing) {
      return undefined
    }

    const intervalId = window.setInterval(() => setNowMs(serverNowMs()), TRAIN_INSPECTOR_TICK_MS)

    return () => window.clearInterval(intervalId)
  }, [doorsClosing])

  return useMemo(() => new Set(
    trains.filter((train) => areTrainDoorsStandingOpen(train, lessonSeconds)).map((train) => train.id),
  ), [lessonSeconds, trains])
}

function MonitorCanvas({
  dispatch,
  onNavigate,
  session,
  simulate,
}: {
  dispatch: DispatchSessionCommand
  onNavigate: (route: AppRoute) => void
  session: OccSessionState
  simulate: SimulateSession
}) {

  const [panX, setPanX] = useState<number>(DEFAULT_LINE_MAP_PAN)
  const [inspectorPanel, setInspectorPanel] = useState<{ page: InspectorPage; trainId: string } | null>(null)
  const [auxiliaryPanel, setAuxiliaryPanel] = useState<{ trainId: string; view: TrainAuxiliaryView } | null>(null)
  const [itamaTrainId, setItamaTrainId] = useState('')
  // A station panel command waiting for Apply, and the train at that station it will go to.
  const [pendingCommand, setPendingCommand] = useState<{ command: TrainCommand; station: string; trainId?: string } | null>(null)
  const [defineRouteSignal, setDefineRouteSignal] = useState<LineMapSignalData | null>(null)
  const [signalMenu, setSignalMenu] = useState<SignalMenuState | null>(null)
  const [trainMenu, setTrainMenu] = useState<{ trainId: string; x: number; y: number } | null>(null)
  const [commsChannel, setCommsChannel] = useState<CommsChannel | null>(null)
  const [wrongChoiceAlert, setWrongChoiceAlert] = useState<WrongChoiceAlertLines | null>(null)
  // Window stacking, oldest first (OCC-07).
  const [windowOrder, setWindowOrder] = useState<MonitorWindowId[]>([])
  const raiseWindow = useCallback((id: MonitorWindowId) => {
    setWindowOrder((current) => (current[current.length - 1] === id ? current : [...current.filter((item) => item !== id), id]))
  }, [])
  const getWindowOrder = (id: MonitorWindowId) => Math.max(0, windowOrder.indexOf(id))
  const { canvasRef, scale: monitorScale, viewWidth: monitorViewWidth } = useMonitorScale()
  // A new lesson (load, Retry, Stop, reset or another trainee) closes this
  // screen's windows, menus and pending confirmations; Pause keeps them (OCC-06).
  const runWindowsKey = getRunWindowsKey(session)
  const [shownRunWindowsKey, setShownRunWindowsKey] = useState(runWindowsKey)

  if (shownRunWindowsKey !== runWindowsKey) {
    setShownRunWindowsKey(runWindowsKey)
    setInspectorPanel(null)
    setAuxiliaryPanel(null)
    setItamaTrainId('')
    setPendingCommand(null)
    setDefineRouteSignal(null)
    setSignalMenu(null)
    setTrainMenu(null)
    setCommsChannel(null)
    setWrongChoiceAlert(null)
  }
  const callLog = useMemo(() => getCommsLog(session.evidenceLog), [session.evidenceLog])
  const routeControlModes = session.routeControlModes ?? NO_ROUTE_CONTROL_MODES
  const trainArrivalDestinations = useMemo(() => Object.fromEntries(session.trains.flatMap((train) => (
    train.arrivalDestination ? [[train.id, train.arrivalDestination] as const] : []
  ))), [session.trains])
  // Trains the server runs: the timetable traffic leaves them alone.
  const serverControlledKey = [...getServerControlledTrainIds(session)].sort().join(',')
  const timetableBlockedTrainIds = useMemo(() => new Set(serverControlledKey ? serverControlledKey.split(',') : []), [serverControlledKey])
  const panAnimationRef = useRef<number | null>(null)
  const panTargetRef = useRef<number>(DEFAULT_LINE_MAP_PAN)
  const viewWidthRef = useRef<number>(MONITOR_WIDTH)
  const panValueRef = useRef<number>(DEFAULT_LINE_MAP_PAN)
  const dragRef = useRef<{ startX: number; startPan: number } | null>(null)

  const sessionLineMap = useMemo(() => clearTimetableGuideRouteState(
    normalizeLineMapRuntimeState(session.lineMap),
    getTimetablePlaybackTrainIdSet(session.trains),
  ), [session.lineMap, session.trains])
  const renderedTrains = session.trains.map((train) => {
    const routeStep = getTrainRouteStepFromTrainOccupancyOrLineMap(sessionLineMap, train, TRAIN_ROUTE_RENDER_STEPS)

    return routeStep ? { ...train, x: routeStep.point.x, y: routeStep.point.y } : train
  })
  const selectedTrain = renderedTrains.find((train) => train.id === session.selectedTrainId)
  const routeAutomationSummary = useMemo(() => createRouteAutomationSummary(routeControlModes), [routeControlModes])
  const inspectorTrain = inspectorPanel ? renderedTrains.find((train) => train.id === inspectorPanel.trainId) : undefined
  const auxiliaryTrain = auxiliaryPanel ? renderedTrains.find((train) => train.id === auxiliaryPanel.trainId) : undefined
  const itamaTrain = itamaTrainId ? renderedTrains.find((train) => train.id === itamaTrainId) : undefined
  const menuTrain = trainMenu ? renderedTrains.find((train) => train.id === trainMenu.trainId) : undefined
  const trainOccupancyRouteSegments = createTrainOccupancyRouteSegmentStates(renderedTrains, sessionLineMap)
  const renderedLineMap: LineMapRuntimeState = sessionLineMap
  const effectiveLineMapSession = useMemo<OccSessionState>(() => ({
    ...session,
    lineMap: renderedLineMap,
    trains: renderedTrains,
  }), [renderedLineMap, renderedTrains, session])

  useEffect(() => {
    simulate((current) => {
      let changed = false
      const trains = current.trains.map((currentTrain) => {
        const currentRouteStep = getTrainRouteStepFromTrainOccupancyOrLineMap(
          current.lineMap,
          currentTrain,
          TRAIN_ROUTE_RENDER_STEPS,
        )

        if (!currentRouteStep) {
          return currentTrain
        }

        if (
          currentTrain.x === currentRouteStep.point.x
          && currentTrain.y === currentRouteStep.point.y
          && currentTrain.occupancySegmentId === currentRouteStep.segmentId
        ) {
          return currentTrain
        }

        changed = true

        return {
          ...currentTrain,
          occupancySegmentId: currentRouteStep.segmentId,
          x: currentRouteStep.point.x,
          y: currentRouteStep.point.y,
        }
      })

      return changed
        ? {
            ...current,
            trains,
          }
        : current
    })
  }, [session.lineMap, simulate])
  const defineRouteSetLabels = defineRouteSignal
    ? getSignalRouteSetLabels(defineRouteSignal.label, renderedLineMap)
    : []

  const cancelPanAnimation = useCallback(() => {
    if (panAnimationRef.current !== null) {
      window.cancelAnimationFrame(panAnimationRef.current)
      panAnimationRef.current = null
    }
  }, [])

  const timetableDiagnosticsNow = useTimetablePlaybackScheduler({
    blockedTrainIds: timetableBlockedTrainIds,
    // In a timed lesson (launch or withdrawal) the timetable keeps running
    // after the trainee puts SKG or PGC in OCCM (that SOP step is not undone).
    routeControlModes: isTimedLesson(session) ? NO_ROUTE_CONTROL_MODES : routeControlModes,
    session: effectiveLineMapSession,
    updateSession: simulate,
  })
  const timetableClockNow = getTimetableClockNow(session.timetableClock, timetableDiagnosticsNow)
  const timetableRouteDiagnosticsSummary = createTimetableRouteDiagnosticsSummary(
    createTimetableRouteDiagnostics({
      now: timetableClockNow,
      routeControlModes,
      rows: session.timetableRows,
      trains: renderedTrains,
    }),
  )

  const setPanImmediate = useCallback((value: number) => {
    const nextPan = clampPan(value, viewWidthRef.current)

    cancelPanAnimation()
    panTargetRef.current = nextPan
    panValueRef.current = nextPan
    setPanX(nextPan)
  }, [cancelPanAnimation])

  const panTo = useCallback((value: number) => {
    setPanImmediate(value)
  }, [setPanImmediate])

  const panBy = useCallback((distance: number) => {
    const stops = getLineMapPanStops(viewWidthRef.current)
    const currentIndex = stops.indexOf(snapLineMapPan(panTargetRef.current, viewWidthRef.current))
    const nextIndex = Math.min(
      stops.length - 1,
      Math.max(0, currentIndex + (distance >= 0 ? 1 : -1)),
    )

    setPanImmediate(stops[nextIndex])
  }, [setPanImmediate])

  // A wider window shows more of the line, so it pans less far.
  const setLineMapViewWidth = useCallback((viewWidth: number) => {
    viewWidthRef.current = viewWidth

    if (panTargetRef.current > getLineMapPanMax(viewWidth)) {
      setPanImmediate(panTargetRef.current)
    }
  }, [setPanImmediate])

  // Kept in the session (Launch step 6, Withdrawal steps 6 and 8).
  const setRouteControlMode = useCallback((panelCode: string, mode: RouteControlMode) => {
    if (routeControlModes[panelCode] !== mode) {
      void dispatch({ mode, panelCode, type: 'SET_ROUTE_MODE' })
    }
  }, [dispatch, routeControlModes])

  const showItamaForTrain = (trainId: string) => {
    setInspectorPanel(null)
    setAuxiliaryPanel(null)
    setTrainMenu(null)
    setItamaTrainId(trainId)
    void dispatch({ trainId, type: 'SELECT_TRAIN', view: 'itama' })
  }

  const openTrainInspector = (trainId: string, page: InspectorPage) => {
    setTrainMenu(null)
    setAuxiliaryPanel(null)
    setItamaTrainId('')
    setPendingCommand(null)
    setInspectorPanel({ trainId, page })
    raiseWindow('inspector')
    void dispatch({ page, trainId, type: 'SELECT_TRAIN', view: 'inspector' })
  }

  const openTrainAuxiliary = (trainId: string, view: TrainAuxiliaryView) => {
    setTrainMenu(null)
    setInspectorPanel(null)
    setItamaTrainId('')
    setPendingCommand(null)
    setAuxiliaryPanel({ trainId, view })
    void dispatch({ trainId, type: 'OPEN_TRAIN_VIEW', view })
  }

  // Readiness, PTI, Arrival Time and Route Set in Launch / Withdrawal: a wrong
  // choice shows its alert at once (training-scenarios/wrongChoiceAlerts.ts).
  // The server still decides and records it; the screen shows its answer.
  const dispatchCheckedChoice = async (command: SessionCommand): Promise<CommandOutcome> => {
    const alert = getWrongChoiceAlert(session, command)

    if (alert) {
      setWrongChoiceAlert(alert)
    }

    const outcome = await dispatch(command)
    const refusal = alert || outcome.accepted ? null : parseWrongChoiceReason(outcome.reason)

    if (refusal) {
      setWrongChoiceAlert(refusal)
    }

    return outcome
  }

  // The server checks the departure and runs the move
  // (training-scenarios/trainMovement.ts); the answer comes back here.
  // A departure runs to the Arrival Time set before, or to a station and
  // platform given with it: with neither, nothing is sent (OCC-04).
  const departTrain = async (train: TrainState, selection: TrainTimeSelection): Promise<CommandOutcome> => {
    const storedArrivalDestination = trainArrivalDestinations[train.id]
    const hasStoredDestination = Boolean(storedArrivalDestination?.station.trim() && storedArrivalDestination.platformSiding.trim())
    const hasSelectedDestination = Boolean(selection.station.trim() && selection.platformSiding.trim())

    if (!hasStoredDestination && !hasSelectedDestination) {
      return { accepted: false, reason: DEPARTURE_DESTINATION_REQUIRED_REASON }
    }

    const manualDestination = toManualArrivalDestination(storedArrivalDestination)
      ?? toManualArrivalDestination(selection)
    const scenarioArrivalDestination = manualDestination ?? selection

    // A manual destination given with the departure counts as declaring
    // it; the server keeps it on the train before the departure. The
    // departure is sent only once that is accepted.
    const destination = await dispatch({
      direction: getTrainMarkerDirectionForTimeSelection(manualDestination ?? selection, train.direction),
      fromDeparture: true,
      platformSiding: scenarioArrivalDestination.platformSiding,
      station: scenarioArrivalDestination.station,
      trainId: train.id,
      type: 'ARRIVAL_DESTINATION',
    })

    if (!destination.accepted) {
      return destination
    }

    return dispatch({ trainId: train.id, type: 'TRAIN_DEPARTURE' })
  }

  const openTrainContextMenu = (trainId: string, x: number, y: number) => {
    setInspectorPanel(null)
    setAuxiliaryPanel(null)
    setItamaTrainId('')
    setPendingCommand(null)
    setDefineRouteSignal(null)
    setSignalMenu(null)
    setTrainMenu({ trainId, x, y })
    void dispatch({ trainId, type: 'SELECT_TRAIN', view: 'menu' })
  }

  const openSignalContextMenu = (signal: LineMapSignalData, x: number, y: number) => {
    setTrainMenu(null)
    setAuxiliaryPanel(null)
    setItamaTrainId('')
    setPendingCommand(null)
    setDefineRouteSignal(null)
    setSignalMenu({ signal, x, y })
    void dispatch({
      text: `${getSignalEquipmentLabel(signal)} selected. Define Route is available from the signal menu.`,
      tone: 'info',
      type: 'SHOW_NOTICE',
    })
  }

  const openSignalDefineRoute = (signal: LineMapSignalData) => {
    if (getSignalRouteLabels(signal).length === 0) {
      setSignalMenu(null)
      return
    }

    setSignalMenu(null)
    setDefineRouteSignal(signal)
    void dispatch({ text: `${getSignalEquipmentLabel(signal)} route definition opened.`, tone: 'info', type: 'SHOW_NOTICE' })
  }

  const setRouteFromSignal = (signal: LineMapSignalData, routeLabel: string): Promise<CommandOutcome> => {
    if (!hasSignalRouteCommand(signal, routeLabel)) {
      return Promise.resolve({ accepted: false, reason: 'Route command unavailable' })
    }

    return dispatchCheckedChoice({ routeLabel, set: true, signalLabel: signal.label, type: 'SIGNAL_ROUTE' })
  }

  const unsetRouteFromSignal = (signal: LineMapSignalData, routeLabel: string): Promise<CommandOutcome> => {
    if (!hasSignalRouteCommand(signal, routeLabel)) {
      return Promise.resolve({ accepted: false, reason: 'Route command unavailable' })
    }

    return dispatch({ routeLabel, set: false, signalLabel: signal.label, type: 'SIGNAL_ROUTE' })
  }

  // Station panel commands (route, dispatch, hold) go to the train at that station.
  const requestTrainCommand = (command: TrainCommand, station: string) => {
    const trainId = getStationPanelTrain(session, station)?.id

    setTrainMenu(null)
    setSignalMenu(null)
    setDefineRouteSignal(null)
    setAuxiliaryPanel(null)
    setPendingCommand({ command, station, trainId })
    void dispatch({
      text: `SCADA command request opened at ${station}${trainId ? ` for Train ${trainId}` : ': no train at the station'}: ${command}.`,
      tone: 'info',
      type: 'SHOW_NOTICE',
    })
  }

  // The server checks the train is still at the station (and refuses if none is).
  const applyTrainCommand = (pending: { command: TrainCommand; station: string; trainId?: string }) => (
    dispatch({ command: pending.command, station: pending.station, trainId: pending.trainId, type: 'SCADA_TRAIN_COMMAND' })
  )

  const getSvgUnitsPerPixel = (event: ReactPointerEvent<HTMLDivElement>) => {
    const bounds = event.currentTarget.getBoundingClientRect()

    return MONITOR_HEIGHT / bounds.height
  }

  const handlePointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    setTrainMenu(null)
    setSignalMenu(null)

    if (event.button !== 0) {
      return
    }

    const interactiveTarget = event.target instanceof Element
      ? event.target.closest('a, button, input, select, textarea, [role="button"], [role="link"], [role="tab"]')
      : null

    if (interactiveTarget) {
      return
    }

    cancelPanAnimation()
    event.currentTarget.setPointerCapture(event.pointerId)
    dragRef.current = {
      startX: event.clientX,
      startPan: panValueRef.current,
    }
  }

  const handlePointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!dragRef.current) {
      return
    }

    const unitsPerPixel = getSvgUnitsPerPixel(event)
    const delta = (event.clientX - dragRef.current.startX) * unitsPerPixel
    setPanImmediate(dragRef.current.startPan - delta)
  }

  const handlePointerEnd = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (dragRef.current) {
      event.currentTarget.releasePointerCapture(event.pointerId)
    }

    dragRef.current = null
  }

  useEffect(() => {
    panValueRef.current = panX
  }, [panX])

  useEffect(() => () => {
    cancelPanAnimation()
  }, [cancelPanAnimation])

  useEffect(() => {
    const handleDocumentPointerDown = (event: PointerEvent) => {
      if (!(event.target instanceof Element)) {
        return
      }

      if (event.target.closest('.line-map-cascade, .line-map-signal-menu')) {
        return
      }

      setTrainMenu(null)
      setSignalMenu(null)
    }

    document.addEventListener('pointerdown', handleDocumentPointerDown, true)

    return () => document.removeEventListener('pointerdown', handleDocumentPointerDown, true)
  }, [])

  // Practice coach Show me / Locate (TrainingCoach.tsx) asks to bring a target into view.
  useEffect(() => {
    const handlePanRequest = (event: Event) => {
      const { x } = (event as CustomEvent<LineMapPanRequest>).detail

      if (Number.isFinite(x)) {
        panTo(lineMapPanShowing(x, viewWidthRef.current))
      }
    }

    window.addEventListener(LINE_MAP_PAN_EVENT, handlePanRequest)

    return () => window.removeEventListener(LINE_MAP_PAN_EVENT, handlePanRequest)
  }, [panTo])

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'ArrowLeft') {
        event.preventDefault()
        panBy(-MAP_PAN_STEP)
      }

      if (event.key === 'ArrowRight') {
        event.preventDefault()
        panBy(MAP_PAN_STEP)
      }

      if (event.key === 'Home') {
        event.preventDefault()
        panTo(0)
      }

      if (event.key === 'End') {
        event.preventDefault()
        panTo(MAP_PAN_MAX)
      }
    }

    window.addEventListener('keydown', handleKeyDown)

    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [panBy, panTo])


  const { notAcknowledged: alarmNotAcknowledged, total: alarmTotal } = getAlarmSummaryCounts(session.alarmSummaryRows)
  const heldTrainIds = useMemo(() => new Set(
    session.timetableRows.filter((row) => row.state.startsWith('H')).map((row) => row.train),
  ), [session.timetableRows])
  const doorsOpenTrainIds = useTrainsWithDoorsOpen(session.trains, session.timetableClock)

  return (
    <div
      className="occ-monitor-canvas"
      ref={canvasRef}
      style={{ '--line-map-view-width': `${monitorViewWidth}px` } as CSSProperties}
    >
      <LineMapMonitorDom
        alarmBannerRows={getAlarmBannerRows(session.alarmSummaryRows)}
        alarmNotAcknowledged={alarmNotAcknowledged}
        alarmTotal={alarmTotal}
        callLog={callLog}
        doorsOpenTrainIds={doorsOpenTrainIds}
        heldTrainIds={heldTrainIds}
        lineMap={renderedLineMap}
        psdFaultPlatform={session.scenarioMode === 'RUNNING'
          && getTrainingScenarioDefinition(session.activeScenario.id).fault?.psdIndicator
          ? session.activeScenario.faultLocation
          : undefined}
        onCommand={requestTrainCommand}
        onInspectTrain={(trainId) => openTrainInspector(trainId, 'information')}
        onNavigate={onNavigate}
        onOpenComms={setCommsChannel}
        onOpenSignalMenu={openSignalContextMenu}
        onOpenTrainMenu={openTrainContextMenu}
        onPanBy={panBy}
        onPanTo={panTo}
        onPointerCancel={handlePointerEnd}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerEnd}
        onSetRouteControlMode={setRouteControlMode}
        onViewWidthChange={setLineMapViewWidth}
        onWheel={(event) => {
          const delta = Math.abs(event.deltaX) > Math.abs(event.deltaY) ? event.deltaX : event.shiftKey ? event.deltaY : 0

          if (delta !== 0) {
            event.preventDefault()
            panBy(delta > 0 ? MAP_PAN_STEP : -MAP_PAN_STEP)
          }
        }}
        panX={panX}
        routeAutomationStatus={`${routeAutomationSummary.text} | ${timetableRouteDiagnosticsSummary.text}`}
        routeControlModes={routeControlModes}
        routeFleetStatuses={session.routeFleetStatuses}
        selectedTrain={selectedTrain}
        selectedTrainId={session.selectedTrainId}
        trainOccupancyRouteSegments={trainOccupancyRouteSegments}
        trains={renderedTrains}
      />
      {/* Each window in its own layer: the newest, or the last one clicked, is
          on top and takes focus (OCC-07). Line Map windows keep the map's scale. */}
      {inspectorPanel && inspectorTrain && (
        <MonitorWindowFrame id="inspector" onRaise={raiseWindow} order={getWindowOrder('inspector')}>
          <TrainInspectorPanel
            arrivalTimeSelection={trainArrivalDestinations[inspectorTrain.id]}
            onClose={() => setInspectorPanel(null)}
            onConfirmItama={(step) => dispatch({ step, trainId: inspectorTrain.id, type: 'ITAMA_CONFIRM' })}
            onConfirmArrivalTime={(selection) => {
              const scenarioArrivalDestination = toManualArrivalDestination(selection) ?? selection

              return dispatchCheckedChoice({
                direction: getTrainMarkerDirectionForTimeSelection(scenarioArrivalDestination, inspectorTrain.direction),
                platformSiding: scenarioArrivalDestination.platformSiding,
                station: scenarioArrivalDestination.station,
                trainId: inspectorTrain.id,
                type: 'ARRIVAL_DESTINATION',
              })
            }}
            onConfirmDepartureTime={(selection) => departTrain(inspectorTrain, selection)}
            onConfirmDoorCommand={(command) => dispatch({ command, trainId: inspectorTrain.id, type: 'TRAIN_DOOR_COMMAND' })}
            onConfirmPti={({ scheduleNumber, trainNumber }) => (
              dispatchCheckedChoice({ scheduleNumber, trainId: inspectorTrain.id, trainNumber, type: 'PTI_INITIALISATION' })
            )}
            onConfirmTrainHold={(detail) => dispatch({ detail, trainId: inspectorTrain.id, type: 'TRAIN_HOLD' })}
            onConfirmReadiness={(command) => dispatchCheckedChoice({ command, trainId: inspectorTrain.id, type: 'TRAIN_READINESS' })}
            onOpenDetails={() => showItamaForTrain(inspectorTrain.id)}
            onPageChange={(page) => setInspectorPanel({ ...inspectorPanel, page })}
            page={inspectorPanel.page}
            scenarioTrain={
              isRecoveryScenarioKind(getTrainingScenarioDefinition(session.activeScenario.id).kind)
              && session.activeScenario.targetTrainId === inspectorTrain.id
            }
            timetableClock={session.timetableClock}
            train={inspectorTrain}
          />
        </MonitorWindowFrame>
      )}
      {defineRouteSignal && (
        <MonitorWindowFrame id="define-route" onRaise={raiseWindow} order={getWindowOrder('define-route')} scale={monitorScale}>
            <SignalRouteDefinitionWindow
              equipmentLabel={getSignalEquipmentLabel(defineRouteSignal)}
              key={defineRouteSignal.label}
              onClose={() => setDefineRouteSignal(null)}
              onSetFleetStatus={(routeLabel, fleetStatus) => dispatch({
                fleet: fleetStatus === 'Fleet',
                routeLabel,
                signalLabel: defineRouteSignal.label,
                type: 'SIGNAL_ROUTE_FLEET',
              })}
              onSet={(routeLabel) => setRouteFromSignal(defineRouteSignal, routeLabel)}
              onUnset={(routeLabel) => unsetRouteFromSignal(defineRouteSignal, routeLabel)}
              routeCommandLabels={getSignalRouteCommandLabels(defineRouteSignal.label)}
              routeFleetControlDisabledLabels={getSignalRouteFleetControlDisabledLabels(defineRouteSignal.label)}
              routeFleetStatuses={session.routeFleetStatuses ?? NO_ROUTE_FLEET_STATUSES}
              routeLabels={getSignalRouteLabels(defineRouteSignal)}
              routeSetLabels={defineRouteSetLabels}
              signalLabel={defineRouteSignal.label}
            />
        </MonitorWindowFrame>
      )}
      {auxiliaryPanel && auxiliaryTrain && (
        <MonitorWindowFrame id="auxiliary" onRaise={raiseWindow} order={getWindowOrder('auxiliary')} scale={monitorScale}>
            <TrainAuxiliaryPanel
              onClose={() => setAuxiliaryPanel(null)}
              train={auxiliaryTrain}
              view={auxiliaryPanel.view}
            />
        </MonitorWindowFrame>
      )}
      {pendingCommand && (
        <MonitorWindowFrame id="scada-command" onRaise={raiseWindow} order={getWindowOrder('scada-command')} scale={monitorScale}>
            <ScadaCommandDialog
              command={pendingCommand.command}
              onApply={() => applyTrainCommand(pendingCommand)}
              onClose={() => setPendingCommand(null)}
              train={session.trains.find((train) => train.id === pendingCommand.trainId)}
            />
        </MonitorWindowFrame>
      )}
      {itamaTrain && (
        <MonitorWindowFrame id="itama" onRaise={raiseWindow} order={getWindowOrder('itama')} scale={monitorScale}>
            <ItamaStatusPanel
              onAcknowledge={() => dispatch({ trainId: itamaTrain.id, type: 'ITAMA_ACK' })}
              onClose={() => setItamaTrainId('')}
              train={itamaTrain}
            />
        </MonitorWindowFrame>
      )}
      {commsChannel && (
        <MonitorWindowFrame id="comms" onRaise={raiseWindow} order={getWindowOrder('comms')} scale={monitorScale}>
            <CommsDialog
              channel={commsChannel}
              onClose={() => setCommsChannel(null)}
              onSend={(request) => dispatch({ request, type: 'LOG_CALL' })}
              sendBlockedReason={getMonitorCommandBlockedReason(session)}
              selectedTrainId={session.selectedTrainId}
              trainIds={session.trains.map((train) => train.id)}
            />
        </MonitorWindowFrame>
      )}
      {trainMenu && menuTrain && (
        <MonitorWindowFrame menu scale={monitorScale}>
            <TrainContextMenu
              onClose={() => setTrainMenu(null)}
              onOpenAuxiliary={(view) => openTrainAuxiliary(menuTrain.id, view)}
              onOpenInspector={(page) => openTrainInspector(menuTrain.id, page)}
              train={menuTrain}
              x={trainMenu.x}
              y={trainMenu.y}
            />
        </MonitorWindowFrame>
      )}
      {signalMenu && (
        <MonitorWindowFrame menu scale={monitorScale}>
            <SignalContextMenu
              onClose={() => setSignalMenu(null)}
              onDefineRoute={() => openSignalDefineRoute(signalMenu.signal)}
              onOpenDetails={() => {
                setSignalMenu(null)
                if (selectedTrain) {
                  openTrainAuxiliary(selectedTrain.id, 'details')
                }
              }}
              onOpenInspector={() => {
                setSignalMenu(null)
                if (selectedTrain) {
                  openTrainInspector(selectedTrain.id, 'information')
                }
              }}
              routeAvailable={getSignalRouteLabels(signalMenu.signal).length > 0}
              title={getSignalEquipmentLabel(signalMenu.signal)}
              x={signalMenu.x}
              y={signalMenu.y}
            />
        </MonitorWindowFrame>
      )}
      {wrongChoiceAlert && <WrongChoiceAlert alert={wrongChoiceAlert} onClose={() => setWrongChoiceAlert(null)} />}
    </div>
  )
}

export default App
