import { expect, test } from '@playwright/test'
import type { APIRequestContext, Browser, Page } from '@playwright/test'
import { postSessionCommand } from './support/sessionCommands'

// The lesson rules (client, 15 Dec) in the real app, in real time: the trainer
// and the trainee in separate browsers. Pass or Fail only; a train late for its
// line fails the lesson; Retry; and the lesson pauses when the trainee's Line
// Map closes.

const PASSWORD = 'e2e-password-1'
const TRAINER = { name: 'Test Trainer', username: 'e2e.trainer' }
const TRAINEE = { name: 'Aisyah', username: 'aisyah' }
let trainerToken = ''

const trainerHeaders = () => ({ authorization: `Bearer ${trainerToken}` })
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

async function ensureAccounts(request: APIRequestContext) {
  if (!trainerToken) {
    const status = await (await request.get('/api/auth/status')).json() as { needsSetup: boolean }

    if (status.needsSetup) {
      await request.post('/api/auth/setup', { data: { ...TRAINER, password: PASSWORD } })
    }

    trainerToken = (await (await request.post('/api/auth/login', { data: { password: PASSWORD, username: TRAINER.username } })).json() as { token: string }).token
    await request.post('/api/users', { data: { ...TRAINEE, password: PASSWORD, role: 'trainee' }, headers: trainerHeaders() })

    const listed = await (await request.get('/api/sessions', { headers: trainerHeaders() })).json() as { sessions: unknown[] }

    if (listed.sessions.length === 0) {
      await request.post('/api/sessions', { data: {}, headers: trainerHeaders() })
    }
  }

  return trainerToken
}

async function traineeHeaders(request: APIRequestContext) {
  const response = await request.post('/api/auth/login', { data: { password: PASSWORD, username: TRAINEE.username } })

  return { authorization: `Bearer ${(await response.json() as { token: string }).token}` }
}

const getSession = async (request: APIRequestContext) => (await (await request.get('/api/session', { headers: trainerHeaders() })).json()).session

async function freshExercise(page: Page, request: APIRequestContext) {
  await ensureAccounts(request)
  await page.addInitScript((value) => window.localStorage.setItem('occ.auth.token.v1', value), trainerToken)

  const listed = await (await request.get('/api/sessions', { headers: trainerHeaders() })).json() as { sessions: Array<{ exercise: number; id: string; trainees: Array<{ id: string }> }> }

  for (const exercise of listed.sessions.filter((item) => item.exercise > 1)) {
    await postSessionCommand(request, { data: { command: { type: 'RESET_SCENARIO' }, sessionId: exercise.id, sourceId: 'e2e' }, headers: trainerHeaders() })
    await request.delete(`/api/sessions/${encodeURIComponent(exercise.id)}`, { headers: trainerHeaders() })
  }

  expect((await request.post('/api/session/runtime', { data: { sourceId: 'e2e' }, headers: trainerHeaders() })).ok()).toBeTruthy()

  const code = (await getSession(request)).sessionMeta.code

  expect((await request.post('/api/class/join', { data: { code }, headers: await traineeHeaders(request) })).ok()).toBeTruthy()
}

// The trainee's own Line Map window, in its own browser profile.
async function openTraineeLineMap(browser: Browser, request: APIRequestContext) {
  const context = await browser.newContext({ viewport: { height: 720, width: 1280 } })
  const token = (await traineeHeaders(request)).authorization.replace('Bearer ', '')

  await context.addInitScript((value) => window.localStorage.setItem('occ.auth.token.v1', value), token)

  const page = await context.newPage()

  await page.goto('/screen/line-map')
  await expect(page.locator('.line-map-dom-root')).toBeVisible()
  await expect.poll(async () => (await getSession(request)).sessionMeta.simulationOwner?.userRole, { timeout: 20_000 }).toBe('trainee')

  return { context, page }
}

