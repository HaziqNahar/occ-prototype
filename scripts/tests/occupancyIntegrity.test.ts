import assert from 'node:assert/strict'
import { applySessionCommand } from '../../src/session-commands/applySessionCommand'
import { setLineMapLostChecksForTests } from '../../src/session-commands/lineMapLost'
import type { SessionActor, SessionCommand } from '../../src/session-commands/types'
import { applySimPatch, keepOneTrainPerBlock } from '../../src/session-commands/simPatch'
import {
  createAutomaticTimetableMovementAuthorities,
  filterTimetableRowsForAutomaticMovement,
  scheduleTimetablePlaybackPlans,
} from '../../src/screens/line-map/timetablePlaybackController'
import { getSecondsIntoTimetableDay } from '../../src/screens/line-map/timetableServiceState'
import { getTimetableClockNow } from '../../src/timetableClockState'
import { findBlockClashes, formatBlockClashes, getTrainOccupiedSegmentId } from '../../src/screens/line-map/trainOccupancy'
import { createInitialSession } from '../../src/sessionState'
import { setWrongCommandChecksForTests } from '../../src/training-scenarios/wrongCommand'
import type { OccSessionState, TrainingMode } from '../../src/types'
import { atLessonTime } from './support/lesson'
import { createVirtualRun } from './support/virtualPlayback'

// One train per block, always (P0, 17 Dec 2026). Two trains were drawn on one
// block (301 and 304 on 710 at PGL) after a lesson was loaded again: the new
// lesson's line was worked out on top of the trains' old places. Here every
// timed lesson is loaded, run, paused, failed, retried, stopped and changed,
// in Practice and Assessment, AM and PM, with the Line Map's playback and the
// server together; Door Fault is loaded and started across the training area.
// After every committed change (each window update, each server tick, each
// trainer command) no two trains on the map share a block; at each Load the
// line is exactly the line a fresh session loads: every train there, on its
// block, with its schedule.

setLineMapLostChecksForTests(false)
setWrongCommandChecksForTests(false)

const trainer: SessionActor = { name: 'Trainer', role: 'trainer' }
const TRAINEE = { email: 'alex.tan', joinedAt: '07:00', monitor: 'Line Map', name: 'Alex Tan', role: 'Traffic Controller', status: 'Joined' }

type Lesson = { incident: 'AM peak' | 'PM peak'; kind: 'TRAIN_LAUNCH' | 'TRAIN_WITHDRAWAL'; startSeconds: number }

const LESSONS: readonly Lesson[] = [
  { incident: 'AM peak', kind: 'TRAIN_LAUNCH', startSeconds: 7 * 3600 },
  { incident: 'PM peak', kind: 'TRAIN_LAUNCH', startSeconds: 17 * 3600 },
  { incident: 'AM peak', kind: 'TRAIN_WITHDRAWAL', startSeconds: 9 * 3600 },
  { incident: 'PM peak', kind: 'TRAIN_WITHDRAWAL', startSeconds: 21 * 3600 },
]

const name = (lesson: Lesson, mode: TrainingMode) => `${lesson.kind} ${lesson.incident} ${mode}`

function loadCommand(lesson: Lesson, mode: TrainingMode, session: OccSessionState): SessionCommand {
  return { duration: '15:00', incident: lesson.incident, kind: lesson.kind, timetableName: session.timetableName, trainingMode: mode, type: 'LOAD_SCENARIO' }
}

function load(session: OccSessionState, lesson: Lesson, mode: TrainingMode, now?: number) {
  const result = applySessionCommand(session, loadCommand(lesson, mode, session), { actor: trainer, now })

  assert.equal(result.accepted, true, `LOAD_SCENARIO: ${result.reason}`)
  return result.session
}

const visible = (session: OccSessionState) => session.trains.filter((train) => train.lineMapVisible)
// Each train on the map: its block, its place and its schedule.
const placement = (session: OccSessionState) => [
  ...visible(session).map((train) => `${train.id}/${train.scheduleNumber}/${train.occupancySegmentId}/${train.x}/${train.y}`).sort(),
  // The rails each train holds, and the lesson's required routes.
  ...Object.values(session.lineMap.routeSegments).map((segment) => `${segment.segmentId}:${segment.status}:${segment.trainId}`).sort(),
  JSON.stringify(session.routeFleetStatuses ?? {}),
]

