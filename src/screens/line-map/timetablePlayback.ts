import type { TimetableRow, TrainState } from '../../types'
import type { TrainRouteAnimationStep } from './trainMovementRoutes'
import type { TimetablePlatformStopDefinition, TimetableRouteLocation } from './lineMapRoutePaths'
import {
  createTimetableServiceDecisions,
  getForwardTimetableDurationSeconds,
  getSecondsIntoTimetableDay,
  getTimetableNorthboundThroughTimes,
  getTimetableServiceTrainIds,
  getTimetableSouthboundPglTimes,
  getTimetableSouthboundThroughTimes,
  getTimetableStopDwellSeconds,
  isTimetableNorthboundThroughRow,
  isTimetableSouthboundThroughRow,
  normalizeTimetablePointCode,
  parseTimetableSeconds,
} from './timetableServiceState'
import type { TimetableServiceDecision } from './timetableServiceState'
import { TIMETABLE_PLATFORM_DOOR_HOLD_MS, getTimetablePlatformStopHoldMs } from './timetableStationStopState'

export {
  createTimetableServiceDecisions,
  getForwardTimetableDurationSeconds,
  getSecondsIntoTimetableDay,
  getTimetableRowEndSeconds,
  getTimetableRowPlaybackEndSeconds,
  getTimetableRowSelectedStation,
  getTimetableRowStartSeconds,
  normalizeTimetablePointCode,
  parseTimetableSeconds,
  shouldUseTimetableStationEndTime,
  shouldUseTimetableStationStartTime,
  shouldUseTimetableOriginTime,
} from './timetableServiceState'

export const TIMETABLE_PLAYBACK_PROFILE = {
  label: 'LIVE CLOCK',
} as const

// How often the line map looks for trips that have started. A trip is picked
// up from where it should be by then, so a slower refresh puts an RT1
// insertion (5.4 s from S655 to SKG NB) straight onto the platform, late: with
// 30 s, 1029, 1033, 1037 and 1041 appeared on SKG NB 19-24 s after the PDF
// time in the live 06:55 window. One second keeps every trip within the
// timetable's own 1 s resolution, on the live clock as in a lesson.
export const TIMETABLE_PLAYBACK_REFRESH_MS = 1000

export type TimetablePlaybackPlan = {
  endSeconds: number
  firstStepIndex: number
  from: TimetableRouteLocation
  panelCode: string
  routeLabel: string
  routeSteps: readonly TrainRouteAnimationStep[]
  platformStops: readonly TimetablePlatformStopDefinition[]
  skipDepotLaunchLeadIn?: boolean
  steps: readonly TrainRouteAnimationStep[]
  stepOffsetsMs: readonly number[]
  scheduleNumber: string
  service: string
  signalRouteRefs: readonly string[]
  startSeconds: number
  stepSignedOffsetsMs: readonly number[]
  stationRouteId: string
  to: TimetableRouteLocation
  trainId: string
  via?: readonly TimetableRouteLocation[]
}

type TimetablePlaybackPlanDraft = Omit<
  TimetablePlaybackPlan,
  'firstStepIndex' | 'stepOffsetsMs' | 'stepSignedOffsetsMs'
> & {
  row: TimetableRow
}

function createTimetablePlaybackPlan(
  decision: TimetableServiceDecision,
): Omit<
  TimetablePlaybackPlan,
  'endSeconds' | 'firstStepIndex' | 'startSeconds' | 'stepOffsetsMs' | 'stepSignedOffsetsMs'
> {
  const railPath = decision.route

  return {
    from: railPath.from,
    panelCode: railPath.panelCode,
    platformStops: railPath.platformStops.map((stop) => {
      const dwellSeconds = getTimetableStopDwellSeconds(decision.row, stop)

      return dwellSeconds === undefined ? stop : { ...stop, holdMs: Math.max(TIMETABLE_PLATFORM_DOOR_HOLD_MS, dwellSeconds * 1000) }
    }),
    routeLabel: railPath.routeLabel,
    routeSteps: railPath.steps,
    scheduleNumber: decision.row.sched,
    service: decision.row.run,
    signalRouteRefs: railPath.signalRouteRefs,
    stationRouteId: railPath.id,
    steps: railPath.steps,
    to: railPath.to,
    trainId: decision.trainId,
    via: railPath.via,
  }
}

export function getTimetablePlaybackTrainIds(rows: readonly TimetableRow[]) {
  return getTimetableServiceTrainIds(rows)
}