// Load a lesson from the trainer's console, as a person would.
async function loadLesson(page: Page, radio: RegExp, mode: 'Assessment' | 'Practice', pm = false) {
  await page.goto('/ios/modules')
  await page.getByRole('radio', { name: radio }).click()

  if (pm) {
    await page.getByRole('combobox', { name: 'Incident' }).click()
    await page.getByRole('option', { name: /PM peak/ }).click()
  }

  await page.getByRole('radiogroup', { name: 'Training mode' }).getByRole('radio', { name: mode }).click()
  await page.getByRole('button', { name: 'Load scenario', exact: true }).click()
  await expect.poll(async () => (await (await page.request.get('/api/session', { headers: trainerHeaders() })).json()).session.scenarioMode).toBe('READY')
}

const lessonSeconds = (session: { timetableClock: { mode: string; playbackSpeed: number; playbackStartEpochMs: number; playbackStartSeconds: number } }) => (
  session.timetableClock.mode === 'PLAYBACK'
    ? session.timetableClock.playbackStartSeconds + ((Date.now() - session.timetableClock.playbackStartEpochMs) / 1000) * session.timetableClock.playbackSpeed
    : undefined
)
const hms = (hours: number, minutes: number, seconds = 0) => hours * 3600 + minutes * 60 + seconds
const SCHEDULE: Record<string, string> = { 313: '1033', 316: '1035', 319: '1037' }

async function waitFor(request: APIRequestContext, predicate: (session: any) => boolean, label: string, timeout = 12 * 60_000) { // eslint-disable-line @typescript-eslint/no-explicit-any
  const until = Date.now() + timeout

  for (;;) {
    const session = await getSession(request)

    if (predicate(session)) {
      return session
    }

    if (Date.now() > until) {
      throw new Error(`timeout waiting for ${label}`)
    }

    await sleep(250)
  }
}

