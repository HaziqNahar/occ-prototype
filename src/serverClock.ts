import { setServerNowSource } from './serverTime'

// Every screen shows the server's time, not its own PC's (design A.4). The
// browser asks the server for its time a few times and keeps the answer with
// the shortest round trip; half the trip is added for the way back. From then
// on the server's time is this PC's steady clock plus that offset, so a PC
// whose clock is wrong, or in another time zone, still shows the same time.

export type ServerTimeSample = {
  // This PC's steady clock when the request went and when the answer came.
  receivedAt: number
  sentAt: number
  serverNow: number
}

const localNow = () => performance.timeOrigin + performance.now()

// The offset (server minus this PC) from the sample with the shortest round trip.
export function estimateServerOffset(samples: readonly ServerTimeSample[]) {
  const best = samples
    .filter((sample) => Number.isFinite(sample.serverNow) && sample.receivedAt >= sample.sentAt)
    .reduce<ServerTimeSample | null>((current, sample) => (
      !current || sample.receivedAt - sample.sentAt < current.receivedAt - current.sentAt ? sample : current
    ), null)

  return best ? { offsetMs: best.serverNow + (best.receivedAt - best.sentAt) / 2 - best.receivedAt, roundTripMs: best.receivedAt - best.sentAt } : null
}

// Every message from the server carries its time when sent. Our estimate at
// arrival can only be a little later than that: if it is earlier, or far
// later, this PC's clock moved (sleep, a correction) and the clock is set again.
export const SERVER_CLOCK_BEHIND_LIMIT_MS = 1000
export const SERVER_CLOCK_AHEAD_LIMIT_MS = 5000

export function shouldResyncServerClock(estimateMs: number, stampedServerNow: number | undefined) {
  if (stampedServerNow === undefined || !Number.isFinite(stampedServerNow)) {
    return false
  }

  const lead = estimateMs - stampedServerNow

  return lead < -SERVER_CLOCK_BEHIND_LIMIT_MS || lead > SERVER_CLOCK_AHEAD_LIMIT_MS
}

// Sets this window's server time from `samples` answers of fetchServerTime.
// Leaves it as it was when the server cannot be reached.
export async function syncServerClock(fetchServerTime: () => Promise<number>, samples = 5) {
  const answers: ServerTimeSample[] = []

  for (let index = 0; index < samples; index += 1) {
    const sentAt = localNow()

    try {
      const serverNow = await fetchServerTime()

      answers.push({ receivedAt: localNow(), sentAt, serverNow })
    } catch {
      break
    }
  }

  const estimate = estimateServerOffset(answers)

  if (estimate) {
    setServerNowSource(() => localNow() + estimate.offsetMs)
  }

  return estimate
}