export function createTimetablePlaybackPlans(
  rows: readonly TimetableRow[],
  now: Date,
): TimetablePlaybackPlan[] {
  const nowSeconds = getSecondsIntoTimetableDay(now)
  const selectedPlans = createTimetableServiceDecisions(rows, now)
    .map((decision) => ({
      ...createTimetablePlaybackPlan(decision),
      endSeconds: decision.endSeconds,
      row: decision.row,
      startSeconds: decision.startSeconds,
    }))

  return selectedPlans.map((plan) => {
    const stepSignedOffsetsMs = createTimetablePlaybackPlanStepOffsets(
      plan,
      nowSeconds,
      { clamp: false },
    )
    const stepOffsetsMs = createTimetablePlaybackPlanStepOffsets(plan, nowSeconds)

    return {
      endSeconds: plan.endSeconds,
      firstStepIndex: getTimetablePlaybackFirstStepIndexFromSignedOffsets(stepSignedOffsetsMs),
      from: plan.from,
      panelCode: plan.panelCode,
      platformStops: plan.platformStops,
      routeLabel: plan.routeLabel,
      routeSteps: plan.routeSteps,
      scheduleNumber: plan.scheduleNumber,
      service: plan.service,
      signalRouteRefs: plan.signalRouteRefs,
      startSeconds: plan.startSeconds,
      stepSignedOffsetsMs,
      stationRouteId: plan.stationRouteId,
      steps: plan.steps,
      stepOffsetsMs,
      to: plan.to,
      trainId: plan.trainId,
      via: plan.via,
    }
  })
}

function createTimetablePlaybackPlanStepOffsets(
  plan: TimetablePlaybackPlanDraft,
  nowSeconds: number,
  options: { clamp?: boolean } = {},
) {
  const shouldClamp = options.clamp ?? true
  const startOffsetSeconds = nowSeconds < plan.startSeconds
    ? plan.startSeconds - nowSeconds
    : 0
  const elapsedSeconds = getTimetablePlaybackElapsedSeconds(plan.startSeconds, plan.endSeconds, nowSeconds)

  return getTimetablePlaybackStepArrivalSeconds(plan).map((stepElapsedSeconds) => {
    const offsetMs = (startOffsetSeconds + stepElapsedSeconds - elapsedSeconds) * 1000

    return shouldClamp ? Math.max(0, offsetMs) : offsetMs
  })
}

// A timed point of the trip. The timetable gives a departure at SKG (the
// row's station time on through and SKG-origin rows), arrivals at PGL
// (station time plus run time on northbound rows), BGK and the trip's end, and
// the departure from its origin.
type TimetablePlaybackTimingAnchor = { kind: 'arrive' | 'depart'; seconds: number; stepIndex: number }

