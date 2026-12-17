import { getNelTimetableServices } from '../data/nelTimetable'
import { parseTimetableSeconds } from '../screens/line-map/timetableServiceState'
import { getTimedLessonTrains, LESSON_TIMETABLE } from './launchLessonTrains'
import type { LaunchLesson, TimedLessonDeadlineRule, TimedLessonService, TimedLessonTrain } from './launchLessonTrains'

// SBST's timed withdrawal lessons (Haziq, 4 and 11 Dec): the timetable's
// withdrawals from PGC NB ("W'draw" trips from PGCN), taken in timetable order
// from the lesson's start time, 4 trains a lesson. Each train arrives at PGC
// NB at its timetable arrival time (the trip that brings it in) and must have
// departed PGC NB for the depot before the next train arrives there (the
// rule below).

const PGC_NB = 'PGCN'

export type WithdrawalLessonService = TimedLessonService & {
  // The train's timetable arrival at PGC NB: when it appears there.
  arrivalSeconds: number
  // The schedule number of the trip that brought it to PGC NB.
  arrivalScheduleNumber: string
}

export type WithdrawalLessonTrain = WithdrawalLessonService & TimedLessonTrain

export type WithdrawalLesson = Omit<LaunchLesson, 'trains'> & {
  trains: readonly WithdrawalLessonTrain[]
}

// The timetable's withdrawals from PGC NB, timed by their PGCN departure
// (originTime), with the arrival at PGCN of the trip before.
export function getPgcWithdrawalServices(): WithdrawalLessonService[] {
  const services = getNelTimetableServices(LESSON_TIMETABLE)

  return services
    .filter((service) => service.originPoint === PGC_NB && service.notes.some((note) => note.includes("W'draw")))
    .flatMap((service) => {
      const seconds = parseTimetableSeconds(service.originTime)
      const arrival = services
        .filter((trip) => trip.serviceNo === service.serviceNo && trip.destinationPoint === PGC_NB)
        .map((trip) => ({ seconds: parseTimetableSeconds(trip.destinationTime), trip }))
        .filter((trip): trip is { seconds: number; trip: typeof service } => (
          trip.seconds !== undefined && seconds !== undefined && trip.seconds <= seconds
        ))
        .sort((left, right) => right.seconds - left.seconds)[0]

      return seconds === undefined || !arrival
        ? []
        : [{
            arrivalScheduleNumber: arrival.trip.scheduleNo,
            arrivalSeconds: arrival.seconds,
            scheduleNumber: service.scheduleNo,
            seconds,
            trainId: service.serviceNo,
          }]
    })
}

// Every arrival at PGC NB in the timetable (any service), in time order.
export function getPgcArrivals(): { seconds: number; trainId: string }[] {
  return getNelTimetableServices(LESSON_TIMETABLE)
    .filter((service) => service.destinationPoint === PGC_NB)
    .flatMap((service) => {
      const seconds = parseTimetableSeconds(service.destinationTime)

      return seconds === undefined ? [] : [{ seconds, trainId: service.serviceNo }]
    })
    .sort((left, right) => left.seconds - right.seconds)
}

// The withdrawal Fail line (Haziq, 11 Dec): the train must leave PGC NB before
// the next train, of any service, arrives there. Otherwise the platform piles
// up and the lesson ends as a Fail (336 before 09:04:01, when 338 arrives).
// The one place to change the rule.
export const withdrawalDeadlineRule: TimedLessonDeadlineRule = (service) => {
  const arrivalSeconds = (service as WithdrawalLessonService).arrivalSeconds
  const next = getPgcArrivals().find((arrival) => arrival.seconds > arrivalSeconds)

  return next ? { deadlineSeconds: next.seconds, deadlineTrainId: next.trainId } : undefined
}

function withdrawalLesson(id: string, incident: string, title: string, startSeconds: number, count: number): WithdrawalLesson {
  return {
    id,
    incident,
    startSeconds,
    title,
    trains: getTimedLessonTrains(getPgcWithdrawalServices(), startSeconds, count, withdrawalDeadlineRule),
  }
}

// AM keeps the id 'train-withdrawal', so History keeps the Train Withdrawal runs.
export const withdrawalLessons: readonly WithdrawalLesson[] = [
  withdrawalLesson('train-withdrawal', 'AM peak', 'Train withdrawal – AM peak', 9 * 60 * 60, 4),
  withdrawalLesson('train-withdrawal-pm', 'PM peak', 'Train withdrawal – PM peak', 21 * 60 * 60, 4),
]

export function getWithdrawalLesson(scenarioId: string) {
  return withdrawalLessons.find((lesson) => lesson.id === scenarioId)
}