test.describe('Lesson rules', () => {
  test('Launch AM: three trains launched in order, each at SKG NB in time: the lesson passes by itself', async ({ browser, page, request }) => {
    test.setTimeout(16 * 60_000)
    await freshExercise(page, request)

    const traineeWindow = await openTraineeLineMap(browser, request)
    const headers = await traineeHeaders(request)
    const cmd = async (command: Record<string, unknown>) => {
      const response = await postSessionCommand(request, { data: { command, sourceId: 'e2e' }, headers })

      return response.json() as Promise<{ accepted: boolean; reason?: string }>
    }

    await loadLesson(page, /train launch/i, 'Practice')
    await page.getByRole('button', { name: 'Start', exact: true }).click()
    await expect.poll(async () => (await getSession(request)).scenarioMode).toBe('RUNNING')

    for (const [trainId, departAt] of [['313', hms(7, 2, 30)], ['316', hms(7, 5)], ['319', hms(7, 8, 45)]] as const) {
      await waitFor(request, (session) => session.trains.find((train: { id: string }) => train.id === trainId)?.lineMapVisible === true, `${trainId} at RT1`)

      const steps: Array<Record<string, unknown>> = [
        { trainId, type: 'SELECT_TRAIN', view: 'timetable' },
        { page: 'information', trainId, type: 'SELECT_TRAIN', view: 'inspector' },
        { command: 'MAINLINE SERVICE', trainId, type: 'TRAIN_READINESS' },
        { scheduleNumber: SCHEDULE[trainId], trainId, trainNumber: trainId, type: 'PTI_INITIALISATION' },
        { mode: 'OCCM', panelCode: 'SKG', type: 'SET_ROUTE_MODE' },
        { fleet: false, routeLabel: 'Route R613_617', signalLabel: 'S613', type: 'SIGNAL_ROUTE_FLEET' },
        { routeLabel: 'Route R613_617', set: false, signalLabel: 'S613', type: 'SIGNAL_ROUTE' },
        { routeLabel: 'Route R655_617', set: true, signalLabel: 'S655', type: 'SIGNAL_ROUTE' },
        { direction: 'right', platformSiding: 'SKGN', station: 'SKG', trainId, type: 'ARRIVAL_DESTINATION' },
      ]

      for (const step of steps) {
        const result = await cmd(step)

        expect(result.accepted, `${trainId} ${String(step.type)}: ${result.reason}`).toBe(true)
      }

      await waitFor(request, (session) => (lessonSeconds(session) ?? 0) >= departAt, `${trainId} departure time`)

      const departed = await cmd({ trainId, type: 'TRAIN_DEPARTURE' })

      expect(departed.accepted, `${trainId} departure: ${departed.reason}`).toBe(true)
      await waitFor(request, (session) => session.scenarioMode === 'COMPLETE' || session.runLedger.lessonStops?.[trainId] !== undefined, `${trainId} at SKG NB`)
    }

    const ended = await waitFor(request, (session) => session.scenarioMode === 'COMPLETE', 'the end', 60_000)

    expect(ended.runLedger.outcome.result).toBe('PASS')
    expect(ended.scenarioNotice.text).toBe('Lesson ended: Pass.')
    await expect(page.locator('.tc-result-chip')).toHaveText('PASS')
    await expect(traineeWindow.page.getByTestId('monitor-lock')).toContainText('Lesson ended')
    await expect(traineeWindow.page.getByTestId('monitor-lock-result')).toHaveText('Pass')
    await expect(page.getByRole('region', { name: 'Scenario status' })).not.toContainText(/Score|Wrong|%/)
    await traineeWindow.context.close()
  })

  test('Launch AM: Start (double click) makes one run; nobody launches 313 so it Fails at 07:03:25; Retry loads it again', async ({ browser, page, request }) => {
    test.setTimeout(7 * 60_000)
    await freshExercise(page, request)

    const traineeWindow = await openTraineeLineMap(browser, request)

    await loadLesson(page, /train launch/i, 'Assessment')
    const loaded = await getSession(request)
    const epoch = loaded.sessionMeta.simEpoch

    // A real double click on Start: one run, one clock, still running.
    await page.getByRole('button', { name: 'Start', exact: true }).dblclick()
    await expect.poll(async () => (await getSession(request)).scenarioMode).toBe('RUNNING')
    await sleep(2500)

    const started = await getSession(request)
    const actions = await (await request.get('/api/session/actions', { headers: trainerHeaders() })).json() as { actions: Array<{ accepted: number | null; action_type: string }> }

    expect(started.scenarioMode).toBe('RUNNING')
    expect(started.sessionMeta.simEpoch).toBe(epoch + 1)
    expect(started.timetableClock.mode).toBe('PLAYBACK')
    expect(actions.actions.filter((action) => action.action_type === 'START_SCENARIO' && action.accepted === 1)).toHaveLength(1)
    await expect(page.getByRole('region', { name: 'Scenario status' })).not.toContainText('PAUSED')

    // The trainer's console has no Score and no Wrong.
    await expect(page.getByRole('region', { name: 'Scenario status' })).not.toContainText(/Score|Wrong|%/)

    // 313's Fail line passes: the lesson ends by itself.
    const ended = await waitFor(request, (session) => session.scenarioMode === 'COMPLETE', 'the Fail', 5 * 60_000)

    expect(ended.runLedger.outcome.result).toBe('FAIL')
    expect(ended.runLedger.outcome.text).toBe('313 late: 314 held')
    expect(ended.scenarioNotice.text).toBe('Lesson ended: Fail. 313 late: 314 held.')
    // The console: ENDED and FAIL apart (no COMPLETE on a Fail), the reason once, Open Report first.
    const status = page.getByRole('region', { name: 'Scenario status' })

    await expect(status.locator('.tc-state-chip')).toHaveText('ENDED')
    await expect(status.locator('.tc-result-chip')).toHaveText('FAIL')
    await expect(status).not.toContainText('COMPLETE')
    await expect(page.locator('.tc-end-cue')).toContainText('313 late: 314 held.')
    await expect(status.locator('.trainer-console-controls .is-primary')).toHaveText('Open Report')

    // The trainee's overlay: Lesson ended, the result, the Fail line, the link to their result.
    const banner = traineeWindow.page.getByTestId('monitor-lock')

    await expect(banner).toContainText('Lesson ended')
    await expect(traineeWindow.page.getByTestId('monitor-lock-result')).toHaveText('Fail')
    await expect(banner).toContainText('313 late: 314 held.')
    expect(await banner.innerText()).not.toMatch(/\.See your result/)
    await expect(banner.getByRole('link', { name: 'See your result' })).toHaveAttribute('href', /\/history\?run=/)

    // Retry: the same lesson, same format, loaded and waiting; the run stays in History.
    await page.getByRole('button', { name: 'Retry', exact: true }).first().click()
    await expect.poll(async () => (await getSession(request)).scenarioMode).toBe('READY')

    const retried = await getSession(request)

    expect(retried.activeScenario.id).toBe('train-launch')
    expect(retried.trainingMode).toBe('ASSESSMENT')
    expect(retried.timetableClock.mode).toBe('HELD')
    expect(retried.runLedger.outcome).toBeUndefined()

    const history = await (await request.get('/api/history', { headers: trainerHeaders() })).json() as { runs: Array<{ result: string; scenarioTitle: string; score?: number }> }

    expect(history.runs.some((run) => run.result === 'FAIL' && run.scenarioTitle.includes('launch'))).toBe(true)
    expect(history.runs.every((run) => run.score === undefined)).toBe(true)

    // The trainer presses Start once: it runs.
    await page.getByRole('button', { name: 'Start', exact: true }).click()
    await expect.poll(async () => (await getSession(request)).scenarioMode).toBe('RUNNING')
    await traineeWindow.context.close()
  })

  // The steps as one table (Haziq, 17 Dec): a row per SOP step, a column per
  // train. ✓ done, ✗ the step the lesson failed on, blank not reached.
  test('Launch AM: the Steps table at Ready, mid-run and after a Fail at 313 step 9; the Report shows the same table', async ({ browser, page, request }) => {
    test.setTimeout(7 * 60_000)
    await freshExercise(page, request)

    const traineeWindow = await openTraineeLineMap(browser, request)
    const headers = await traineeHeaders(request)
    const steps = page.locator('.trainer-console-checklist')
    const table = steps.locator('table.step-table')
    // Each row's cells as marks, Now shown as N, blank as a space.
    const marks = (locator: typeof table) => locator.locator('tbody tr').evaluateAll((rows) => rows.map((row) => (
      [...row.querySelectorAll('td')].map((cell) => (cell.classList.contains('is-now') ? 'N' : cell.textContent || ' ')).join('')
    )))

    await loadLesson(page, /train launch/i, 'Practice')

    // Ready: 13 rows, one column per lesson train, the Review step on its own below; no folds.
    await expect(table.locator('thead th')).toHaveText(['313', '316', '319'])
    await expect(table.locator('tbody tr')).toHaveCount(13)
    await expect(table.locator('tbody th').first()).toContainText('Refer to the Train Service information from Train Timetable')
    await expect(table).not.toContainText('313 –')
    await expect(steps.locator('.trainer-console-tasks li')).toHaveCount(1)
    await expect(steps.locator('.trainer-console-tasks li')).toContainText('Review final launch state')
    await expect(steps).not.toContainText(/more$/)
    // Now on 313's first step, as the list showed it at Ready.
    expect(await marks(table)).toEqual(['N  ', ...Array(12).fill('   ')])

    await page.getByRole('button', { name: 'Start', exact: true }).click()
    await expect.poll(async () => (await getSession(request)).scenarioMode).toBe('RUNNING')
    await waitFor(request, (session) => session.trains.find((train: { id: string }) => train.id === '313')?.lineMapVisible === true, '313 at RT1')

    for (const command of [
      { trainId: '313', type: 'SELECT_TRAIN', view: 'timetable' },
      { page: 'information', trainId: '313', type: 'SELECT_TRAIN', view: 'inspector' },
      { command: 'MAINLINE SERVICE', trainId: '313', type: 'TRAIN_READINESS' },
      { scheduleNumber: SCHEDULE[313], trainId: '313', trainNumber: '313', type: 'PTI_INITIALISATION' },
      { mode: 'OCCM', panelCode: 'SKG', type: 'SET_ROUTE_MODE' },
      { fleet: false, routeLabel: 'Route R613_617', signalLabel: 'S613', type: 'SIGNAL_ROUTE_FLEET' },
      { routeLabel: 'Route R613_617', set: false, signalLabel: 'S613', type: 'SIGNAL_ROUTE' },
    ]) {
      const result = await (await postSessionCommand(request, { data: { command, sourceId: 'e2e' }, headers })).json() as { accepted: boolean; reason?: string }

      expect(result.accepted, `${command.type}: ${result.reason}`).toBe(true)
    }

    // Mid-run: 313's steps 1-8 ticked, Now on 313's step 9.
    await expect.poll(() => marks(table)).toEqual([...Array(8).fill('✓  '), 'N  ', ...Array(4).fill('   ')])
    await expect(table.locator('tbody tr.is-next th')).toContainText('Set route from Signal S655 (at RT1) to S617 (at SKG NB)')

    // 313's line passes: Fail. A cross at 313's step 9 only, the rest blank.
    const failed = [...Array(8).fill('✓  '), '✗  ', ...Array(4).fill('   ')]

    await waitFor(request, (session) => session.scenarioMode === 'COMPLETE', 'the Fail', 5 * 60_000)
    await expect(page.locator('.tc-result-chip')).toHaveText('FAIL')
    await expect.poll(() => marks(table)).toEqual(failed)
    await expect(steps.locator('.trainer-console-tasks li')).not.toContainText('✗')

    // The Report: the same table, the reason in the result line.
    await page.getByRole('button', { name: 'Open Report', exact: true }).first().click()
    await expect(page.locator('.run-record-reason')).toHaveText('313 late: 314 held')
    await page.locator('details.run-record-fold summary', { hasText: 'Steps' }).click()

    const report = page.locator('.run-record table.step-table')

    await expect(report.locator('thead th')).toHaveText(['313', '316', '319'])
    expect(await marks(report)).toEqual(failed)
    await expect(page.locator('.run-record .report-steps li')).toHaveCount(1)
    await expect(page.locator('.run-record .report-steps li')).not.toContainText('✗')
    await traineeWindow.context.close()
  })

  test('Withdrawal AM: 336 not away before 09:04:01 fails the lesson', async ({ browser, page, request }) => {
    test.setTimeout(8 * 60_000)
    await freshExercise(page, request)

    const traineeWindow = await openTraineeLineMap(browser, request)

    await loadLesson(page, /^Train Withdrawal/, 'Assessment')
    await page.getByRole('button', { name: 'Start', exact: true }).click()
    await expect.poll(async () => (await getSession(request)).scenarioMode).toBe('RUNNING')

    const ended = await waitFor(request, (session) => session.scenarioMode === 'COMPLETE', 'the Fail', 6 * 60_000)

    expect(ended.runLedger.outcome.result).toBe('FAIL')
    expect(ended.runLedger.outcome.text).toBe('336 late: 338 held at PGC NB')
    await expect(page.locator('.tc-result-chip')).toHaveText('FAIL')
    await expect(page.locator('.tc-end-cue')).toContainText('336 late: 338 held at PGC NB.')
    await expect(traineeWindow.page.getByTestId('monitor-lock-result')).toHaveText('Fail')
    await expect(traineeWindow.page.getByTestId('monitor-lock')).toContainText('336 late: 338 held at PGC NB.')
    await traineeWindow.context.close()
  })

  test('Line Map closed: the lesson pauses at once, resumes when it is back, and nothing fails', async ({ browser, page, request }) => {
    test.setTimeout(4 * 60_000)
    await freshExercise(page, request)

    let traineeWindow = await openTraineeLineMap(browser, request)

    await loadLesson(page, /train launch/i, 'Practice')
    await page.getByRole('button', { name: 'Start', exact: true }).click()
    await expect.poll(async () => (await getSession(request)).scenarioMode).toBe('RUNNING')
    await sleep(12_000)
    expect((await getSession(request)).scenarioMode).toBe('RUNNING')

    // The trainee's Line Map closes: paused within seconds, the clock held.
    await traineeWindow.context.close()

    const paused = await waitFor(request, (session) => session.scenarioMode === 'PAUSED', 'the pause', 20_000)

    expect(paused.runPause.reason).toBe('LINE_MAP_LOST')
    expect(paused.timetableClock.mode).toBe('HELD')
    await expect(page.getByRole('alert').filter({ hasText: 'Line Map closed: lesson paused. Ask the trainee to click Open my monitors.' })).toBeVisible()

    await sleep(8000)

    const still = await getSession(request)

    expect(still.scenarioMode).toBe('PAUSED')
    expect(still.timetableClock.playbackStartSeconds).toBe(paused.timetableClock.playbackStartSeconds)

    // Resume waits while it is still closed (the server refuses it too).
    await expect(page.getByRole('button', { name: 'Resume', exact: true })).toBeDisabled()
    expect((await getSession(request)).scenarioMode).toBe('PAUSED')

    // The trainee opens it again: the console says so and the trainer resumes;
    // the lesson goes on from where it was.
    traineeWindow = await openTraineeLineMap(browser, request)
    await expect(page.getByRole('status').filter({ hasText: 'Line Map is back. Select Resume.' })).toBeVisible()
    await page.getByRole('button', { name: 'Resume', exact: true }).click()
    await expect.poll(async () => (await getSession(request)).scenarioMode).toBe('RUNNING')

    const resumed = await getSession(request)
    const ids = resumed.trains.map((train: { id: string }) => train.id)

    expect(new Set(ids).size).toBe(ids.length)
    expect(resumed.runLedger.outcome).toBeUndefined()
    await traineeWindow.context.close()
  })
})