function assertOneTrainPerBlock(session: OccSessionState, where: string) {
  const clashes = findBlockClashes(session.trains)

  assert.equal(clashes.length, 0, `${where}: two trains on one block: ${formatBlockClashes(clashes)}`)
}

// The line a fresh session shows when this lesson is loaded.
const cleanLoads = new Map<string, readonly string[]>()

function cleanLoad(lesson: Lesson, mode: TrainingMode) {
  const key = name(lesson, mode)

  if (!cleanLoads.has(key)) {
    const fresh = load(createInitialSession(), lesson, mode)

    assertOneTrainPerBlock(fresh, `${key} fresh Load`)
    cleanLoads.set(key, placement(fresh))
  }

  return cleanLoads.get(key)!
}

function assertLessonStartLine(session: OccSessionState, lesson: Lesson, mode: TrainingMode, where: string) {
  assert.equal(session.scenarioMode, 'READY', `${where}: Ready`)
  assert.equal(session.timetableClock.playbackStartSeconds, lesson.startSeconds, `${where}: at the lesson's start time`)
  assertOneTrainPerBlock(session, where)
  assert.deepEqual(placement(session), cleanLoad(lesson, mode), `${where}: every train where a fresh Load puts it, with its schedule, rails and required routes`)
}

const train = (session: OccSessionState, trainId: string) => visible(session).find((item) => item.id === trainId)

// Where the playback takes a train off the map: the end of the training
// area towards Hougang (rail-520), and Sengkang southbound where a trip ends
// there (rail-618). A train never leaves the map anywhere else.
const TRIP_END_SEGMENT_IDS: ReadonlySet<string> = new Set(['rail-520', 'rail-618'])

// A run with the Line Map's playback; every committed change is checked.
function startVirtualRun(session: OccSessionState, now: number, label: () => string) {
  let commits = 0
  let before = session
  const run = createVirtualRun(session, now, (next, what) => {
    const where = `${label()} after ${what} at ${Math.round((run.now - now) / 1000)} s`

    commits += 1
    assertOneTrainPerBlock(next, where)

    if (what === 'patch') {
      visible(before).forEach((was) => {
        if (!train(next, was.id)) {
          assert.ok(TRIP_END_SEGMENT_IDS.has(getTrainOccupiedSegmentId(was) ?? ''), `${where}: ${was.id} left the map from ${getTrainOccupiedSegmentId(was)}`)
        }
      })
    }

    before = next
  })

  return { commits: () => commits, run }
}

// 1. The two reloads that put two trains on one block (Codex's reproduction):
// Launch AM loaded again at 07:03:20 and after its missed departure ended the
// run; Withdrawal AM loaded again at 09:04:00 and after its end.
{
  const lesson = LESSONS[0]
  const loaded = load(createInitialSession(), lesson, 'PRACTICE')
  const started = applySessionCommand(loaded, { type: 'START_SCENARIO' }, { actor: trainer }).session
  const start = atLessonTime(started, lesson.startSeconds)
  let label = 'Launch AM first run'
  const { run } = startVirtualRun(started, start, () => label)

  run.runTo(start + 200_000)
  const reloaded = load(run.session, lesson, 'PRACTICE', run.now)

  assertLessonStartLine(reloaded, lesson, 'PRACTICE', 'Launch AM loaded again at 07:03:20')
  assert.equal(train(reloaded, '301')?.occupancySegmentId, 'rail-710')
  assert.equal(train(reloaded, '304')?.occupancySegmentId, 'rail-1108', '304 stands at PGC')
  assert.equal(train(reloaded, '304')?.scheduleNumber, '1028', '304 is on its turnback trip')
  assert.equal(train(reloaded, '309')?.occupancySegmentId, 'rail-707')
  assert.equal(reloaded.lineMap.routeSegments['rail-710']?.trainId, '301', '710 is held for 301')

  run.runTo(start + 400_000, (session) => session.scenarioMode !== 'RUNNING')
  assert.equal(run.session.scenarioMode, 'COMPLETE', 'the missed departure ended the run')
  label = 'Launch AM after the missed departure'

  const again = load(run.session, lesson, 'PRACTICE', run.now)

  assertLessonStartLine(again, lesson, 'PRACTICE', 'Launch AM loaded again after the missed departure')
  assert.equal(train(again, '304')?.occupancySegmentId, 'rail-1108')
  assert.equal(again.lineMap.routeSegments['rail-710']?.trainId, '301')
  assertLessonStartLine(load(again, lesson, 'PRACTICE', run.now), lesson, 'PRACTICE', 'Launch AM loaded a third time')
}

