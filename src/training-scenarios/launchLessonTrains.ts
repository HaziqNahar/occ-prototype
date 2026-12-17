import { getNelTimetableServices } from '../data/nelTimetable'
import { parseTimetableSeconds } from '../screens/line-map/timetableServiceState'

// SBST's timed lessons. A lesson starts at a timetable time and takes the
// first N timetable services of one kind from then on; each service has a
// deadline (the rule of its kind: a launch train's scoring lines below, a
// withdrawal train's in withdrawalLessonTrains.ts). The launch lessons take
// RT1 insertions ("RT1 Ins"): the trainee launches each train by hand, in
// timetable order, to SKG NB ahead of the next through train.

// The lessons run on this timetable (the train numbers are Weekday 03's).
export const LESSON_TIMETABLE = 'NEL_OTES_Weekday_03' as const
// Source of the evidence row that records a missed deadline (the run's Fail).
export const LESSON_TIMING_SOURCE = 'Lesson timing'
// A launch train appears at RT1 two minutes before its scheduled SKG arrival.
export const LAUNCH_LESSON_RT1_LEAD_SECONDS = 2 * 60

export type TimedLessonService = {
  // The service's dwell at SKG, seconds (launch trains).
  dwellSeconds?: number
  scheduleNumber: string
  // The service's scheduled time (for an RT1 insertion: its SKG arrival).
  seconds: number
  trainId: string
}

export type TimedLessonTrain = TimedLessonService & {
  // The Fail line: the train must be done by this (a launch train stopped at
  // SKG NB, a withdrawal train departed PGC NB).
  deadlineSeconds: number
  // The train this line is set by (the next through train / next arrival).
  deadlineTrainId: string
}

// A lesson's deadline rule: a service's deadline, given the next service of
// the same kind in the timetable (none: the service has no deadline).
export type TimedLessonDeadlineRule = (
  service: TimedLessonService,
  next: TimedLessonService | undefined,
) => Pick<TimedLessonTrain, 'deadlineSeconds' | 'deadlineTrainId'> | undefined

// The next service's scheduled time (the rule before the 15 Dec Fail lines).
export const nextServiceDeadline: TimedLessonDeadlineRule = (_service, next) => (
  next ? { deadlineSeconds: next.seconds, deadlineTrainId: next.trainId } : undefined
)

// No timetable row gives the run from Buangkok to SKG NB (the timetable lists
// SKG only), so the client's figure is used: 1:28.
export const BGK_TO_SKG_RUN_SECONDS = 88
// A through train's dwell at SKG NB when the timetable gives none.
const DEFAULT_SKG_DWELL_SECONDS = 35

function parseMinutesSeconds(value: string) {
  const [minutes, seconds] = value.split(':').map(Number)

  return Number.isFinite(minutes) && Number.isFinite(seconds) ? minutes * 60 + seconds : undefined
}

// The timetable's northbound through trains at SKG NB (not RT1 insertions)
// with their SKG NB arrival: the SKG time is the departure, so the arrival is
// that minus the train's dwell.
export function getSkgThroughArrivals(): { arrivalSeconds: number; trainId: string }[] {
  return getNelTimetableServices(LESSON_TIMETABLE)
    .filter((service) => service.stationPoint === 'SKG' && service.direction === 'NB' && !service.notes.includes('RT1 Ins'))
    .flatMap((service) => {
      const departure = parseTimetableSeconds(service.stationTime)
      const dwell = parseMinutesSeconds(service.dwell) ?? DEFAULT_SKG_DWELL_SECONDS

      return departure === undefined ? [] : [{ arrivalSeconds: departure - dwell, trainId: service.serviceNo }]
    })
    .sort((left, right) => left.arrivalSeconds - right.arrivalSeconds)
}

// The launch Fail line (client rule, 15 Dec). N is the next northbound through
// train at SKG NB after the launch train L (its SKG arrival after L's). L must
// be stopped at SKG NB by N's Buangkok departure (N's SKG arrival minus the run
// from Buangkok): exactly at that second is on time (313: 07:03:25), a second
// later is a Fail. There are no points.
export const launchFailRule: TimedLessonDeadlineRule = (service) => {
  const next = getSkgThroughArrivals().find((through) => through.arrivalSeconds > service.seconds)

  if (!next) {
    return undefined
  }

  return {
    deadlineSeconds: next.arrivalSeconds - BGK_TO_SKG_RUN_SECONDS,
    deadlineTrainId: next.trainId,
  }
}

// The first `count` services at or after `startSeconds`, in time order, each
// with its deadline by `deadline` (the launch rule unless given).
export function getTimedLessonTrains<Service extends TimedLessonService>(
  services: readonly Service[],
  startSeconds: number,
  count: number,
  deadline: TimedLessonDeadlineRule = nextServiceDeadline,
): (Service & TimedLessonTrain)[] {
  const ordered = [...services].sort((left, right) => left.seconds - right.seconds)
  const first = ordered.findIndex((service) => service.seconds >= startSeconds)

  if (first < 0) {
    return []
  }

  return ordered.slice(first, first + count).flatMap((service, index) => {
    const due = deadline(service, ordered[first + index + 1])

    return due ? [{ ...service, ...due }] : []
  })
}

// The timetable's RT1 insertions, timed by their SKG arrival (originTime).
export function getRt1InsertionServices(): TimedLessonService[] {
  return getNelTimetableServices(LESSON_TIMETABLE)
    .filter((service) => service.notes.includes('RT1 Ins'))
    .flatMap((service) => {
      const seconds = parseTimetableSeconds(service.originTime)

      return seconds === undefined
        ? []
        : [{ dwellSeconds: parseMinutesSeconds(service.dwell), scheduleNumber: service.scheduleNo, seconds, trainId: service.serviceNo }]
    })
}

export type LaunchLesson = {
  id: string
  // Shown on the console's incident list.
  incident: string
  startSeconds: number
  title: string
  trains: readonly TimedLessonTrain[]
}

function launchLesson(id: string, incident: string, title: string, startSeconds: number, count: number): LaunchLesson {
  return { id, incident, startSeconds, title, trains: getTimedLessonTrains(getRt1InsertionServices(), startSeconds, count, launchFailRule) }
}

// AM keeps the id 'train-launch', so History keeps the Train Launch runs.
export const launchLessons: readonly LaunchLesson[] = [
  launchLesson('train-launch', 'AM peak', 'Manual train launch – AM peak', 7 * 60 * 60, 3),
  launchLesson('train-launch-pm', 'PM peak', 'Manual train launch – PM peak', 17 * 60 * 60, 3),
]

export function getLaunchLesson(scenarioId: string) {
  return launchLessons.find((lesson) => lesson.id === scenarioId)
}

// When a launch train appears at RT1.
export function getLaunchTrainAppearSeconds(train: TimedLessonTrain) {
  return train.seconds - LAUNCH_LESSON_RT1_LEAD_SECONDS
}

// HH:MM:SS for a number of seconds into the timetable day.
export function formatLessonTime(seconds: number) {
  const whole = Math.max(0, Math.floor(seconds))

  return [Math.floor(whole / 3600) % 24, Math.floor(whole / 60) % 60, whole % 60]
    .map((part) => String(part).padStart(2, '0'))
    .join(':')
}
