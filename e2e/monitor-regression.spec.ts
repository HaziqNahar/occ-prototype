import { readFile } from 'node:fs/promises'
import { expect, test } from '@playwright/test'
import type { APIRequestContext, Browser, BrowserContext, Download, Locator, Page } from '@playwright/test'
import { platformData } from '../src/screens/line-map/model'
import { scenarioTemplates } from '../src/scenarioLibrary'
import { findTrainingScenarioDefinition } from '../src/trainingScenarios'
import { MONITOR_CONNECTING_TEXT } from '../src/monitorLock'
import { postSessionCommand } from './support/sessionCommands'

const monitorRoutes = [
  { hasStationRibbon: true, root: '.scada-dom-root--alarms', route: '/screen/alarms' },
  { hasStationRibbon: true, root: '.line-map-dom-root', route: '/screen/line-map' },
  { hasStationRibbon: false, root: '.scada-dom-root--timetable', route: '/screen/timetable' },
] as const

// Test accounts on the test backend (port 8797): created on first use.
const PASSWORD = 'e2e-password-1'
const TRAINER = { name: 'Test Trainer', username: 'e2e.trainer' }
const TRAINEE = { name: 'Aisyah', username: 'aisyah' }
let trainerToken = ''

async function ensureAccounts(request: APIRequestContext) {
  if (trainerToken) {
    return trainerToken
  }

  const status = await (await request.get('/api/auth/status')).json() as { needsSetup: boolean }

  if (status.needsSetup) {
    await request.post('/api/auth/setup', { data: { ...TRAINER, password: PASSWORD } })
  }

  const signIn = await request.post('/api/auth/login', { data: { password: PASSWORD, username: TRAINER.username } })

  expect(signIn.ok()).toBeTruthy()
  trainerToken = (await signIn.json() as { token: string }).token
  // 409 once the trainee exists.
  await request.post('/api/users', {
    data: { ...TRAINEE, password: PASSWORD, role: 'trainee' },
    headers: { authorization: `Bearer ${trainerToken}` },
  })

  // A new host has no session until the trainer creates one.
  const listed = await (await request.get('/api/sessions', { headers: { authorization: `Bearer ${trainerToken}` } })).json() as { sessions: unknown[] }

  if (listed.sessions.length === 0) {
    await request.post('/api/sessions', { data: {}, headers: { authorization: `Bearer ${trainerToken}` } })
  }

  return trainerToken
}

const trainerHeaders = () => ({ authorization: `Bearer ${trainerToken}` })

async function signInBrowser(context: BrowserContext, token: string) {
  await context.addInitScript((value) => window.localStorage.setItem('occ.auth.token.v1', value), token)
}

async function getSession(page: Page) {
  return (await (await page.request.get('/api/session', { headers: trainerHeaders() })).json()).session
}

// The trainer's Start after Load, on the run card (`within`: the exercise's panel).
// The trainer's list offers only the UAT scenarios (src/scenarioLibrary.ts): the
// others are loaded with the command the console would send.
async function loadHiddenScenario(page: Page, title: string, incident?: string, session?: string) {
  const template = scenarioTemplates.find((item) => item.title === title)!
  const definition = findTrainingScenarioDefinition(template.trainingScenarioKind!, incident ?? template.incidents[0])
  const current = (await (await page.request.get(`/api/session${session ? `?session=${session}` : ''}`, { headers: trainerHeaders() })).json()).session
  const response = await postSessionCommand(page.request, {
    data: {
      command: {
        duration: definition.duration,
        incident: definition.incident,
        kind: definition.kind,
        timetableName: current.timetableName,
        trainingMode: current.trainingMode,
        type: 'LOAD_SCENARIO',
      },
      sessionId: session,
      sourceId: 'playwright-regression',
    },
    headers: trainerHeaders(),
  })

  expect((await response.json()).accepted).toBe(true)
}

async function startRun(page: Page, within: Page | Locator = page) {
  await within.getByRole('button', { name: 'Start', exact: true }).click()
  await expect.poll(async () => (await getSession(page)).scenarioMode).not.toBe('READY')
}

async function downloadText(page: Page, click: () => Promise<void>) {
  const [download] = await Promise.all([page.waitForEvent('download'), click()]) as [Download, void]

  return { name: download.suggestedFilename(), text: await readFile((await download.path())!, 'utf8') }
}

async function signInToken(request: APIRequestContext, username: string) {
  const response = await request.post('/api/auth/login', { data: { password: PASSWORD, username } })

  return (await response.json() as { token: string }).token
}

// Back to one fresh exercise: empty and close Exercise 2, then start Exercise 1 afresh.
async function clearRuntime(page: Page) {
  const listed = await (await page.request.get('/api/sessions', { headers: trainerHeaders() })).json() as {
    sessions: Array<{ exercise: number; id: string; trainees: Array<{ id: string }> }>
  }

  for (const exercise of listed.sessions.filter((item) => item.exercise > 1)) {
    await postSessionCommand(page.request, {
      data: { command: { type: 'RESET_SCENARIO' }, sessionId: exercise.id, sourceId: 'playwright-regression' },
      headers: trainerHeaders(),
    })

    for (const trainee of exercise.trainees) {
      await postSessionCommand(page.request, {
        data: { command: { traineeId: trainee.id, type: 'TRAINEE_LEAVE' }, sessionId: exercise.id, sourceId: 'playwright-regression' },
        headers: trainerHeaders(),
      })
    }

    await page.request.delete(`/api/sessions/${encodeURIComponent(exercise.id)}`, { headers: trainerHeaders() })
  }

  const response = await page.request.post('/api/session/runtime', {
    data: { sourceId: 'playwright-regression' },
    headers: trainerHeaders(),
  })

  expect(response.ok()).toBeTruthy()
}

// The test trainee joins Exercise 1: a run needs a trainee (runGuards.ts).
async function joinTrainee(page: Page, request: APIRequestContext) {
  const code = (await getSession(page)).sessionMeta.code
  const response = await request.post('/api/class/join', {
    data: { code },
    headers: { authorization: `Bearer ${await signInToken(request, TRAINEE.username)}` },
  })

  expect(response.ok()).toBeTruthy()
}

// The trainee's own Line Map window: a timed lesson runs only while it is open
// (the server pauses the lesson when it is lost).
async function openTraineeLineMap(browser: Browser, request: APIRequestContext) {
  const context = await browser.newContext({ viewport: { height: 720, width: 1280 } })

  await signInBrowser(context, await signInToken(request, TRAINEE.username))

  const page = await context.newPage()

  await page.goto('/screen/line-map')
  await expect(page.locator('.line-map-dom-root')).toBeVisible()
  await expect.poll(async () => (await (await request.get('/api/session', { headers: trainerHeaders() })).json()).session.sessionMeta.simulationOwner?.userRole).toBe('trainee')

  return { context, page }
}

// Show me's outline sits 4px outside the element it points at.
async function outlines(page: Page, target: Locator) {
  const [ring, box] = [await page.getByTestId('coach-highlight').boundingBox(), await target.boundingBox()]

  return Boolean(ring && box && Math.abs(ring.x + 4 - box.x) < 2 && Math.abs(ring.y + 4 - box.y) < 2)
}

function collectPageErrors(page: Page) {
  const errors: string[] = []

  page.on('console', (message) => {
    if (message.type() === 'error') {
      errors.push(message.text())
    }
  })
  page.on('pageerror', (error) => errors.push(error.message))
  page.on('response', (response) => {
    if (response.status() >= 400) {
      errors.push(`${response.status()} ${response.request().method()} ${response.url()}`)
    }
  })

  return errors
}