{
  const lesson = LESSONS[2]
  const loaded = load(createInitialSession(), lesson, 'PRACTICE')
  const started = applySessionCommand(loaded, { type: 'START_SCENARIO' }, { actor: trainer }).session
  const start = atLessonTime(started, lesson.startSeconds)
  const { run } = startVirtualRun(started, start, () => 'Withdrawal AM first run')

  run.runTo(start + 240_000)
  const reloaded = load(run.session, lesson, 'PRACTICE', run.now)

  assertLessonStartLine(reloaded, lesson, 'PRACTICE', 'Withdrawal AM loaded again at 09:04:00')
  assert.equal(train(reloaded, '332')?.occupancySegmentId, 'rail-702')
  assert.equal(train(reloaded, '335')?.occupancySegmentId, 'rail-1108', '335 stands at PGC')
  assert.equal(train(reloaded, '335')?.scheduleNumber, '1088')
  assert.equal(reloaded.lineMap.routeSegments['rail-702']?.trainId, '332', '702 is held for 332')

  run.runTo(start + 600_000, (session) => session.scenarioMode !== 'RUNNING')
  assert.equal(run.session.scenarioMode, 'COMPLETE', 'the withdrawal lesson ended')
  assertLessonStartLine(load(run.session, lesson, 'PRACTICE', run.now), lesson, 'PRACTICE', 'Withdrawal AM loaded again after its end')
}

// 2. Every timed lesson, Practice and Assessment: Load, Start, Pause, Resume,
// the run to its Fail (nobody acts), Retry, Stop then Load, another lesson.
for (const lesson of LESSONS) {
  for (const mode of ['PRACTICE', 'ASSESSMENT'] as const) {
    const key = name(lesson, mode)
    let phase = 'Load'
    const loaded = { ...load(createInitialSession(), lesson, mode), trainees: [TRAINEE] }

    assertLessonStartLine(loaded, lesson, mode, `${key} Load`)

    const started = applySessionCommand(loaded, { type: 'START_SCENARIO' }, { actor: trainer }).session
    const start = atLessonTime(started, lesson.startSeconds)
    const { commits, run } = startVirtualRun(started, start, () => `${key} ${phase}`)

    assertOneTrainPerBlock(run.session, `${key} Start`)
    phase = 'running'
    run.runTo(start + 60_000)

    phase = 'Pause'
    run.command({ state: 'PAUSE', type: 'SET_SCENARIO_STATE' })
    run.runTo(run.now + 10_000)
    phase = 'Resume'
    run.command({ state: 'RESUME', type: 'SET_SCENARIO_STATE' })
    phase = 'running after Resume'
    run.runTo(run.now + 900_000, (session) => session.scenarioMode !== 'RUNNING')
    assert.equal(run.session.scenarioMode, 'COMPLETE', `${key}: the run ended by itself`)
    assert.equal(run.session.runLedger?.outcome?.result, 'FAIL', `${key}: nobody acted, so a Fail`)
    assert.ok(commits() > 50, `${key}: the playback ran (${commits()} changes checked)`)

    phase = 'Retry after the Fail'
    run.command(loadCommand(lesson, mode, run.session))
    assertLessonStartLine(run.session, lesson, mode, `${key} Retry after the Fail`)

    phase = 'running after Retry'
    run.command({ type: 'START_SCENARIO' })
    run.runTo(run.now + 30_000)
    phase = 'Stop'
    run.command({ type: 'RESET_SCENARIO' })
    assertOneTrainPerBlock(run.session, `${key} Stop`)
    phase = 'Load after Stop'
    run.command(loadCommand(lesson, mode, run.session))
    assertLessonStartLine(run.session, lesson, mode, `${key} Load after Stop`)

    const other = LESSONS[(LESSONS.indexOf(lesson) + 1) % LESSONS.length]

    phase = `changed to ${name(other, mode)}`
    run.command(loadCommand(other, mode, run.session))
    assertLessonStartLine(run.session, other, mode, `${key} changed to ${name(other, mode)}`)
  }
}

