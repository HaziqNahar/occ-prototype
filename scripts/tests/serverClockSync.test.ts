import assert from 'node:assert/strict'
import {
  estimateServerOffset,
  SERVER_CLOCK_AHEAD_LIMIT_MS,
  SERVER_CLOCK_BEHIND_LIMIT_MS,
  shouldResyncServerClock,
  syncServerClock,
} from '../../src/serverClock'
import { serverNowMs, setServerNowSource } from '../../src/serverTime'

// The browser's estimate of the server's time (design A.4).

const serverTime = Date.UTC(2026, 11, 10, 23, 5, 12)

// The shortest round trip wins; half of it is added for the way back.
{
  const estimate = estimateServerOffset([
    { receivedAt: 1_000_400, sentAt: 1_000_000, serverNow: serverTime },
    { receivedAt: 2_000_040, sentAt: 2_000_000, serverNow: serverTime + 1_000_000 + 20 },
    { receivedAt: 3_000_900, sentAt: 3_000_000, serverNow: serverTime + 2_000_000 },
  ])

  assert.equal(estimate?.roundTripMs, 40)
  // Server time at arrival = serverNow + 20 ms; this PC read 2_000_040 then.
  assert.equal(estimate?.offsetMs, serverTime + 1_000_000 + 40 - 2_000_040)
}

// A PC clock set wrong (here 10 minutes fast and in another zone) has no
// effect: the offset carries it, the server's time comes out the same.
{
  const wrongBy = 10 * 60_000
  const right = estimateServerOffset([{ receivedAt: 5_000_020, sentAt: 5_000_000, serverNow: serverTime }])!
  const wrong = estimateServerOffset([{ receivedAt: 5_000_020 + wrongBy, sentAt: 5_000_000 + wrongBy, serverNow: serverTime }])!

  assert.equal(5_000_020 + right.offsetMs, 5_000_020 + wrongBy + wrong.offsetMs)
}

// Bad answers are left out; none at all leaves the clock as it was.
assert.equal(estimateServerOffset([]), null)
assert.equal(estimateServerOffset([{ receivedAt: 10, sentAt: 20, serverNow: serverTime }]), null)
assert.equal(estimateServerOffset([{ receivedAt: 20, sentAt: 10, serverNow: Number.NaN }]), null)

// syncServerClock installs the estimate: serverNowMs() then reads the server's
// time, whatever this machine's clock says. A server that cannot be reached
// changes nothing.
{
  const estimate = await syncServerClock(async () => serverTime, 3)

  assert.ok(estimate)
  assert.ok(Math.abs(serverNowMs() - serverTime) < 1000, 'reads the server\'s time')

  const before = serverNowMs()
  const failed = await syncServerClock(async () => { throw new Error('offline') }, 3)

  assert.equal(failed, null)
  assert.ok(Math.abs(serverNowMs() - before) < 1000, 'unchanged')
  setServerNowSource(null)
}

// A message's server time that disagrees with the estimate sets the clock
// again: behind it (this PC's clock went back, or slept), or far ahead.
{
  const stamp = serverTime

  assert.equal(shouldResyncServerClock(stamp + 50, stamp), false, 'a message just delivered')
  assert.equal(shouldResyncServerClock(stamp + SERVER_CLOCK_AHEAD_LIMIT_MS - 1, stamp), false, 'a slow delivery')
  assert.equal(shouldResyncServerClock(stamp - SERVER_CLOCK_BEHIND_LIMIT_MS - 1, stamp), true, 'behind the server')
  assert.equal(shouldResyncServerClock(stamp + SERVER_CLOCK_AHEAD_LIMIT_MS + 1, stamp), true, 'far ahead')
  assert.equal(shouldResyncServerClock(stamp, undefined), false, 'no stamp')
}
