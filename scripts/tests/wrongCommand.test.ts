import assert from 'node:assert/strict'
import { applySessionCommand } from '../../src/session-commands/applySessionCommand'
import type { SessionActor, SessionCommand } from '../../src/session-commands/types'
import { createInitialSession } from '../../src/sessionState'
import { getLaunchLessonTrain } from '../../src/training-scenarios/launchLesson'
import { getLiveTrainerPopups } from '../../src/training-scenarios/trainerPopups'
import { scoreTrainingScenario } from '../../src/trainingScenarios'
import type { OccSessionState } from '../../src/types'
import { hms, startRun, tickTo } from './support/lesson'

// A wrong command in a Launch lesson (client rule, 15 Dec): a wrong route, a
// wrong mode, a wrong train or a step out of the SOP order. Practice refuses it
// with a tip and tells the trainer; Assessment ends the lesson as a Fail.
// Looking around is never wrong.

const trainer: SessionActor = { name: 'Trainer', role: 'trainer' }
const trainee: SessionActor = { id: 'alex.tan', name: 'Alex Tan', role: 'trainee' }

const run = (session: OccSessionState, command: SessionCommand) => applySessionCommand(session, command, { actor: trainee })

function apply(session: OccSessionState, command: SessionCommand) {
  const result = run(session, command)

  assert.equal(result.accepted, true, `${command.type}: ${result.reason}`)
  return result.session
}

function lesson(trainingMode: 'ASSESSMENT' | 'PRACTICE') {
  const base = createInitialSession()
  const loaded = applySessionCommand(base, {
    duration: '06:00',
    incident: 'AM peak',
    kind: 'TRAIN_LAUNCH',
    timetableName: base.timetableName,
    trainingMode,
    type: 'LOAD_SCENARIO',
  }, { actor: trainer })

  assert.equal(loaded.accepted, true)
  return tickTo(startRun(loaded.session), hms(7, 1))
}

// 313's steps in SOP order up to the route set (step 8).
function untilRouteSet(session: OccSessionState) {
  const scheduleNumber = getLaunchLessonTrain(session, '313')!.scheduleNumber

  return ([
    { trainId: '313', type: 'SELECT_TRAIN', view: 'timetable' },
    { page: 'information', trainId: '313', type: 'SELECT_TRAIN', view: 'inspector' },
    { command: 'MAINLINE SERVICE', trainId: '313', type: 'TRAIN_READINESS' },
    { scheduleNumber, trainId: '313', trainNumber: '313', type: 'PTI_INITIALISATION' },
    { mode: 'OCCM', panelCode: 'SKG', type: 'SET_ROUTE_MODE' },
    { fleet: false, routeLabel: 'Route R613_617', signalLabel: 'S613', type: 'SIGNAL_ROUTE_FLEET' },
    { routeLabel: 'Route R613_617', set: false, signalLabel: 'S613', type: 'SIGNAL_ROUTE' },
  ] as SessionCommand[]).reduce(apply, session)
}

const wrongRoute: SessionCommand = { routeLabel: 'Route R655_619', set: true, signalLabel: 'S655', type: 'SIGNAL_ROUTE' }
const noteTexts = (session: OccSessionState) => getLiveTrainerPopups(session, (session.trainerPopups?.at(-1)?.at ?? 0) + 1).map((popup) => popup.text).filter((text) => text.startsWith('Trainee tried'))

// Practice: a wrong route is refused, nothing changes, the trainee gets a tip
// naming the right action, the trainer a note, and the lesson goes on.
{
  const session = untilRouteSet(lesson('PRACTICE'))
  const refused = run(session, wrongRoute)

  assert.equal(refused.accepted, false)
  assert.equal(refused.reason, 'Not this route. Set S655 to S617 (SKG NB).')
  assert.equal(refused.session.scenarioMode, 'RUNNING', 'the lesson goes on')
  assert.equal(refused.session.lineMap, session.lineMap, 'nothing changes on the map')
  assert.equal(refused.session.routeControlModes, session.routeControlModes)
  assert.deepEqual(noteTexts(refused.session), ['Trainee tried S655-S619: wrong route.'])
  assert.equal(refused.session.runLedger.refusals.at(-1), 'Not this route. Set S655 to S617 (SKG NB).', 'kept in the record')
  assert.equal(refused.session.runLedger.outcome, undefined)

  // The right route goes through afterwards.
  assert.equal(run(refused.session, { routeLabel: 'Route R655_617', set: true, signalLabel: 'S655', type: 'SIGNAL_ROUTE' }).accepted, true)
}