// 3. Door Fault: loaded on a running line and started, at each fault place in
// the training area, at times when a timetable train stands on the fault
// platform. The fault happens to the train that is there; no second train is
// put on its block.
{
  const reference = new Date('2026-12-17T00:00:00Z').getTime()
  let faultedWhereItStood = 0
  const at = (seconds: number) => reference + ((seconds - getSecondsIntoTimetableDay(new Date(reference)) + 2 * 86400) % 86400) * 1000

  for (const [time, mode] of [[7 * 3600, 'PRACTICE'], [11 * 3600, 'ASSESSMENT']] as const) {
    for (const station of ['SKG', 'PGL', 'PGC'] as const) {
      for (const track of ['NB', 'SB'] as const) {
        const key = `Door Fault ${station} ${track} ${mode} at ${time / 3600}:00`
        let phase = 'live line'
        const { run } = startVirtualRun(createInitialSession(), at(time), () => `${key} ${phase}`)

        run.runTo(at(time) + 240_000)
        phase = 'Load'
        run.command({ duration: '15:00', faultLocation: { station, track, trainId: '317' }, incident: 'Door fault', kind: 'DOOR_FAULT', timetableName: run.session.timetableName, trainingMode: mode, type: 'LOAD_SCENARIO' })
        run.runTo(run.now + 20_000)
        phase = 'Start'
        run.command({ type: 'START_SCENARIO' })

        const faultTrain = train(run.session, run.session.activeScenario.targetTrainId ?? '')

        assert.ok(faultTrain, `${key}: the fault train is on the map`)
        assert.equal(faultTrain.status, 'HOLD', `${key}: the fault train is held`)
        assert.ok(getTrainOccupiedSegmentId(faultTrain), `${key}: the fault train stands on a block`)
        if (faultTrain.id !== '317') {
          faultedWhereItStood += 1
        }

        const block = getTrainOccupiedSegmentId(faultTrain)

        phase = 'running'
        run.runTo(run.now + 120_000)

        const held = train(run.session, faultTrain.id)

        assert.equal(held?.status, 'HOLD', `${key}: the fault train is still held`)
        assert.equal(held && getTrainOccupiedSegmentId(held), block, `${key}: the fault train has not moved`)
      }
    }
  }

  assert.ok(faultedWhereItStood > 0, 'some Door Fault starts found a train on the fault platform')
}

// 4. The server keeps one train per block whatever a window sends: an update
// worked out on an older picture that would put a train on a held block
// leaves that train (and its rails) where it was; the rest of the update stands.
{
  const lesson = LESSONS[0]
  const loaded = load(createInitialSession(), lesson, 'PRACTICE')
  const t301 = train(loaded, '301')!
  const moving = visible(loaded).find((item) => item.id !== '301' && item.id !== '309')!
  const stale = {
    routeSegments: { set: { 'rail-708': { segmentId: 'rail-708', status: 'SET' as const, trainId: '309', updatedAt: 1 } } },
    trains: [
      { id: '309', occupancySegmentId: 'rail-710', x: t301.x, y: t301.y },
      { id: moving.id, isMoving: false },
    ],
  }
  const patched = applySimPatch(loaded, stale)

  assert.equal(findBlockClashes(patched.trains).length, 1, 'the stale update alone would put 309 on 301')

  const kept = keepOneTrainPerBlock(loaded, patched)

  assertOneTrainPerBlock(kept, 'stale update')
  assert.deepEqual(train(kept, '309'), train(loaded, '309'), '309 stays where it was')
  assert.deepEqual(kept.lineMap.routeSegments['rail-708'], loaded.lineMap.routeSegments['rail-708'], "309's rails stay as they were")
  assert.equal(train(kept, moving.id)?.isMoving, false, 'the rest of the update stands')
  assert.equal(visible(kept).length, visible(loaded).length, 'no train is hidden')
}