// Each test sets up its own exercise (clearRuntime), so one failure does not
// skip the rest, and a retry re-runs only that test.
test.describe('OCC monitor regressions', () => {
  // Each test's browser is signed in as the test trainer unless it says otherwise.
  test.beforeEach(async ({ context, request }) => {
    await signInBrowser(context, await ensureAccounts(request))
  })

  for (const monitor of monitorRoutes) {
    test(`${monitor.route} fits the 1280x720 monitor viewport`, async ({ page }) => {
      const errors = collectPageErrors(page)

      await clearRuntime(page)
      await page.goto(monitor.route)
      await expect(page.locator(monitor.root)).toBeVisible()

      const dimensions = await page.evaluate(() => ({
        clientHeight: document.documentElement.clientHeight,
        clientWidth: document.documentElement.clientWidth,
        scrollHeight: document.documentElement.scrollHeight,
        scrollWidth: document.documentElement.scrollWidth,
      }))

      expect(dimensions).toEqual({
        clientHeight: 720,
        clientWidth: 1280,
        scrollHeight: 720,
        scrollWidth: 1280,
      })
      await expect(page.locator('.scada-dom-footer-status')).toHaveText('E2E.TRAINER[ TSR1 ] @ OCC')

      if (monitor.hasStationRibbon) {
        const ribbon = page.locator('.line-map-station-ribbon')

        await expect(ribbon).toHaveCount(1)
        await expect(ribbon.getByText('HBF', { exact: true })).toBeVisible()
        await expect(ribbon.getByText('OVERALL', { exact: true })).toBeVisible()
      }

      expect(errors).toEqual([])
    })
  }

  test('alarm and calls tabs expose their matching panels', async ({ page }) => {
    const errors = collectPageErrors(page)

    await clearRuntime(page)
    await page.goto('/screen/line-map')

    const summary = page.getByRole('region', { name: 'Calls and alarm summary' })
    const alarmsTab = summary.getByRole('tab', { name: 'Alarms', exact: true })
    const callsTab = summary.getByRole('tab', { name: 'Calls', exact: true })

    await expect(summary).toHaveCount(1)
    await expect(callsTab).toHaveAttribute('aria-selected', 'true')
    await expect(summary.getByRole('tabpanel', { name: 'Calls' })).toBeVisible()

    await alarmsTab.click()
    await expect(alarmsTab).toHaveAttribute('aria-selected', 'true')
    await expect(summary.getByRole('tabpanel', { name: 'Alarms' })).toBeVisible()
    await expect(summary.getByRole('link', { name: 'Display alarms page' })).toBeVisible()

    await callsTab.click()
    await expect(callsTab).toHaveAttribute('aria-selected', 'true')
    await expect(summary.getByRole('tabpanel', { name: 'Calls' })).toBeVisible()
    expect(errors).toEqual([])
  })

  // The Line Map may be the window running the trains, so Display opens the
  // Alarms monitor in its own window and the Line Map stays (OCC-08). With no
  // Alarms window open, Display makes one (R14: the window that is made, apart
  // from the window that is reused, below).
  test('Display opens the alarms monitor with the shared ribbon and footer', async ({ context, page }) => {
    const errors = collectPageErrors(page)

    await clearRuntime(page)
    await page.goto('/screen/line-map')

    const summary = page.getByRole('region', { name: 'Calls and alarm summary' })

    await summary.getByRole('tab', { name: 'Alarms', exact: true }).click()
    expect(context.pages()).toHaveLength(1)

    const [alarms] = await Promise.all([
      context.waitForEvent('page'),
      summary.getByRole('link', { name: 'Display alarms page' }).click(),
    ])

    await alarms.waitForURL('**/screen/alarms')
    await expect(alarms.locator('.scada-dom-root--alarms')).toBeVisible()
    await expect(alarms.locator('.line-map-station-ribbon')).toHaveCount(1)
    await expect(alarms.locator('.scada-dom-footer-status')).toHaveText('E2E.TRAINER[ TSR1 ] @ OCC')
    expect(new URL(page.url()).pathname).toBe('/screen/line-map')
    expect(context.pages()).toHaveLength(2)
    expect(errors).toEqual([])
    await alarms.close()
  })

  // An Alarms window already open is brought forward as it is: no second
  // window, no reload (R14).
  test('Display reuses the alarms window that is already open', async ({ context, page }) => {
    const errors = collectPageErrors(page)

    await clearRuntime(page)
    await page.goto('/screen/line-map')

    const summary = page.getByRole('region', { name: 'Calls and alarm summary' })
    const display = summary.getByRole('link', { name: 'Display alarms page' })

    await summary.getByRole('tab', { name: 'Alarms', exact: true }).click()

    const [alarms] = await Promise.all([context.waitForEvent('page'), display.click()])

    await alarms.waitForURL('**/screen/alarms')
    await expect(alarms.locator('.scada-dom-root--alarms')).toBeVisible()
    await alarms.evaluate(() => {
      (window as unknown as { e2eKept?: boolean }).e2eKept = true
    })

    let opened = 0
    const countNew = () => {
      opened += 1
    }

    context.on('page', countNew)
    await display.click()
    await page.waitForTimeout(1500)
    context.off('page', countNew)

    expect(opened).toBe(0)
    expect(context.pages()).toHaveLength(2)
    expect(new URL(alarms.url()).pathname).toBe('/screen/alarms')
    expect(await alarms.evaluate(() => (window as unknown as { e2eKept?: boolean }).e2eKept)).toBe(true)
    expect(new URL(page.url()).pathname).toBe('/screen/line-map')
    expect(errors).toEqual([])
    await alarms.close()
  })

  test('line map remains stable through a timetable scheduler refresh', async ({ page }) => {
    test.setTimeout(60_000)
    const errors = collectPageErrors(page)

    await clearRuntime(page)
    await page.goto('/screen/line-map')
    await expect(page.locator('.line-map-dom-root')).toBeVisible()
    await page.waitForTimeout(35_000)

    expect(errors).toEqual([])
  })

  test('Train Launch lesson: Load holds the timetable, Start runs it from 07:00 and 313 comes to RT1', async ({ browser, page, request }) => {
    test.setTimeout(120_000)
    const errors = collectPageErrors(page)

    await clearRuntime(page)
    await joinTrainee(page, request)
    const traineeWindow = await openTraineeLineMap(browser, request)

    await page.goto('/ios/modules')

    await page.getByRole('radio', { name: 'Train Launch' }).click()
    const loadButton = page.getByRole('button', { name: 'Load scenario', exact: true })
    await expect(loadButton).toHaveCount(1)
    await loadButton.click()

    // Loaded, not started: the timetable stands still; Start is the one action, no Complete yet.
    await expect.poll(async () => (await getSession(page)).scenarioMode).toBe('READY')
    expect((await getSession(page)).timetableClock.mode).toBe('HELD')
    await expect(page.locator('.trainer-console-controls .is-primary')).toHaveText('Start')
    await expect(page.getByRole('button', { name: 'Complete', exact: true })).toHaveCount(0)

    await startRun(page)
    const started = await getSession(page)

    expect(started.timetableClock.mode).toBe('PLAYBACK')
    expect(started.timetableClock.playbackSpeed).toBe(1)
    expect(started.activeScenario.targetTrainId).toBe('313')

    // 313 comes to RT1 at 07:01, two minutes before its SKG time, labelled
    // 313 (never 000: Haziq, 17 Dec 2026).
    const trainHotspot = traineeWindow.page.locator('[data-testid^="train-hotspot-313-"]')

    await expect(trainHotspot).toHaveCount(1, { timeout: 75_000 })
    await expect(traineeWindow.page.locator('.line-map-train-marker b', { hasText: /^313$/ })).toHaveCount(1)
    await expect(traineeWindow.page.locator('.line-map-train-marker b', { hasText: /^000$/ })).toHaveCount(0)
    await traineeWindow.context.close()
    expect(errors).toEqual([])
  })

  test('Train Withdrawal lesson: Load holds the timetable, Start runs it from 09:00 and 336 comes to PGC NB', async ({ browser, page, request }) => {
    test.setTimeout(120_000)
    const errors = collectPageErrors(page)

    await clearRuntime(page)
    await joinTrainee(page, request)
    const traineeWindow = await openTraineeLineMap(browser, request)

    await page.goto('/ios/modules')

    await page.getByRole('radio', { name: /^Train Withdrawal/ }).click()
    const loadButton = page.getByRole('button', { name: 'Load scenario', exact: true })
    await expect(loadButton).toHaveCount(1)
    await loadButton.click()

    // Loaded, not started: the timetable stands still; Start is the one action, no Complete yet.
    await expect.poll(async () => (await getSession(page)).scenarioMode).toBe('READY')
    expect((await getSession(page)).timetableClock.mode).toBe('HELD')
    await expect(page.locator('.trainer-console-controls .is-primary')).toHaveText('Start')
    await expect(page.getByRole('button', { name: 'Complete', exact: true })).toHaveCount(0)

    await startRun(page)
    const started = await getSession(page)

    expect(started.timetableClock.mode).toBe('PLAYBACK')
    expect(started.timetableClock.playbackSpeed).toBe(1)
    expect(started.activeScenario.targetTrainId).toBe('336')

    // 336 comes to PGC NB at its timetable arrival, 09:00:01, doors open.
    const trainHotspot = traineeWindow.page.locator('[data-testid^="train-hotspot-336-"]')

    await expect(trainHotspot).toHaveCount(1, { timeout: 30_000 })
    await expect.poll(async () => (await getSession(page)).trains.find((train: { id: string }) => train.id === '336')?.occupancySegmentId).toBe('rail-1109')
    await traineeWindow.context.close()
    expect(errors).toEqual([])
  })
  test('fault scenarios only credit acknowledging the incident alarm', async ({ page, request }) => {
    const errors = collectPageErrors(page)

    await clearRuntime(page)
    await joinTrainee(page, request)
    await page.goto('/ios/modules')
    await loadHiddenScenario(page, 'PSD Fault')
    await startRun(page)
    await expect(page.getByRole('region', { name: 'Scenario status' }).getByText('PSD Obstructed', { exact: true })).toBeVisible()

    const ackAlarmTask = async () => (await getSession(page)).scenarioTasks.ackAlarm

    await page.goto('/screen/alarms')
    await expect(page.locator('.alarm-dom-row--data', { hasText: 'IOS scenario armed' })).toHaveCount(0)
    // Another alarm on the summary is not the incident.
    await page.locator('.alarm-dom-row--data', { hasText: 'DMS: Timetable Loading Acknowledgement' }).first().click()
    await page.getByRole('button', { name: 'Ack. selection' }).click()
    await expect(page.locator('.alarm-dom-status')).toContainText('Acknowledged selected alarm')
    await page.waitForTimeout(500)
    expect(await ackAlarmTask()).toBe(false)

    await page.locator('.alarm-dom-row--data', { hasText: /PSD: [A-Z]{3} (NB|SB) Door 07 Obstructed/ }).first().click()
    await page.getByRole('button', { name: 'Ack. selection' }).click()
    await expect.poll(ackAlarmTask).toBe(true)
    expect(errors).toEqual([])
  })

  // A monitor shows the server's session or says it is waiting for it, never
  // a stand-in: rows clicked on a stand-in were refused as "for an earlier
  // lesson" (its lesson was no lesson at all).
  test('a monitor waiting for its session says so, then acts on the server\'s', async ({ page, request }) => {
    await clearRuntime(page)
    await joinTrainee(page, request)
    // Its own stream (no shared worker), so its first snapshot can be held back.
    await page.addInitScript(() => {
      delete (window as { SharedWorker?: unknown }).SharedWorker
    })

    let release: () => void = () => undefined
    const held = new Promise<void>((resolve) => {
      release = resolve
    })

    await page.route(/\/api\/session(\/events)?(\?|$)/, async (route) => {
      await held
      await route.continue()
    })
    await page.goto('/screen/alarms')
    await expect(page.getByRole('status').filter({ hasText: MONITOR_CONNECTING_TEXT })).toBeVisible()
    await expect(page.locator('.alarm-dom-row--data')).toHaveCount(0)

    release()
    await page.locator('.alarm-dom-row--data', { hasText: 'DMS: Timetable Loading Acknowledgement' }).first().click()
    await page.getByRole('button', { name: 'Ack. selection' }).click()
    await expect(page.locator('.alarm-dom-status')).toContainText('Acknowledged selected alarm')
  })

  test('a trainee signs in, joins with the session code and the trainer sees them', async ({ browser, page }) => {
    const errors = collectPageErrors(page)

    await clearRuntime(page)

    // The trainee uses their own browser, signed in through the form.
    const traineeContext = await browser.newContext()
    const trainee = await traineeContext.newPage()

    await trainee.goto('/ios/modules')
    await expect(trainee.getByRole('heading', { name: 'Sign in' })).toBeVisible()
    await trainee.getByLabel('Username').fill(TRAINEE.username)
    await trainee.getByLabel('Password').fill(PASSWORD)
    await trainee.getByRole('button', { name: 'Sign in' }).click()

    // The console is for trainers; the notice offers the trainee's own page.
    await expect(trainee.getByRole('heading', { name: 'Not available' })).toBeVisible()
    await expect(trainee.getByText(`Signed in as ${TRAINEE.name}`)).toBeVisible()
    await trainee.getByRole('button', { name: 'Go to My session' }).click()
    await expect(trainee).toHaveURL(/\/session\/join$/)

    await trainee.getByLabel('Session code').fill('WRONG-CODE')
    await trainee.getByRole('button', { name: 'Join session' }).click()
    await expect(trainee.getByRole('alert')).toContainText('does not match')

    const sessionCode = (await getSession(page)).sessionMeta.code
    await trainee.getByLabel('Session code').fill(sessionCode.toLowerCase())
    await trainee.getByRole('button', { name: 'Join session' }).click()
    await expect(trainee.getByRole('status')).toContainText('Waiting for trainer')

    await page.goto('/ios/modules')
    await expect(page.getByLabel('Session').getByText(sessionCode, { exact: true })).toBeVisible()
    await expect(page.getByLabel('Session').getByText(TRAINEE.name)).toBeVisible()

    // The trainee page reports a running exercise without naming the incident.
    await loadHiddenScenario(page, 'PSD Fault')
    await startRun(page)
    await expect(trainee.getByRole('status')).toContainText('Exercise running')
    await expect(trainee.getByText(/PSD/)).toHaveCount(0)

    // The trainee's actions are logged under their account.
    const log = await (await page.request.get('/api/session/actions', { headers: trainerHeaders() })).json() as { actions: Array<{ action_type: string; actor_id: string }> }

    expect(log.actions.find((entry) => entry.action_type === 'TRAINEE_JOIN')?.actor_id).toBe(TRAINEE.username)
    await traineeContext.close()
    expect(errors).toEqual([])
  })

  test('two trainees work in separate exercises side by side', async ({ browser, page, request }) => {
    const errors = collectPageErrors(page)

    await clearRuntime(page)
    await page.goto('/ios/modules')
    await page.getByRole('button', { name: 'Add Exercise 2' }).click()

    const exercise1 = page.getByRole('region', { name: 'Exercise 1' })
    const exercise2 = page.getByRole('region', { name: 'Exercise 2' })
    const tab = (name: string) => page.getByRole('tab', { name: new RegExp(name) })

    // One exercise shows at a time; a new one opens in front.
    await expect(exercise2).toBeVisible()
    await expect(exercise1).toBeHidden()

    // The code shows once the exercise's session has arrived.
    await expect(exercise2.locator('.trainer-console-code')).toHaveText(/^[A-Z2-9]{4}$/)

    const code2 = (await exercise2.locator('.trainer-console-code').textContent())!.trim()

    // The trainee joins Exercise 2 with its code.
    const traineeContext = await browser.newContext()

    await signInBrowser(traineeContext, await signInToken(request, TRAINEE.username))

    const trainee = await traineeContext.newPage()

    await trainee.goto('/session/join')
    await trainee.getByLabel('Session code').fill(code2)
    await trainee.getByRole('button', { name: 'Join session' }).click()
    await expect(trainee.getByRole('status')).toContainText('Waiting for trainer')
    await expect(trainee.locator('.trainee-facts')).toContainText(code2)
    await expect(exercise2.getByLabel('Session').getByText(TRAINEE.name)).toBeVisible()

    // A scenario loaded into Exercise 2 leaves Exercise 1 idle.
    await loadHiddenScenario(page, 'PSD Fault', undefined, code2)
    await exercise2.getByRole('button', { name: 'Start', exact: true }).click()
    await expect(exercise2.getByRole('region', { name: 'Scenario status' }).getByText('RUNNING', { exact: true })).toBeVisible()
    await expect(tab('Exercise 2')).toContainText('running')
    await tab('Exercise 1').click()
    await expect(exercise1.getByRole('region', { name: 'Scenario status' }).getByText('IDLE', { exact: true })).toBeVisible()
    await tab('Exercise 2').click()
    await expect(trainee.getByRole('status')).toContainText('Exercise running')

    // The trainee's monitors show their exercise, and follow them when moved.
    const incidentAlarm = trainee.locator('.alarm-dom-row--data', { hasText: /PSD: [A-Z]{3} (NB|SB) Door 07 Obstructed/ })

    await trainee.goto('/screen/alarms')
    await expect(incidentAlarm).toHaveCount(1)

    // She cannot be moved while her run is going; stopping it asks first.
    await expect(exercise2.getByRole('button', { name: 'Move to Exercise 1' })).toBeDisabled()
    await exercise2.getByRole('button', { name: 'Stop', exact: true }).click()
    await exercise2.getByRole('alertdialog', { name: 'Stop the run?' }).getByRole('button', { name: 'Stop run' }).click()
    await expect(exercise2.getByRole('region', { name: 'Scenario status' }).getByText('IDLE', { exact: true })).toBeVisible()
    await exercise2.getByRole('button', { name: 'Move to Exercise 1' }).click()
    await tab('Exercise 1').click()
    await expect(exercise1.getByLabel('Session').getByText(TRAINEE.name)).toBeVisible()
    await expect(incidentAlarm).toHaveCount(0)
    await tab('Exercise 2').click()

    // Exercise 2's list says where she is now, and assigning her moves her back.
    await expect(exercise2.getByRole('button', { name: 'Move here' })).toBeVisible()
    await expect(exercise2.locator('.trainer-exercise-assign')).toContainText(`${TRAINEE.name} (in Exercise 1)`)

    await exercise2.getByRole('button', { name: 'Close exercise' }).click()
    await expect(exercise2).toHaveCount(0)
    await traineeContext.close()
    expect(errors).toEqual([])
  })

  test('the trainer reviews a past run and the trainee sees their progress', async ({ browser, page, request }) => {
    const errors = collectPageErrors(page)

    await clearRuntime(page)

    const traineeToken = await signInToken(request, TRAINEE.username)
    const traineeHeaders = { authorization: `Bearer ${traineeToken}` }
    const code = (await getSession(page)).sessionMeta.code

    await request.post('/api/class/join', { data: { code }, headers: traineeHeaders })
    await page.goto('/ios/modules')
    await loadHiddenScenario(page, 'PSD Fault')
    await startRun(page)
    await expect(page.getByRole('region', { name: 'Scenario status' }).getByText('RUNNING', { exact: true })).toBeVisible()

    // The trainee acts on their monitors; the trainer saves notes (a draft while
    // the run goes on) and ends the run, which archives it with the notes.
    const incident = (await getSession(page)).alarmSummaryRows.find((row: { scenarioAlarm?: boolean }) => row.scenarioAlarm)

    await postSessionCommand(request, {
      data: { command: { rowKeys: [`${incident.timestamp}|${incident.asset}|${incident.description}`], type: 'ACK_ALARMS' }, sourceId: 'e2e' },
      headers: traineeHeaders,
    })
    // Every notes write names its run and the version it was made over (R3).
    const live = await (await request.get('/api/session', { headers: trainerHeaders() })).json()

    expect((await request.post('/api/reports', {
      data: { notes: 'E2E history check', runId: `${live.sessionId}#${live.session.sessionMeta.startedAt}`, version: 0 },
      headers: trainerHeaders(),
    })).status()).toBe(201)
    await postSessionCommand(request, { data: { command: { state: 'COMPLETE', type: 'SET_SCENARIO_STATE' }, sourceId: 'e2e' }, headers: trainerHeaders() })

    await page.getByRole('button', { name: 'History' }).click()
    await expect(page.getByRole('heading', { name: 'Run history' })).toBeVisible()
    await page.getByRole('button', { name: /PSD Obstructed/ }).first().click()
    await expect(page.getByLabel('Trainer notes')).toHaveValue('E2E history check')
    await expect(page.getByTestId('notes-status')).toHaveText('Not signed')

    const actions = page.locator('.run-record-actions')

    // Every action is one click away.
    await page.getByText(/^All actions/).click()

    await expect(actions.getByRole('row', { name: /Aisyah \(trainee\).*Acknowledged alarms/ })).toBeVisible()
    await expect(actions.getByRole('row', { name: /Loaded the scenario/ })).toBeVisible()

    // The run and the run list export as CSV for training records.
    const runCsv = await downloadText(page, () => page.locator('.history-detail').getByRole('button', { name: 'Export CSV' }).click())

    expect(runCsv.name).toMatch(/^occ-run-aisyah-\d{4}-\d{2}-\d{2}-PSD-Obstructed\.csv$/)
    expect(runCsv.text.startsWith('\uFEFFRun,PSD Obstructed')).toBe(true)
    expect(runCsv.text).toContain('Notes status,Not signed')
    expect(runCsv.text).toContain('Unsigned notes,E2E history check')
    expect(runCsv.text).toMatch(/Aisyah,trainee,Acknowledged alarms,.*,Done/)

    await expect(page.getByRole('button', { name: 'Print / PDF' })).toBeVisible()
    await page.keyboard.press('Escape')

    const listCsv = await downloadText(page, () => page.locator('.app-shell-actions').getByRole('button', { name: 'Export CSV' }).click())

    expect(listCsv.name).toMatch(/^occ-runs-all-\d{4}-\d{2}-\d{2}\.csv$/)
    expect(listCsv.text).toContain('Date,Trainee,Scenario,Exercise')
    expect(listCsv.text).toMatch(/Aisyah,PSD Obstructed,1,[A-Z2-9]{4},practice,STOPPED/)
    expect(listCsv.text).not.toMatch(/score|wrong actions/i)

    // The trainee's own progress.
    const traineeContext = await browser.newContext()

    await signInBrowser(traineeContext, traineeToken)

    const trainee = await traineeContext.newPage()

    await trainee.goto('/progress')
    await expect(trainee.getByRole('heading', { name: 'My progress' })).toBeVisible()
    await expect(trainee.getByRole('region', { name: 'Totals' })).toContainText(TRAINEE.name)
    await expect(trainee.getByRole('button', { name: /PSD Obstructed/ }).first()).toBeVisible()
    // M8: passes are counted ("0 of 1"), never a percentage.
    await expect(trainee.getByRole('row', { name: /PSD Obstructed/ }).first()).toContainText(/\d+ of \d+/)
    await expect(trainee.getByRole('main')).not.toContainText('%')
    await traineeContext.close()
    expect(errors).toEqual([])
  })

  test('a train loop & shuttle disruption is worked from the Calls panel', async ({ page, request }) => {
    const errors = collectPageErrors(page)

    await clearRuntime(page)
    await joinTrainee(page, request)
    await page.goto('/ios/modules')
    await loadHiddenScenario(page, 'Train Loop & Shuttle Service', 'Dual train loop with shuttle')
    await startRun(page)

    const status = page.getByRole('region', { name: 'Scenario status' })

    await expect(status.getByText('Dual train loop with shuttle', { exact: true })).toBeVisible()
    await expect(status).toContainText('line-wide')
    await expect(page.getByText(/Service disruption: loops PGC – HGN and HBF – FRP; shuttle HGN – SER/).first()).toBeVisible()

    // Line-wide: no scenario train, nothing held.
    expect((await getSession(page)).activeScenario.targetTrainId).toBeUndefined()

    // Each SOP call is made from the Calls dialog on the Line Map.
    const calls = [
      { channel: 'Radio', message: 'Train loop service and free regular & bridging bus service in operation', to: 'Radio - Broadcast to all Stations & Trains' },
      { channel: 'Teleph.', message: 'Train loop service implemented: your station is an intermediate terminal', station: 'FRP', to: 'Teleph. - Station Staff (SM/ASM)' },
      { channel: 'Teleph.', message: 'Prepare and record disruption PA for stations and trains', to: 'Teleph. - Communication Controller (CoC)' },
      { channel: 'Teleph.', message: 'Prepare and record PA for stations and train on the shuttle service', to: 'Teleph. - Communication Controller (CoC)' },
      { channel: 'Teleph.', message: 'Disseminate the Train Disruption Notice to all stations', to: 'Teleph. - Communication Controller (CoC)' },
      { channel: 'Radio', message: 'CSOs to make local PA in the train every 4 minutes', to: 'Radio - Broadcast to all Stations & Trains' },
    ]

    await page.goto('/screen/line-map')

    const callControls = page.getByLabel('Call controls')

    for (const call of calls) {
      await callControls.getByRole('button', { name: new RegExp(`^${call.channel.replace('.', '\\.')} \\d+$`) }).click()

      const dialog = page.getByRole('dialog', { name: 'OCC communications' })
      const field = (name: string) => dialog.locator('.comms-dialog-field', { has: page.getByText(name, { exact: true }) }).locator('select')

      await field('Call to').selectOption({ label: call.to })

      if (call.station) {
        await field('Station').selectOption(call.station)
      }

      await field('Message').selectOption({ label: call.message })
      await dialog.getByRole('button', { name: 'Send' }).click()
      await expect(dialog.locator('output')).toHaveText(`Logged: ${call.message}`)
      await dialog.getByRole('button', { name: 'Close' }).click()
    }

    // The checklist is done but for the review; the trainer completes it as a pass.
    await page.goto('/ios/modules')
    await expect(status).toContainText('6 / 7')
    // Only the review is left: Complete is the main action.
    await expect(status.locator('.trainer-console-controls .is-primary')).toHaveText('Complete')
    await status.getByRole('button', { name: 'Complete' }).click()
    await expect(status.getByText('ENDED', { exact: true })).toBeVisible()
    await expect(status.locator('.tc-result-chip')).toHaveText('PASS')
    await expect(status.locator('.trainer-console-controls .is-primary')).toHaveText('Open Report')
    await expect(status.getByRole('button', { name: 'Complete' })).toHaveCount(0)
    await expect(status).not.toContainText('%')
    expect((await getSession(page)).runLedger.outcome.result).toBe('PASS')
    expect(errors).toEqual([])
  })

  test('the trainer confirms doors & PSDs closed in an unscheduled withdrawal', async ({ page, request }) => {
    const errors = collectPageErrors(page)

    await clearRuntime(page)
    await joinTrainee(page, request)
    await page.goto('/ios/modules')
    await loadHiddenScenario(page, 'Unscheduled Train Withdrawal')
    await startRun(page)

    const status = page.getByRole('region', { name: 'Scenario status' })

    await expect(status.getByText('Unscheduled Train Withdrawal', { exact: true })).toBeVisible()

    // The train CC chose is held at a platform, named in the notice.
    const session = await getSession(page)
    const trainId = session.activeScenario.targetTrainId as string
    const { station, track } = session.activeScenario.faultLocation as { station: string; track: string }

    expect(session.trains.find((train: { id: string }) => train.id === trainId)?.status).toBe('HOLD')
    await expect(page.getByText(`CC has decided to withdraw Train ${trainId} at ${station} ${track}`).first()).toBeVisible()

    // The trainee makes the SOP calls.
    const traineeHeaders = { authorization: `Bearer ${await signInToken(request, TRAINEE.username)}` }

    for (const messageId of ['driver-withdraw-train-clear', 'station-assist-train-clear', 'coc-withdrawal-pa', 'dtc-withdrawal-return', 'driver-train-clear-received']) {
      const response = await postSessionCommand(request, {
        data: { command: { request: { messageId, station, trainId }, type: 'LOG_CALL' }, sourceId: 'e2e' },
        headers: traineeHeaders,
      })

      expect(response.ok()).toBeTruthy()
    }

    // Closing doors & PSDs has no simulator command: the trainer confirms it.
    const doorsStep = page.locator('.trainer-console-tasks li', { hasText: 'Close all train doors & PSDs for train clear' })

    await doorsStep.getByRole('button', { name: 'Confirm' }).click()
    // Done steps fold into a count; the trainer step no longer waits on the trainer.
    await expect(doorsStep).toHaveCount(0)
    await expect(page.getByRole('button', { name: /6 steps done/ })).toBeVisible()
    await expect(status).toContainText('6 / 9')

    // Complete before the train is selected, routed and moved asks first, in
    // one line (the open count and the next step): Cancel keeps the run going.
    await status.getByRole('button', { name: 'Complete' }).click()
    const confirm = page.getByRole('alertdialog', { name: 'End the lesson now?' })

    await expect(confirm).toContainText(/Not finished: \d+ steps? open\. Next: /)
    expect((await confirm.innerText()).match(/Not finished/g)).toHaveLength(1)
    await confirm.getByRole('button', { name: 'Cancel' }).click()
    await expect(status.getByText('RUNNING', { exact: true })).toBeVisible()

    // Ending it records the open steps Not done: the result is Stopped.
    await status.getByRole('button', { name: 'Complete' }).click()
    await page.getByRole('alertdialog', { name: 'End the lesson now?' }).getByRole('button', { name: 'End lesson' }).click()
    await expect(status.getByText('ENDED', { exact: true })).toBeVisible()
    await expect(status.locator('.tc-result-chip')).toHaveText('STOPPED')
    await expect(page.locator('.tc-end-cue')).toContainText('Saved to History')
    expect((await getSession(page)).runLedger.outcome.result).toBe('STOPPED')
    expect(errors).toEqual([])
  })

  test('R18: anyone signed in changes their own password from the sidebar and stays signed in', async ({ browser, request }) => {
    // Its own trainee account, so the other tests' passwords stay as they are.
    const person = { name: 'Password Trainee', username: `pw.trainee.${Date.now()}` }

    await request.post('/api/users', { data: { ...person, password: PASSWORD, role: 'trainee' }, headers: trainerHeaders() })

    const context = await browser.newContext()
    const page = await context.newPage()
    const errors = collectPageErrors(page)

    await page.goto('/')
    await page.getByLabel('Username').fill(person.username)
    await page.getByRole('textbox', { name: 'Password' }).fill(PASSWORD)

    // Show reveals the password typed, Hide masks it again.
    await page.getByRole('button', { name: 'Show' }).click()
    await expect(page.getByRole('textbox', { name: 'Password' })).toHaveAttribute('type', 'text')
    await page.getByRole('button', { name: 'Hide' }).click()
    await expect(page.getByRole('textbox', { name: 'Password' })).toHaveAttribute('type', 'password')
    await page.getByRole('button', { name: 'Sign in' }).click()

    // M5: the sign-in goes straight to the trainee's home, no start page.
    await expect(page).toHaveURL(/\/session\/join$/)

    const panel = page.getByRole('dialog', { name: 'Change password' })

    await page.getByRole('button', { name: 'Change password' }).click()
    await panel.getByLabel('Current password').fill('not-the-password')
    await panel.getByLabel('New password', { exact: true }).fill('new-password-1')
    await panel.getByLabel('New password again').fill('new-password-2')
    await panel.getByRole('button', { name: 'Change password' }).click()
    await expect(panel.getByRole('alert')).toHaveText('The two passwords do not match.')

    await panel.getByLabel('New password again').fill('new-password-1')
    await panel.getByRole('button', { name: 'Change password' }).click()
    await expect(panel.getByRole('alert')).toHaveText('The current password is wrong.')

    await panel.getByLabel('Current password').fill(PASSWORD)
    await panel.getByRole('button', { name: 'Change password' }).click()
    await expect(panel).toHaveCount(0)
    await expect(page.getByRole('status').filter({ hasText: 'Password changed.' })).toBeVisible()
    await expect(page).toHaveURL(/\/session\/join$/)

    // The old password no longer signs in; the new one does.
    expect((await request.post('/api/auth/login', { data: { password: PASSWORD, username: person.username } })).status()).toBe(401)

    await page.getByRole('button', { name: 'Sign out' }).click()
    await page.getByLabel('Username').fill(person.username)
    await page.getByRole('textbox', { name: 'Password' }).fill('new-password-1')
    await page.getByRole('button', { name: 'Sign in' }).click()
    await expect(page).toHaveURL(/\/session\/join$/)
    await context.close()
    // Only the wrong current password was refused (400), on purpose.
    expect(errors.filter((line) => !/\b400\b/.test(line))).toEqual([])
  })

  test('M5: "/" sends a signed-in trainer to the Console, with no start page', async ({ browser }) => {
    const context = await browser.newContext()

    await signInBrowser(context, trainerToken)

    const page = await context.newPage()

    await page.goto('/')
    await expect(page).toHaveURL(/\/ios\/modules$/)
    await expect(page.getByRole('heading', { name: 'Trainer Console' })).toBeVisible()
    await context.close()
  })

  test('R16: a host with accounts never shows set-up', async ({ browser }) => {
    const context = await browser.newContext()
    const page = await context.newPage()

    for (const route of ['/', '/admin', '/session/join']) {
      await page.goto(route)
      await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible()
      await expect(page.getByRole('heading', { name: 'Admin account' })).toHaveCount(0)
    }

    await context.close()
  })

  // A new host (no accounts yet): the status is answered as a new host would
  // and set-up signs in as the test trainer, so the shared test data stays.
  test('R16: first run creates the admin and lands on People with the next step', async ({ browser, request }) => {
    const context = await browser.newContext()
    const page = await context.newPage()
    let setupBody: Record<string, unknown> | null = null

    await page.route('**/api/auth/status', (route) => route.fulfill({ json: { needsSetup: true } }))
    await page.route('**/api/auth/setup', async (route) => {
      setupBody = route.request().postDataJSON() as Record<string, unknown>

      const signIn = await request.post('/api/auth/login', { data: { password: PASSWORD, username: TRAINER.username } })

      await route.fulfill({ json: await signIn.json(), status: 201 })
    })
    // Before the first run.
    await page.route(/\/api\/history(\?|$)/, (route) => route.fulfill({ json: { runs: [] } }))

    await page.goto('/')
    await expect(page.getByRole('heading', { name: 'Admin account' })).toBeVisible()
    await expect(page.getByRole('list', { name: 'First steps' })).toBeVisible()
    await page.getByLabel('Full name').fill(TRAINER.name)
    await page.getByLabel('Username').fill(TRAINER.username)
    await page.getByRole('textbox', { name: 'Password', exact: true }).fill(PASSWORD)
    await page.getByLabel('Password again').fill('another-password')
    await page.getByRole('button', { name: 'Create admin and add people' }).click()
    await expect(page.getByRole('alert')).toHaveText('The two passwords do not match.')
    expect(setupBody).toBeNull()

    await page.getByLabel('Password again').fill(PASSWORD)
    await page.getByRole('button', { name: 'Create admin and add people' }).click()
    await expect(page).toHaveURL(/\/admin$/)
    await expect(page.getByRole('heading', { name: 'People' })).toBeVisible()
    expect(setupBody).toEqual({ name: TRAINER.name, password: PASSWORD, username: TRAINER.username })

    // Step 1 done; the next step is the trainee's (the test host already has one).
    const steps = page.getByRole('list', { name: 'First steps' })

    await expect(steps.getByRole('listitem').first()).toContainText('(done)')
    await expect(steps.locator('[aria-current="step"]')).toContainText('Run the first lesson')
    await steps.getByRole('button', { name: 'Go to Console' }).click()
    await expect(page).toHaveURL(/\/ios\/modules$/)
    await context.close()
  })

  test('without signing in, every page asks for a sign-in', async ({ browser }) => {
    const context = await browser.newContext()
    const page = await context.newPage()

    for (const route of ['/', '/ios/modules', '/screen/line-map', '/admin']) {
      await page.goto(route)
      await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible()
    }

    await context.close()
  })

  // The server chooses which Line Map runs the timetable traffic (design D.5):
  // first come, no take-over button, and no "view only" on either window.
  test('only one Line Map window runs the trains, and it passes on when that window closes', async ({ context, page }) => {
    await clearRuntime(page)
    await page.goto('/screen/line-map')
    await expect(page.locator('.line-map-dom-root')).toBeVisible()
    await expect.poll(async () => (await getSession(page)).sessionMeta.simulationOwner?.sourceId ?? '').not.toBe('')

    const first = (await getSession(page)).sessionMeta.simulationOwner.sourceId as string
    const second = await context.newPage()

    await second.goto('/screen/line-map')
    await expect(second.locator('.line-map-dom-root')).toBeVisible()
    await expect(page.getByRole('button', { name: 'Take control' })).toHaveCount(0)
    await expect(second.getByRole('button', { name: 'Take control' })).toHaveCount(0)
    await expect(second.getByText('View only')).toHaveCount(0)
    expect((await getSession(page)).sessionMeta.simulationOwner.sourceId).toBe(first)

    // Closing the running window frees the traffic; the other one takes it on.
    await page.close()
    await expect.poll(async () => (await getSession(second)).sessionMeta.simulationOwner?.sourceId ?? first, { timeout: 30_000 }).not.toBe(first)
  })

  test('the Practice coach shows the next step, and nothing in Assessment', async ({ browser, context, page, request }) => {
    await clearRuntime(page)
    await joinTrainee(page, request)
    const traineeWindow = await openTraineeLineMap(browser, request)

    await page.goto('/ios/modules')
    await page.getByRole('radio', { name: /Train Door Fault/ }).click()
    await page.getByRole('button', { name: 'Load scenario', exact: true }).click()
    await startRun(page)

    const aids = page.getByRole('button', { name: /^Tips (on|off)$/ })

    await expect(aids).toHaveText('Tips on')
    await expect(aids).toHaveAttribute('aria-pressed', 'true')

    const trainId = (await getSession(page)).activeScenario.targetTrainId as string
    const alarms = await context.newPage()
    const lineMap = await context.newPage()

    await alarms.goto('/screen/alarms')
    await lineMap.goto('/screen/line-map')

    // The first step is on the Line Map; the other monitors point there.
    const alarmsCoach = alarms.getByRole('complementary', { name: 'Practice coach' })
    const lineMapCoach = lineMap.getByRole('complementary', { name: 'Practice coach' })

    await expect(alarmsCoach).toContainText('Next step is on Monitor 02 Line Map')
    await expect(lineMapCoach).toContainText('Next: Select affected train')

    // As at the OCC, the alarm summary opens with no row selected.
    await expect(alarms.locator('.alarm-dom-row--data').first()).toBeVisible()
    await expect(alarms.locator('.alarm-dom-row--data[aria-pressed="true"]')).toHaveCount(0)

    // Out of order: acknowledging before selecting the train is refused, and the coach says why.
    const alarmsFeedback = alarmsCoach.getByRole('alert')

    await alarms.locator('.alarm-dom-row--data', { hasText: `Train ${trainId} Car 3` }).click()
    await alarms.getByRole('button', { name: 'Ack. selection' }).click()
    await expect(alarmsFeedback).toContainText(`Select Train ${trainId} before acknowledging its alarm.`)
    await alarmsFeedback.getByRole('button', { name: 'Dismiss' }).click()
    await expect(alarmsFeedback).toHaveCount(0)

    // The same refusal from the trainee is kept in the run's record (the trainer's own is not).
    const incident = (await getSession(page)).alarmSummaryRows.find((row: { scenarioAlarm?: boolean }) => row.scenarioAlarm)
    const traineeAck = await postSessionCommand(request, {
      data: { command: { rowKeys: [`${incident.timestamp}|${incident.asset}|${incident.description}`], type: 'ACK_ALARMS' }, sourceId: 'e2e' },
      headers: { authorization: `Bearer ${await signInToken(request, TRAINEE.username)}` },
    })

    expect((await traineeAck.json() as { accepted: boolean }).accepted).toBe(false)
    await expect.poll(async () => (await getSession(page)).runLedger.refusals.length).toBe(1)
    await lineMapCoach.getByRole('button').click()
    await expect(lineMapCoach).toContainText(`Right-click Train ${trainId} on the Line Map`)

    // Show me outlines the train; Locate rings it. Neither takes clicks.
    const highlight = lineMap.getByTestId('coach-highlight')
    const hotspot = lineMap.locator(`[data-testid^="train-hotspot-${trainId}-"]`)
    const covers = async () => {
      const [ring, train] = [await highlight.boundingBox(), await hotspot.boundingBox()]

      return Boolean(ring && train && ring.x <= train.x && ring.y <= train.y
        && ring.x + ring.width >= train.x + train.width && ring.y + ring.height >= train.y + train.height)
    }

    await lineMapCoach.getByRole('button', { name: 'Show me' }).click()
    await expect(highlight).toHaveClass(/coach-highlight--outline/)
    await expect.poll(covers).toBe(true)
    await lineMapCoach.getByRole('button', { name: `Locate Train ${trainId}` }).click()
    await expect(highlight).toHaveClass(/coach-highlight--ring/)
    await expect.poll(covers).toBe(true)
    await hotspot.click({ button: 'right' })

    // Next step is on Alarms: Show me outlines the red row, then Ack. selection once it is selected.
    const incidentRow = alarms.locator('.alarm-dom-row--data', { hasText: `Train ${trainId} Car 3` })

    await alarms.getByRole('button', { name: 'Unselect alarms' }).click()
    await alarmsCoach.locator('.training-coach-head').click()
    await expect(alarmsCoach).toContainText('Acknowledge door fault alarm')
    await alarmsCoach.getByRole('button', { name: 'Show me' }).click()
    await expect.poll(() => outlines(alarms, incidentRow)).toBe(true)
    await incidentRow.click()
    await alarmsCoach.getByRole('button', { name: 'Show me' }).click()
    await expect.poll(() => outlines(alarms, alarms.getByRole('button', { name: 'Ack. selection' }))).toBe(true)

    // Acknowledged: the next step, Apply door fault procedure, is on the Line Map.
    await incidentRow.click()
    await alarms.getByRole('button', { name: 'Ack. selection' }).click()
    await expect(alarmsCoach).toContainText('Next step is on Monitor 02')

    // Tips used are counted for the report and History.
    await expect.poll(async () => (await getSession(page)).assessmentMetrics.aidsUsed).toEqual({ locate: 1, showMe: 3 })

    const report = await context.newPage()

    await report.goto(`/report?session=${encodeURIComponent((await getSession(page)).sessionMeta.code)}`)
    // The report: tips on the summary line, the refusal under To discuss.
    await expect(report.locator('.report-discuss')).toContainText('Show me 3 · Locate 1')
    await expect(report.locator('.report-discuss')).toContainText('Refused: Select Train')
    // The timeline names people, not system sources.
    await report.getByText(/^All actions/).click()
    const reportActions = report.locator('.run-record-actions tbody tr')

    await expect(reportActions.filter({ hasText: 'Refused' }).filter({ hasText: 'Test Trainer' })).toHaveCount(1)
    await expect(reportActions.filter({ hasText: 'Refused' }).filter({ hasText: 'Aisyah' })).toHaveCount(1)
    await expect(reportActions.filter({ hasText: /Scenario Guard|IOS Scenario/ })).toHaveCount(0)
    // Notes saved while the run goes on are a draft: not signed off, sign-off
    // waits for the end, and the run is not in History yet (R3, OCC-02).
    // Reloaded, the saved notes come back.
    await report.getByLabel('Trainer notes').fill('E2E tips check')
    await report.getByRole('button', { name: 'Save notes' }).click()
    await expect(report.locator('.report-saved')).toContainText('Saved')
    await expect(report.getByTestId('notes-status')).toHaveText('Draft')
    await expect(report.getByRole('button', { name: 'Sign off' })).toBeDisabled()
    await report.reload()
    await expect(report.getByLabel('Trainer notes')).toHaveValue('E2E tips check')
    // Unsaved words left in the editor stay with this run when the next one starts.
    await report.getByLabel('Trainer notes').fill('E2E tips check. Unsaved line.')

    // The trainer's switch hides it everywhere.
    await aids.click()
    await expect(aids).toHaveText('Tips off')
    await expect(alarmsCoach).toHaveCount(0)
    await expect(lineMapCoach).toHaveCount(0)
    await aids.click()
    await expect(alarmsCoach).toBeVisible()

    // Assessment: no coach, and the switch cannot turn it on. During a run the
    // scenario picker is behind New lesson.
    await expect(page.getByRole('region', { name: 'Scenario status' })).toContainText('Train Door Fault')
    await page.getByRole('button', { name: 'New lesson' }).click()
    await page.getByRole('radiogroup', { name: 'Training mode' }).getByRole('radio', { name: 'Assessment' }).click()
    await page.getByRole('button', { name: 'Load scenario', exact: true }).click()
    await page.getByRole('alertdialog', { name: 'Start a new run?' }).getByRole('button', { name: 'Start new run' }).click()
    // The door fault appears at Start (Haziq, 11 Dec).
    await startRun(page)
    await expect(aids).toBeDisabled()
    await expect(aids).toHaveText('Tips off')

    // The open Report moved to the new run, with its own empty notes; nothing
    // is signed or copied. The unsaved words stay with the earlier run, named
    // on the Report, and come back when that run is opened in History (R20).
    await expect(report.getByLabel('Trainer notes')).toHaveValue('')
    await expect(report.getByTestId('notes-status')).toHaveText('Draft')
    await expect(report.locator('.run-record-notice')).toContainText('Unsaved notes kept for an earlier run: Train Door Fault')

    // The Practice run ended with the restart: in History with its saved notes,
    // and the unsaved words restored over them until saved or discarded.
    const history = await context.newPage()

    await history.goto('/history')
    await history.getByRole('button', { name: /Train Door Fault/ }).first().click()
    await expect(history.getByLabel('Trainer notes')).toHaveValue('E2E tips check. Unsaved line.')
    await expect(history.locator('.run-notes-unsaved')).toHaveText('Unsaved notes restored')
    await history.locator('.run-notes').getByRole('button', { name: 'Discard' }).click()
    await expect(history.getByLabel('Trainer notes')).toHaveValue('E2E tips check')
    await expect(history.getByTestId('notes-status')).toHaveText('Not signed')
    await expect(history.locator('.history-detail .report-discuss')).toContainText('Show me 3 · Locate 1')
    await history.close()
    await expect(alarmsCoach).toHaveCount(0)
    await expect(lineMapCoach).toHaveCount(0)

    // The same wrong action gets no message in Assessment.
    await alarms.locator('.alarm-dom-row--data', { hasText: 'Car 3' }).first().click()
    const refused = alarms.waitForResponse((response) => response.url().endsWith('/api/session/commands'))

    await alarms.getByRole('button', { name: 'Ack. selection' }).click()
    expect((await (await refused).json()).accepted).toBe(false)
    await expect(alarms.locator('.training-coach-feedback')).toHaveCount(0)

    // Before the run ends, a save is a draft: no sign-off. The trainer ends the
    // run; Sign off, its own action, signs the saved words, and the sign-off
    // is the server's: it survives a reload (R3, OCC-02).
    await expect(report.locator('.report-result')).toHaveText('In progress')
    const scenarioStatus = page.getByRole('region', { name: 'Scenario status' })

    await scenarioStatus.getByRole('button', { name: 'Complete', exact: true }).click()
    await page.getByRole('alertdialog', { name: 'End the lesson now?' }).getByRole('button', { name: 'End lesson' }).click()
    await expect(scenarioStatus.getByText('ENDED', { exact: true })).toBeVisible()
    await expect(report.locator('.report-result')).not.toHaveText('In progress')
    // The earlier run's words were discarded in History: the notice has gone.
    await report.reload()
    await expect(report.locator('.run-record-notice')).toHaveCount(0)
    await report.getByLabel('Trainer notes').fill('E2E sign-off check')
    await report.getByRole('button', { name: 'Save notes' }).click()
    // Saving is not signing.
    await expect(report.getByTestId('notes-status')).toHaveText('Not signed')
    await report.getByRole('button', { name: 'Sign off' }).click()
    await expect(report.getByTestId('notes-status')).toContainText('Signed: Test Trainer')
    await report.reload()
    await expect(report.getByLabel('Trainer notes')).toHaveValue('E2E sign-off check')
    await expect(report.getByTestId('notes-status')).toContainText('Signed: Test Trainer')
    // An edit after sign-off reads as changed; signing again is the trainer's choice.
    await report.getByLabel('Trainer notes').fill('E2E sign-off check. Amended.')
    await report.getByRole('button', { name: 'Save notes' }).click()
    await expect(report.getByTestId('notes-status')).toHaveText('Changed after sign-off')
    await report.close()
    await traineeWindow.context.close()
  })

  test('Show me finds the timetable row and the station panel button', async ({ browser, context, page, request }) => {
    const errors = collectPageErrors(page)

    await clearRuntime(page)
    await joinTrainee(page, request)
    const traineeWindow = await openTraineeLineMap(browser, request)

    await page.goto('/ios/modules')

    // Train Launch: the first step is 313's row in the Timetable; Show me outlines it.
    await page.getByRole('radio', { name: /Manual train launch/ }).click()
    await page.getByRole('button', { name: 'Load scenario', exact: true }).click()
    await startRun(page)

    const timetable = await context.newPage()
    const timetableCoach = timetable.getByRole('complementary', { name: 'Practice coach' })
    const launchRow = timetable.locator('[data-testid^="timetable-row-313-"]').first()

    await timetable.goto('/screen/timetable')
    await expect(timetableCoach).toContainText('313 – Refer to the Train Service information')
    await timetableCoach.locator('.training-coach-head').click()
    await timetableCoach.getByRole('button', { name: 'Show me' }).click()
    await expect.poll(() => outlines(timetable, launchRow)).toBe(true)
    await launchRow.click()
    await expect(timetableCoach).not.toContainText('313 – Refer to the Train Service information')
    await timetable.close()

    // PSD failed to close: once the train is held and the calls are made, IDT from the fault station's panel.
    await loadHiddenScenario(page, 'PSD Fault', 'Single PSD failed to close')
    await expect.poll(async () => (await getSession(page)).activeScenario.id).toBe('psd-fault-fail-close')
    await startRun(page)

    const session = await getSession(page)
    const trainId = session.activeScenario.targetTrainId as string
    const station = session.activeScenario.faultLocation.station as string
    const incident = session.alarmSummaryRows.find((row: { scenarioAlarm?: boolean }) => row.scenarioAlarm)
    const send = async (command: Record<string, unknown>) => {
      const response = await postSessionCommand(page.request, { data: { command, sourceId: 'e2e' }, headers: trainerHeaders() })

      expect((await response.json()).accepted, String(command.type)).toBe(true)
    }

    await send({ trainId, type: 'SELECT_TRAIN', view: 'menu' })
    await send({ rowKeys: [`${incident.timestamp}|${incident.asset}|${incident.description}`], type: 'ACK_ALARMS' })
    await send({ detail: '', trainId, type: 'TRAIN_HOLD' })

    for (const messageId of ['station-investigate-psd', 'wc-alert-fault', 'cc-alert-incident', 'driver-standby-console', 'station-isolate-psd-open']) {
      await send({ request: { messageId, station, trainId }, type: 'LOG_CALL' })
    }

    const lineMap = await context.newPage()
    const lineMapCoach = lineMap.getByRole('complementary', { name: 'Practice coach' })
    const panelX = Math.round(platformData.find((platform) => platform.code === station)!.x)

    await lineMap.goto('/screen/line-map')
    await expect(lineMapCoach).toContainText('Next: Issue IDT')
    await lineMapCoach.locator('.training-coach-head').click()
    await expect(lineMapCoach).toContainText(`DISPATCH on the ${station} station panel`)
    await lineMapCoach.getByRole('button', { name: 'Show me' }).click()
    await expect.poll(() => outlines(lineMap, lineMap.getByTestId(`line-map-command-DISPATCH-${panelX}`))).toBe(true)

    // The panel commands the train at its own station: its dialog names that train.
    const commandDialog = lineMap.locator('.line-map-popup-window--command')

    await lineMap.getByTestId(`line-map-command-DISPATCH-${panelX}`).click()
    await expect(commandDialog).toContainText(`EMU/${trainId}/TRN`)
    await commandDialog.getByRole('button', { name: 'Close' }).click()

    // A panel at a station with no train is refused, and the coach says so.
    const trains = (await getSession(page)).trains as Array<{ lineMapVisible?: boolean; x: number }>
    const empty = platformData.find((platform) => ['SKG', 'PGL', 'PGC'].includes(platform.code)
      && !trains.some((train) => train.lineMapVisible !== false && Math.abs(train.x - platform.x) <= 45))

    if (empty) {
      await lineMap.getByTestId(`line-map-command-DISPATCH-${Math.round(empty.x)}`).click()
      await expect(commandDialog).toContainText('EMU/---/TRN')
      await commandDialog.getByRole('button', { name: 'Apply' }).click()
      await expect(lineMapCoach.getByRole('alert')).toContainText(`No train at ${empty.code}.`)
    }

    await traineeWindow.context.close()
    expect(errors).toEqual([])
  })

  // R13: Show me points at the control for the step's next click, and follows
  // the trainee click by click: the train, its menu, the inspector's Control
  // page, the door request list and its option, the confirmation; then for the
  // route, the signal ahead, Define Route, the route, Set and Confirm.
  test('Show me follows the Door Fault procedure and route click by click', async ({ browser, page, request }) => {
    test.setTimeout(120_000)
    const errors = collectPageErrors(page)

    await clearRuntime(page)
    await joinTrainee(page, request)
    const traineeWindow = await openTraineeLineMap(browser, request)
    const map = traineeWindow.page
    const coach = map.getByRole('complementary', { name: 'Practice coach' })

    await page.goto('/ios/modules')
    await page.getByRole('radio', { name: /Train Door Fault/ }).click()
    await page.getByRole('radiogroup', { name: 'Training mode' }).getByRole('radio', { name: 'Practice' }).click()
    await page.getByRole('button', { name: 'Load scenario', exact: true }).click()
    await startRun(page)

    const trainId = (await getSession(page)).activeScenario.targetTrainId as string
    const traineeHeaders = { authorization: `Bearer ${await signInToken(request, TRAINEE.username)}` }
    const send = async (command: Record<string, unknown>) => {
      const response = await postSessionCommand(request, { data: { command, sourceId: 'e2e' }, headers: traineeHeaders })

      expect((await response.json()).accepted, String(command.type)).toBe(true)
    }
    const alarm = (await getSession(page)).alarmSummaryRows.find((row: { scenarioAlarm?: boolean }) => row.scenarioAlarm)

    await send({ trainId, type: 'SELECT_TRAIN', view: 'menu' })
    await send({ rowKeys: [`${alarm.timestamp}|${alarm.asset}|${alarm.description}`], type: 'ACK_ALARMS' })
    await map.keyboard.press('Escape')
    await expect(coach).toContainText('Next: Apply door fault procedure')

    // What the outline is drawn round, and where to click it.
    const outlined = () => map.evaluate(() => {
      const ring = document.querySelector('[data-testid="coach-highlight"]')

      if (!ring) {
        return null
      }

      const box = ring.getBoundingClientRect()
      const x = box.left + box.width / 2
      const y = box.top + box.height / 2
      const element = document.elementFromPoint(x, y)?.closest('button, [data-testid]')

      return { text: (element?.textContent ?? '').replace(/\s+/g, ' ').trim(), testId: element?.getAttribute('data-testid') ?? '', x, y }
    })
    const follow = async (expected: Array<RegExp>) => {
      await coach.getByRole('button', { name: 'Show me' }).click()

      for (const [index, pattern] of expected.entries()) {
        await expect.poll(async () => {
          const target = await outlined()

          return target ? `${target.testId} ${target.text}` : ''
        }).toMatch(pattern)

        const target = (await outlined())!

        await map.mouse.click(target.x, target.y, { button: index === 0 ? 'right' : 'left' })
      }
    }

    await coach.locator('.training-coach-head').click()
    await follow([new RegExp(`^train-hotspot-${trainId}-`), /Open inspector/, /Control page$/, /^ ?$/, /Cycle Door/, /\bConfirm$/])
    await expect(coach).toContainText('Next: Apply movement route after recovery')
    await map.getByRole('button', { name: 'Close', exact: true }).first().click()

    const signal = (await coach.locator('.training-coach-body li').first().innerText()).match(/signal (S\d+)/)![1]

    await follow([new RegExp(`\\b${signal}\\b`), /Define Route$/, /Route R/, /\bSet$/, /\bConfirm$/])
    await expect.poll(async () => (await getSession(page)).scenarioTasks.setRoute).toBe(true)

    // The trainer's review waits on the trainee's release: the coach says so.
    await expect(coach).toContainText(`Next: Release Train ${trainId}`)
    await expect(page.locator('.tc-step-wait')).toHaveText(`Waiting on trainee: Release Train ${trainId}`)
    await traineeWindow.context.close()
    expect(errors).toEqual([])
  })
})
