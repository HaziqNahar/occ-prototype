import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { getServerRestartNotice, holdSessionAfterServerStop } from '../../src/session-commands/serverRestart'
import { createSimPatch } from '../../src/session-commands/simPatch'
import { createTimetableStateAt } from '../../src/screens/line-map/timetablePlaybackController'
import { getOccMidnightMs } from '../../src/serverTime'
import { createInitialSession } from '../../src/sessionState'
import { getTimetableClockSeconds } from '../../src/timetableClockState'
import { createTrainingScenarioStartSession } from '../../src/trainingScenarios'
import type { OccSessionState } from '../../src/types'
import { startBackend, stopBackend, testTrainer } from './support/backend'

// A server restart mid-lesson: the run comes back PAUSED with lesson time held
// where the server was last alive; nobody fails; the trainer presses Resume
// (design C.1, Haziq 11 Dec).

// As a function.
{
  const running = createTrainingScenarioStartSession(createInitialSession(), 'PSD_FAULT', 'PSD obstructed')
  const lastAlive = running.timetableClock.playbackStartEpochMs + 42_000
  const reading = getTimetableClockSeconds(running.timetableClock, lastAlive)
  const held = holdSessionAfterServerStop(running, lastAlive)

  assert.equal(held.scenarioMode, 'PAUSED')
  assert.equal(held.timetableClock.mode, 'HELD')
  assert.equal(getTimetableClockSeconds(held.timetableClock, lastAlive + 3_600_000), reading)
  assert.equal(held.runPause?.reason, 'SERVER_RESTART')
  assert.equal(held.runLedger.outcome, undefined, 'no Fail')
  assert.match(getServerRestartNotice(held) ?? '', /^The server restarted\. Lesson time held at \d{2}:\d{2}:\d{2}\. Press Resume\.$/)

  // A paused run, or nothing running, is left as it was.
  assert.equal(holdSessionAfterServerStop(held, lastAlive + 5000), held)

  const idle = createInitialSession()

  assert.equal(holdSessionAfterServerStop(idle, lastAlive), idle)
  assert.equal(getServerRestartNotice(idle), null)
}

// The real server, killed mid-lesson and started again on the same data.
const dataDir = await mkdtemp(path.join(tmpdir(), 'occ-server-restart-'))

try {
  // A running lesson left by an earlier server.
  await writeFile(path.join(dataDir, 'session.json'), JSON.stringify(createTrainingScenarioStartSession(createInitialSession(), 'PSD_FAULT', 'PSD obstructed')))

  const first = await startBackend(dataDir)
  let killedAtReading: number

  try {
    assert.equal((await first.command(testTrainer, { state: 'RESUME', type: 'SET_SCENARIO_STATE' })).body.accepted, true)
    await new Promise((resolve) => setTimeout(resolve, 1500))

    const running = (await first.snapshot()).session as OccSessionState
    const { serverNow } = await first.getJson<{ serverNow: number }>('/api/time')

    assert.equal(running.scenarioMode, 'RUNNING')
    killedAtReading = getTimetableClockSeconds(running.timetableClock, serverNow)
  } finally {
    // Abrupt on Windows (TerminateProcess): the case that matters.
    await stopBackend(first.backend)
  }

  await new Promise((resolve) => setTimeout(resolve, 3000))

  const second = await startBackend(dataDir)

  try {
    const restored = (await second.snapshot()).session as OccSessionState
    const heldReading = getTimetableClockSeconds(restored.timetableClock, Date.now())

    assert.equal(restored.scenarioMode, 'PAUSED')
    assert.equal(restored.runPause?.reason, 'SERVER_RESTART')
    assert.equal(restored.timetableClock.mode, 'HELD')
    assert.ok(Math.abs(heldReading - killedAtReading) <= 2, `lesson time held within 2 s of the kill (${heldReading} vs ${killedAtReading})`)
    assert.equal(restored.runLedger.outcome, undefined, 'nobody fails')
    assert.equal(restored.evidenceLog.some((row) => row.action === 'Run paused: the server restarted'), true)

    // Resume runs on from the held time.
    assert.equal((await second.command(testTrainer, { state: 'RESUME', type: 'SET_SCENARIO_STATE' })).body.accepted, true)

    const resumed = (await second.snapshot()).session as OccSessionState

    assert.equal(resumed.scenarioMode, 'RUNNING')
    assert.equal(resumed.timetableClock.mode, 'PLAYBACK')
    assert.ok(Math.abs(resumed.timetableClock.playbackStartSeconds - heldReading) < 0.001)
  } finally {
    await stopBackend(second.backend)
  }
} finally {
  await rm(dataDir, { force: true, recursive: true })
}

// Live traffic (no lesson), the server killed and started again: every train
// that was on the map comes back on the same block at the same point (R22:
// 309 standing at PGCS was reset off the map for ~16 s, because its x there,
// 4460, is 3 px from its roster x and 3 was an old-layout offset).
{
  const trafficDir = await mkdtemp(path.join(tmpdir(), 'occ-server-restart-traffic-'))

  try {
    const first = await startBackend(trafficDir)
    let before: Map<string, string>

    try {
      const idle = (await first.snapshot()).session as OccSessionState
      // 07:05:05 on the OCC day: 309 stands at PGCS, 310 at PGCN, trains on
      // the NB and SB mainlines.
      const at = new Date(getOccMidnightMs(Date.now()) + ((7 * 3600) + (5 * 60) + 5) * 1000)
      const traffic = createTimetableStateAt(idle, at, new Set())
      const patch = createSimPatch(idle, traffic)

      assert.ok(patch)
      assert.equal((await first.command(testTrainer, { patch, type: 'SIM_UPDATE' }, undefined, { sourceId: 'line-map-test' })).body.accepted, true)

      const shown = (await first.snapshot()).session as OccSessionState

      before = onMap(shown)
      assert.equal(before.get('309'), 'rail-1108|4460|508', '309 stands at PGCS before the restart')
      assert.ok(before.size >= 8, `live traffic on the map (${before.size} trains)`)

      // The server saves within a second of a change.
      await new Promise((resolve) => setTimeout(resolve, 1500))
    } finally {
      await stopBackend(first.backend)
    }

    const second = await startBackend(trafficDir)

    try {
      const after = onMap((await second.snapshot()).session as OccSessionState)

      assert.deepEqual([...after].sort(), [...before].sort(), 'every train back on its block, at its point')
    } finally {
      await stopBackend(second.backend)
    }
  } finally {
    await rm(trafficDir, { force: true, recursive: true })
  }
}

function onMap(session: OccSessionState) {
  return new Map(session.trains
    .filter((train) => train.lineMapVisible)
    .map((train) => [train.id, `${train.occupancySegmentId}|${Math.round(train.x)}|${Math.round(train.y)}`]))
}