// When the train reaches each step, in seconds after the trip start (B1). A
// train holds at each platform stop for its timetable dwell (the stop's
// holdMs: SKG the row's own dwell, BGK and PGL Section B) and moves evenly
// between timed points in the time left after those holds, so it arrives at
// a stop the dwell before the departure time the timetable gives, leaves on
// it, and reaches the next timed point on time. The holds are part of these
// times (the scheduler adds nothing), so a trip loaded part-way gets the same
// times as one played from its start.
export function getTimetablePlaybackStepArrivalSeconds(plan: TimetablePlaybackPlanDraft): number[] {
  const lastStepIndex = Math.max(0, plan.steps.length - 1)
  const holdSeconds = (stepIndex: number) => getTimetablePlatformStopHoldMs(plan.platformStops.find((stop) => stop.stepIndex === stepIndex)) / 1000
  const toArrival = (anchor: TimetablePlaybackTimingAnchor) => {
    const elapsedSeconds = getForwardTimetableDurationSeconds(plan.startSeconds, anchor.seconds)

    return anchor.kind === 'depart' ? elapsedSeconds - holdSeconds(anchor.stepIndex) : elapsedSeconds
  }
  const anchors = getTimetablePlaybackPlanTimingAnchors(plan)
  // The trip's last step: where a timed stop ends the trip, its arrival is
  // that stop's own anchor (e.g. PGL: SKG departure + run time) and the trip's
  // end time is the end of the dwell there. Otherwise the end time is the
  // arrival (PGC, the HGN end of a SB trip, SKG for a withdrawal).
  const terminalAnchor = anchors.find((anchor) => anchor.stepIndex === lastStepIndex)
  const points = [
    // The trip leaves its first step at its start time.
    { arrivalSeconds: -holdSeconds(0), stepIndex: 0 },
    ...anchors
      .filter((anchor) => anchor.stepIndex < lastStepIndex)
      .map((anchor) => ({ arrivalSeconds: toArrival(anchor), stepIndex: anchor.stepIndex })),
    ...(lastStepIndex > 0
      ? [{
          arrivalSeconds: terminalAnchor
            ? toArrival(terminalAnchor)
            : getForwardTimetableDurationSeconds(plan.startSeconds, plan.endSeconds),
          stepIndex: lastStepIndex,
        }]
      : []),
  ]
  const arrivals: number[] = new Array(plan.steps.length).fill(0)

  arrivals[0] = points[0].arrivalSeconds

  for (let pointIndex = 1; pointIndex < points.length; pointIndex += 1) {
    const from = points[pointIndex - 1].stepIndex
    const to = points[pointIndex]
    let holdsSeconds = 0
    let movingSteps = 0

    for (let stepIndex = from; stepIndex < to.stepIndex; stepIndex += 1) {
      holdsSeconds += holdSeconds(stepIndex)
      movingSteps += holdSeconds(stepIndex) > 0 ? 0 : 1
    }

    // The train stands on a stop's block for the hold and on every other
    // block for an equal share of the time left, so it enters the block after
    // a stop at the departure time. Too little time left: it runs late.
    const spareSeconds = Math.max(0, to.arrivalSeconds - arrivals[from] - holdsSeconds)
    const moveSeconds = movingSteps > 0 ? spareSeconds / movingSteps : 0
    const extraHoldSeconds = movingSteps > 0 ? 0 : spareSeconds / Math.max(1, to.stepIndex - from)

    for (let stepIndex = from + 1; stepIndex <= to.stepIndex; stepIndex += 1) {
      const previousHoldSeconds = holdSeconds(stepIndex - 1)

      arrivals[stepIndex] = arrivals[stepIndex - 1] + (previousHoldSeconds > 0 ? previousHoldSeconds + extraHoldSeconds : moveSeconds)
    }
  }

  return arrivals
}

// Steps whose time the timetable gives.
function getTimetablePlaybackPlanTimingAnchors(plan: TimetablePlaybackPlanDraft): TimetablePlaybackTimingAnchor[] {
  const anchors = [...getUncheckedTimetablePlaybackPlanTimingAnchors(plan)].sort((left, right) => left.stepIndex - right.stepIndex)
  const lastStepIndex = plan.steps.length - 1
  const startToEndSeconds = getForwardTimetableDurationSeconds(plan.startSeconds, plan.endSeconds)
  const validAnchors: TimetablePlaybackTimingAnchor[] = []
  let previous = { elapsedSeconds: 0, stepIndex: 0 }

  // Anchors must run forwards in step and in time, inside the trip. One that
  // does not is left out on its own; the others keep their times (B1: an
  // anchor at the trip's last stop used to drop them all). At the last step
  // only an arrival can be kept: there is no next block to leave into.
  for (const anchor of anchors) {
    const elapsedSeconds = getForwardTimetableDurationSeconds(plan.startSeconds, anchor.seconds)

    if (
      anchor.stepIndex <= previous.stepIndex
      || anchor.stepIndex > lastStepIndex
      || (anchor.stepIndex === lastStepIndex && anchor.kind !== 'arrive')
      || elapsedSeconds < previous.elapsedSeconds
      || elapsedSeconds > startToEndSeconds
    ) {
      continue
    }

    validAnchors.push(anchor)
    previous = { elapsedSeconds, stepIndex: anchor.stepIndex }
  }

  return validAnchors
}