// R10: a trainee who signs out mid-lesson is asked first; the server pauses
// the lesson for the sign-out (not a lost connection) and the trainer is told
// who acts; Resume waits until the trainee is back on the Line Map.
test.describe('Trainee sign-out during a lesson', () => {
  test('asks first, pauses with the reason, and Resume waits for the trainee', async ({ browser, page, request }) => {
    test.setTimeout(3 * 60_000)
    await freshExercise(page, request)

    let traineeWindow = await openTraineeLineMap(browser, request)

    await loadLesson(page, /train launch/i, 'Practice')
    await page.getByRole('button', { name: 'Start', exact: true }).click()
    await expect.poll(async () => (await getSession(request)).scenarioMode).toBe('RUNNING')

    // The trainee's own page, beside the Line Map.
    const traineePage = await traineeWindow.context.newPage()

    await traineePage.goto('/session/join')
    await traineePage.getByRole('button', { name: 'Sign out', exact: true }).click()

    const ask = traineePage.getByRole('alertdialog', { name: 'Sign out during the lesson?' })

    await expect(ask).toContainText('The lesson pauses until you sign in again and open your monitors.')
    await ask.getByRole('button', { name: 'Cancel' }).click()
    expect((await getSession(request)).scenarioMode).toBe('RUNNING')

    await traineePage.getByRole('button', { name: 'Sign out', exact: true }).click()
    await traineePage.getByRole('alertdialog', { name: 'Sign out during the lesson?' }).getByRole('button', { name: 'Sign out' }).click()

    const paused = await waitFor(request, (session) => session.scenarioMode === 'PAUSED', 'the sign-out pause', 10_000)

    expect(paused.runPause.reason).toBe('TRAINEE_SIGNED_OUT')
    expect(paused.timetableClock.mode).toBe('HELD')
    await expect(page.getByRole('alert').filter({ hasText: 'Trainee signed out. Ask them to sign in and reopen their monitors.' })).toBeVisible()
    await expect(page.getByRole('button', { name: 'Resume', exact: true })).toBeDisabled()
    await traineeWindow.context.close()

    // Signed in again with the monitors open: the console says so; the trainer resumes.
    traineeWindow = await openTraineeLineMap(browser, request)
    await expect(page.getByRole('status').filter({ hasText: 'Line Map is back. Select Resume.' })).toBeVisible()
    await page.getByRole('button', { name: 'Resume', exact: true }).click()
    await expect.poll(async () => (await getSession(request)).scenarioMode).toBe('RUNNING')
    expect((await getSession(request)).runLedger.outcome).toBeUndefined()
    await traineeWindow.context.close()
  })
})