// 5. A train never runs past an occupied block, even when its step's update is
// worked out late (the Line Map's sender queues updates while a patch is on
// its way). Before, the queued step found its block taken, only waited, and
// was never tried again: the next step carried 309 from 707 to 711, past the
// train on 709. Now the step's own update decides: tried again, never skipped.
{
  const loaded = load(createInitialSession(), LESSONS[0], 'PRACTICE')
  const playbackNow = getTimetableClockNow({ mode: 'PLAYBACK', playbackSpeed: 1, playbackStartEpochMs: 0, playbackStartSeconds: LESSONS[0].startSeconds }, 0)
  const plan = createAutomaticTimetableMovementAuthorities(loaded, {}, playbackNow, filterTimetableRowsForAutomaticMovement(loaded.timetableRows, new Set()))
    .find((authority) => authority.allowed && authority.trainId === '309')!.plan
  // The blocks of 309's path, in order.
  const blocks = plan.steps.map((step) => step.segmentId).filter((segmentId, index, all) => all.indexOf(segmentId) === index)
  const from = train(loaded, '309')!.occupancySegmentId!
  const held = blocks[blocks.indexOf(from) + 1]
  const heldStep = plan.steps.find((step) => step.segmentId === held)!
  const blocker = loaded.trains.find((item) => !item.lineMapVisible)!
  const withBlocker = (session: OccSessionState, on: boolean): OccSessionState => ({
    ...session,
    trains: session.trains.map((item) => (item.id === blocker.id
      ? { ...item, lineMapVisible: on, occupancySegmentId: on ? held : undefined, x: heldStep.point.x, y: heldStep.point.y }
      : item)),
  })

  for (const delivery of ['queued', 'ran'] as const) {
    let session = withBlocker(loaded, true)
    let clock = 0
    let queue: { at: number; fn: () => void }[] = []
    let waiting: ((current: OccSessionState) => OccSessionState)[] = []
    const path = [from]

    scheduleTimetablePlaybackPlans({
      now: () => clock,
      plans: [plan],
      scheduleTimeout: (fn, delayMs) => {
        queue.push({ at: clock + delayMs, fn })
        queue = queue.sort((left, right) => left.at - right.at)
        return queue.length
      },
      updateSession: (updater) => {
        if (delivery === 'ran') {
          session = updater(session)
          return 'ran'
        }

        waiting.push(updater)
        return 'queued'
      },
    })

    for (let at = 0; at <= 120_000; at += 250) {
      while (queue.length > 0 && queue[0].at <= at) {
        const next = queue.shift()!

        clock = next.at
        next.fn()
      }

      clock = at
      // The patch on its way is answered: the queued updates are worked out.
      const due = waiting

      waiting = []
      due.forEach((updater) => {
        session = updater(session)
      })

      if (at === 30_000) {
        session = withBlocker(session, false)
      }

      const now = train(session, '309')?.occupancySegmentId

      if (now && now !== path.at(-1)) {
        path.push(now)
      }

      if (at < 30_000) {
        assert.ok(blocks.indexOf(now ?? from) < blocks.indexOf(held), `${delivery}: 309 waits behind the train on ${held} (path ${path.join(' > ')})`)
      }
    }

    path.slice(1).forEach((block, index) => {
      assert.ok(blocks.indexOf(block) - blocks.indexOf(path[index]) <= 1, `${delivery}: 309 moves one block at a time (path ${path.join(' > ')})`)
    })
    assert.ok(path.includes(held) && path.length > 3, `${delivery}: 309 runs on once ${held} clears (path ${path.join(' > ')})`)
  }

  // A window that does not run the trains: its trip goes on as before.
  let timeouts = 0
  let clock = 0
  const queue: { at: number; fn: () => void }[] = []

  scheduleTimetablePlaybackPlans({
    now: () => clock,
    plans: [plan],
    scheduleTimeout: (fn, delayMs) => {
      timeouts += 1
      queue.push({ at: clock + delayMs, fn })
      queue.sort((left, right) => left.at - right.at)
      return timeouts
    },
    updateSession: () => 'dropped',
  })
  while (queue.length > 0 && clock < 600_000) {
    const next = queue.shift()!

    clock = next.at
    next.fn()
  }
  assert.ok(timeouts > 3, 'a window that does not run the trains keeps its trips in step')
}

setWrongCommandChecksForTests(true)
setLineMapLostChecksForTests(true)
console.log('occupancyIntegrity tests passed')