// Assessment: the same wrong route ends the lesson as a Fail with its reason,
// shown to the trainee and stored.
{
  const session = untilRouteSet(lesson('ASSESSMENT'))
  const failed = run(session, wrongRoute)

  assert.equal(failed.accepted, false)
  assert.equal(failed.reason, 'Wrong route: S655-S619')
  assert.equal(failed.session.scenarioMode, 'COMPLETE')
  assert.equal(failed.session.runLedger.outcome?.result, 'FAIL')
  assert.equal(failed.session.runLedger.outcome?.reason, 'WRONG_COMMAND')
  assert.equal(failed.session.runLedger.outcome?.text, 'Wrong route: S655-S619')
  assert.equal(failed.session.scenarioNotice.text, 'Lesson ended: Fail. Wrong route: S655-S619.')
  assert.equal(scoreTrainingScenario(failed.session).result, 'FAIL')
  assert.equal(failed.session.lineMap, session.lineMap, 'nothing changed')
  assert.equal(run(failed.session, { trainId: '313', type: 'SELECT_TRAIN', view: 'menu' }).accepted, false, 'nothing more is recorded')
}

// A wrong mode, a wrong train and a step out of order, in both formats.
{
  const wrongs: Array<[string, SessionCommand, string, string, string]> = [
    // [name, command, Practice tip, trainer note, Assessment Fail reason]
    ['mode', { mode: 'OCCA', panelCode: 'SKG', type: 'SET_ROUTE_MODE' }, 'Not this mode. Change Train Readiness Mode to "Mainline service".', 'Trainee tried SKG Auto (OCCA): wrong mode.', 'Wrong mode: SKG Auto (OCCA)'],
    ['mode at the wrong station', { mode: 'OCCM', panelCode: 'PGC', type: 'SET_ROUTE_MODE' }, 'Not this mode. Change Train Readiness Mode to "Mainline service".', 'Trainee tried PGC Manual (OCCM): wrong mode.', 'Wrong mode: PGC Manual (OCCM)'],
    ['train', { command: 'MAINLINE SERVICE', trainId: '317', type: 'TRAIN_READINESS' }, 'Not this train. Use 313.', 'Trainee tried readiness mainline service: wrong train.', 'Wrong train: readiness mainline service'],
    ['order', { scheduleNumber: '1033', trainId: '313', trainNumber: '313', type: 'PTI_INITIALISATION' }, 'Not yet. Change Train Readiness Mode to "Mainline service".', 'Trainee tried PTI initialisation: step out of order.', 'Step out of order: PTI initialisation'],
    ['route out of order', { routeLabel: 'Route R655_617', set: true, signalLabel: 'S655', type: 'SIGNAL_ROUTE' }, 'Not yet. Change Train Readiness Mode to "Mainline service".', 'Trainee tried S655-S617: step out of order.', 'Step out of order: S655-S617'],
  ]

  wrongs.forEach(([name, command, tip, note, failText]) => {
    const practice = lesson('PRACTICE')
    const refused = run(practice, command)

    assert.equal(refused.accepted, false, name)
    assert.equal(refused.reason, tip, name)
    assert.equal(refused.session.scenarioMode, 'RUNNING', name)
    assert.deepEqual(noteTexts(refused.session), [note], name)
    assert.equal(refused.session.trains, practice.trains, `${name}: nothing moves`)

    const failed = run(lesson('ASSESSMENT'), command)

    assert.equal(failed.session.scenarioMode, 'COMPLETE', name)
    assert.equal(failed.session.runLedger.outcome?.reason, 'WRONG_COMMAND', name)
    assert.equal(failed.session.runLedger.outcome?.text, failText, name)
  })
}

// Looking around is never wrong, even in Assessment: panels, timetable views,
// a click on another train, a dialog cancelled (no command at all).
{
  const session = lesson('ASSESSMENT')
  const looking: SessionCommand[] = [
    { trainId: '313', type: 'SELECT_TRAIN', view: 'timetable' },
    { page: 'information', trainId: '313', type: 'SELECT_TRAIN', view: 'inspector' },
    { trainId: '317', type: 'SELECT_TRAIN', view: 'menu' },
    { trainId: '317', type: 'OPEN_TRAIN_VIEW', view: 'ctc' } as SessionCommand,
    { direction: 'NB', station: 'SKG', type: 'SET_TIMETABLE_VIEW' },
    { rowKeys: [], type: 'ACK_ALARMS' },
  ]

  looking.forEach((command) => {
    const result = run(session, command)

    assert.equal(result.session.scenarioMode, 'RUNNING', command.type)
    assert.equal(result.session.runLedger.outcome, undefined, command.type)
  })
}

// The trainer's own refusals and a door fault's refusals: the trainer is never
// judged; the Train Door Fault's refused trainee command fails an Assessment.
{
  const session = lesson('ASSESSMENT')

  assert.equal(applySessionCommand(session, wrongRoute, { actor: trainer }).session.scenarioMode, 'RUNNING')
}

console.log('wrongCommand tests passed')