function getUncheckedTimetablePlaybackPlanTimingAnchors(plan: TimetablePlaybackPlanDraft): TimetablePlaybackTimingAnchor[] {
  const bgkStop = plan.platformStops.find((stop) => stop.platformCode === 'BGK')
  const skgStop = plan.platformStops.find((stop) => stop.platformCode === 'SKG')

  // Through trains: SKG and BGK are timed (the HGN end of the stretch is the
  // trip's start for NB and its end for SB). The SKG time is the departure.
  if (plan.service === 'NB' && isTimetableNorthboundThroughRow(plan.row) && bgkStop && skgStop) {
    const times = getTimetableNorthboundThroughTimes(plan.row)

    return times
      ? [
          { kind: 'arrive', seconds: times.bgkSeconds, stepIndex: bgkStop.stepIndex },
          { kind: 'depart', seconds: times.skgSeconds, stepIndex: skgStop.stepIndex },
          ...getNorthboundPglArrivalAnchor(plan, times.skgSeconds),
        ]
      : []
  }

  if (plan.service === 'SB' && isTimetableSouthboundThroughRow(plan.row) && bgkStop && skgStop) {
    const times = getTimetableSouthboundThroughTimes(plan.row)

    return times
      ? [
          ...getSouthboundPglArrivalAnchor(plan),
          { kind: 'depart', seconds: times.skgSeconds, stepIndex: skgStop.stepIndex },
          { kind: 'arrive', seconds: times.bgkSeconds, stepIndex: bgkStop.stepIndex },
        ]
      : []
  }

  // A southbound trip that ends at SKG (a withdrawal): timed at PGL on the way.
  if (plan.service === 'SB') {
    return getSouthboundPglArrivalAnchor(plan)
  }

  if (
    plan.service !== 'NB'
    || normalizeTimetablePointCode(plan.row.originPoint) !== 'SKG'
    || normalizeTimetablePointCode(plan.row.stationPoint) !== 'SKG'
  ) {
    return []
  }

  const stationSeconds = parseTimetableSeconds(plan.row.stationTime)
  const platformStop = plan.platformStops.find((stop) => stop.platformCode === 'SKG' && stop.track === 'NB')

  if (stationSeconds === undefined || !platformStop || platformStop.stepIndex <= 0) {
    return []
  }

  const startToStationSeconds = getForwardTimetableDurationSeconds(plan.startSeconds, stationSeconds)
  const startToEndSeconds = getForwardTimetableDurationSeconds(plan.startSeconds, plan.endSeconds)

  if (startToStationSeconds > startToEndSeconds) {
    return []
  }

  return [
    { kind: 'depart', seconds: stationSeconds, stepIndex: platformStop.stepIndex },
    ...getNorthboundPglArrivalAnchor(plan, stationSeconds),
  ]
}

// Northbound rows give the run time from the SKG departure to the PGL arrival
// (PDF Weekday_03 schedule 1028: SKG 6:54:14 + 2:21 = PGL 6:56:35).
function getNorthboundPglArrivalAnchor(plan: TimetablePlaybackPlanDraft, skgDepartureSeconds: number): TimetablePlaybackTimingAnchor[] {
  const pglStop = plan.platformStops.find((stop) => stop.platformCode === 'PGL' && stop.track === 'NB')
  const runSeconds = parseTimetableRunSeconds(plan.row.runTime ?? '')

  return pglStop && runSeconds !== undefined && runSeconds >= 60 && runSeconds <= 300
    ? [{ kind: 'arrive', seconds: skgDepartureSeconds + runSeconds, stepIndex: pglStop.stepIndex }]
    : []
}

// Southbound rows from PGC: the PGL arrival from the PGC departure (schedule
// pages: 126 s from PGCN, 116 s from PGCS, OTES hours 129 s and 119 s).
function getSouthboundPglArrivalAnchor(plan: TimetablePlaybackPlanDraft): TimetablePlaybackTimingAnchor[] {
  const pglStop = plan.platformStops.find((stop) => stop.platformCode === 'PGL' && stop.track === 'SB')
  const times = getTimetableSouthboundPglTimes(plan.row)

  return pglStop && times ? [{ kind: 'arrive', seconds: times.arrivalSeconds, stepIndex: pglStop.stepIndex }] : []
}

// "m:ss" to seconds.
function parseTimetableRunSeconds(value: string) {
  const match = value.trim().match(/^(\d+):(\d\d)$/)

  return match ? (Number(match[1]) * 60) + Number(match[2]) : undefined
}

function getTimetablePlaybackFirstStepIndexFromSignedOffsets(stepSignedOffsetsMs: readonly number[]) {
  return stepSignedOffsetsMs.reduce<number | undefined>((currentStepIndex, delayMs, stepIndex) => (
    delayMs <= 0 ? stepIndex : currentStepIndex
  ), undefined) ?? 0
}

function getTimetablePlaybackElapsedSeconds(startSeconds: number, endSeconds: number, nowSeconds: number) {
  if (nowSeconds < startSeconds) {
    return 0
  }

  return Math.min(
    getForwardTimetableDurationSeconds(startSeconds, endSeconds),
    getForwardTimetableDurationSeconds(startSeconds, nowSeconds),
  )
}

export function getTimetablePlaybackFirstStepIndex(
  startSeconds: number,
  endSeconds: number,
  nowSeconds: number,
  stepCount: number,
) {
  if (nowSeconds < startSeconds || stepCount <= 1) {
    return 0
  }

  const durationSeconds = Math.max(1, getForwardTimetableDurationSeconds(startSeconds, endSeconds))
  const elapsedSeconds = getTimetablePlaybackElapsedSeconds(startSeconds, endSeconds, nowSeconds)
  const lastStepIndex = stepCount - 1

  return Math.min(lastStepIndex, Math.floor((elapsedSeconds / durationSeconds) * lastStepIndex))
}

export function createTimetablePlaybackStepOffsets(
  startSeconds: number,
  endSeconds: number,
  nowSeconds: number,
  stepCount: number,
  options: { clamp?: boolean } = {},
) {
  const shouldClamp = options.clamp ?? true
  const durationSeconds = Math.max(1, getForwardTimetableDurationSeconds(startSeconds, endSeconds))
  const lastStepIndex = Math.max(0, stepCount - 1)
  const startOffsetSeconds = nowSeconds < startSeconds
    ? startSeconds - nowSeconds
    : 0
  const elapsedSeconds = getTimetablePlaybackElapsedSeconds(startSeconds, endSeconds, nowSeconds)

  return Array.from({ length: stepCount }, (_, stepIndex) => {
    const stepElapsedSeconds = lastStepIndex === 0
      ? 0
      : (durationSeconds * stepIndex) / lastStepIndex

    const offsetMs = (startOffsetSeconds + stepElapsedSeconds - elapsedSeconds) * 1000

    return shouldClamp ? Math.max(0, offsetMs) : offsetMs
  })
}

export function getTimetablePlaybackStepDirection(
  plan: Pick<TimetablePlaybackPlan, 'service' | 'steps'>,
  stepIndex: number,
): TrainState['direction'] {
  const currentStep = plan.steps[stepIndex]
  const nextStep = plan.steps[stepIndex + 1]
  const previousStep = plan.steps[stepIndex - 1]

  if (currentStep && nextStep) {
    const deltaX = nextStep.point.x - currentStep.point.x

    return deltaX < 0 ? 'left' : 'right'
  }

  if (currentStep && previousStep) {
    const deltaX = currentStep.point.x - previousStep.point.x

    return deltaX < 0 ? 'left' : 'right'
  }

  return plan.service === 'SB' ? 'left' : 'right'
}

function createTimetablePlaybackTrain(
  plan: TimetablePlaybackPlan,
  step: TrainRouteAnimationStep,
  stepIndex: number,
  lastStepIndex: number,
  isStationStopped = false,
): TrainState {
  const routePlaybackComplete = stepIndex >= lastStepIndex && !isStationStopped
  const waitingAtStation = isStationStopped || stepIndex >= lastStepIndex

  return {
    direction: getTimetablePlaybackStepDirection(plan, stepIndex),
    id: plan.trainId,
    isMoving: !routePlaybackComplete && stepIndex < lastStepIndex && !isStationStopped,
    lineMapVisible: routePlaybackComplete ? false : true,
    occupancySegmentId: !routePlaybackComplete ? step.segmentId : undefined,
    readinessMode: 'MAINLINE_SERVICE',
    scheduleNumber: plan.scheduleNumber,
    service: plan.service,
    status: waitingAtStation ? 'WAIT' : 'RUN',
    timetablePlayback: true,
    trainNumber: plan.trainId,
    x: step.point.x,
    y: step.point.y,
  }
}

export function upsertTimetablePlaybackTrain(
  trains: readonly TrainState[],
  plan: TimetablePlaybackPlan,
  step: TrainRouteAnimationStep,
  stepIndex: number,
  lastStepIndex: number,
  isStationStopped = false,
): TrainState[] {
  const trainExists = trains.some((train) => train.id === plan.trainId)
  const playbackTrain = createTimetablePlaybackTrain(plan, step, stepIndex, lastStepIndex, isStationStopped)

  if (!trainExists) {
    return [...trains, playbackTrain]
  }

  return trains.map((train) => (
    train.id === plan.trainId
      ? {
          ...train,
          ...playbackTrain,
          doorFailureState: train.doorFailureState,
          itamaAuthorisedPreparationConfirmed: train.itamaAuthorisedPreparationConfirmed,
          itamaGranted: train.itamaGranted,
          itamaNotAuthorisedPreparationConfirmed: train.itamaNotAuthorisedPreparationConfirmed,
          itamaStatus: train.itamaStatus,
          readinessMode: train.readinessMode ?? playbackTrain.readinessMode,
        }
      : train
  ))
}
