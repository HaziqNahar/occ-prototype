import { expect, test } from '@playwright/test'
import type { APIRequestContext, Browser, BrowserContext, Page } from '@playwright/test'
import { LINE_MAP_LOST_NOTE, LINE_MAP_LOST_TRAINEE_NOTE } from '../src/session-commands/lineMapLost'
import { POPUP_BLOCKED_TEXT } from '../src/occMonitors'
import { postSessionCommand } from './support/sessionCommands'

// Monitor continuity and connections (OCC-08, OCC-20): a trainer and a trainee
// in separate browser profiles, as at the OCC.

const PASSWORD = 'e2e-password-1'
const TRAINER = { name: 'Test Trainer', username: 'e2e.trainer' }
const TRAINEE = { name: 'Aisyah', username: 'aisyah' }
let trainerToken = ''

async function signInToken(request: APIRequestContext, username: string) {
  const response = await request.post('/api/auth/login', { data: { password: PASSWORD, username } })

  return (await response.json() as { token: string }).token
}

async function ensureAccounts(request: APIRequestContext) {
  const status = await (await request.get('/api/auth/status')).json() as { needsSetup: boolean }

  if (status.needsSetup) {
    await request.post('/api/auth/setup', { data: { ...TRAINER, password: PASSWORD } })
  }

  trainerToken = await signInToken(request, TRAINER.username)
  await request.post('/api/users', { data: { ...TRAINEE, password: PASSWORD, role: 'trainee' }, headers: trainerHeaders() })

  const listed = await (await request.get('/api/sessions', { headers: trainerHeaders() })).json() as { sessions: unknown[] }

  if (listed.sessions.length === 0) {
    await request.post('/api/sessions', { data: {}, headers: trainerHeaders() })
  }
}

const trainerHeaders = () => ({ authorization: `Bearer ${trainerToken}` })

async function getSession(request: APIRequestContext) {
  return (await (await request.get('/api/session', { headers: trainerHeaders() })).json()).session
}

async function newSignedInContext(browser: Browser, token: string, options: { blockPopups?: boolean } = {}) {
  const context = await browser.newContext({ viewport: { height: 768, width: 1366 } })

  await context.addInitScript((value) => window.localStorage.setItem('occ.auth.token.v1', value), token)

  if (options.blockPopups) {
    // As a browser that blocks pop-ups: window.open gives nothing.
    await context.addInitScript(() => {
      window.open = () => null
    })
  }

  return context
}

// One fresh Exercise 1 with the trainee in it.
async function freshExerciseWithTrainee(request: APIRequestContext) {
  const listed = await (await request.get('/api/sessions', { headers: trainerHeaders() })).json() as {
    sessions: Array<{ exercise: number; id: string; trainees: Array<{ id: string }> }>
  }

  for (const exercise of listed.sessions) {
    await postSessionCommand(request, { data: { command: { type: 'RESET_SCENARIO' }, sessionId: exercise.id, sourceId: 'e2e' }, headers: trainerHeaders() })

    for (const trainee of exercise.trainees) {
      await postSessionCommand(request, { data: { command: { traineeId: trainee.id, type: 'TRAINEE_LEAVE' }, sessionId: exercise.id, sourceId: 'e2e' }, headers: trainerHeaders() })
    }

    if (exercise.exercise > 1) {
      await request.delete(`/api/sessions/${encodeURIComponent(exercise.id)}`, { headers: trainerHeaders() })
    }
  }

  expect((await request.post('/api/session/runtime', { data: { sourceId: 'e2e' }, headers: trainerHeaders() })).ok()).toBeTruthy()

  const code = (await getSession(request)).sessionMeta.code as string
  const joined = await request.post('/api/class/join', { data: { code }, headers: { authorization: `Bearer ${await signInToken(request, TRAINEE.username)}` } })

  expect(joined.ok()).toBeTruthy()

  return code
}

// The trainee's monitors in their own profile: the Line Map, which opens Alarms and Timetable.
async function openTraineeMonitors(browser: Browser, request: APIRequestContext, options: { blockPopups?: boolean } = {}) {
  const context = await newSignedInContext(browser, await signInToken(request, TRAINEE.username), options)
  const join = await context.newPage()

  await join.goto('/session/join')

  let lineMap: Page

  if (options.blockPopups) {
    lineMap = await context.newPage()
    await lineMap.goto('/screen/line-map')
  } else {
    // As the trainee does: Open my monitors opens the three named windows.
    await join.getByRole('button', { name: 'Open my monitors' }).click()
    lineMap = await findPage(context, '/screen/line-map')
  }

  await expect(lineMap.locator('.line-map-dom-root')).toBeVisible()
  await expect.poll(async () => (await getSession(request)).sessionMeta.simulationOwner?.userRole).toBe('trainee')

  return { context, join, lineMap }
}

async function startDoorFault(consolePage: Page, request: APIRequestContext) {
  await consolePage.goto('/ios/modules')
  await consolePage.getByRole('radio', { name: /Train Door Fault/ }).click()
  await consolePage.getByRole('button', { name: 'Load scenario', exact: true }).click()
  await consolePage.getByRole('button', { name: 'Start', exact: true }).click()
  await expect.poll(async () => (await getSession(request)).scenarioMode).toBe('RUNNING')
}

async function findPage(context: BrowserContext, path: string) {
  await expect.poll(() => context.pages().filter((page) => new URL(page.url()).pathname === path).length).toBeGreaterThan(0)

  return context.pages().find((page) => new URL(page.url()).pathname === path)!
}

test.beforeEach(async ({ context, request }) => {
  await ensureAccounts(request)
  await context.addInitScript((value) => window.localStorage.setItem('occ.auth.token.v1', value), trainerToken)
})

test.describe('OCC-08 monitor continuity', () => {
  test('Display on the only Line Map brings Alarms forward and the lesson keeps running', async ({ browser, page, request }) => {
    await freshExerciseWithTrainee(request)

    const trainee = await openTraineeMonitors(browser, request)
    const alarms = await findPage(trainee.context, '/screen/alarms')

    await findPage(trainee.context, '/screen/timetable')
    await startDoorFault(page, request)

    const owner = (await getSession(request)).sessionMeta.simulationOwner.sourceId as string

    // Beyond the 8 s start grace, when a lost Line Map pauses the lesson.
    await page.waitForTimeout(9000)
    await expect(page.locator('.tc-facts')).toContainText('3/3')

    const pagesBefore = trainee.context.pages().length

    await trainee.lineMap.getByRole('tab', { name: 'Alarms' }).click()
    await trainee.lineMap.getByRole('link', { name: 'Display alarms page' }).click()
    await trainee.lineMap.getByRole('button', { name: 'Open alarms' }).click()

    // The same Alarms window, not a new one, and the Line Map stays where it is.
    await page.waitForTimeout(3000)
    expect(trainee.context.pages().length).toBe(pagesBefore)
    expect(new URL(trainee.lineMap.url()).pathname).toBe('/screen/line-map')
    expect(new URL(alarms.url()).pathname).toBe('/screen/alarms')

    const after = await getSession(request)

    expect(after.scenarioMode).toBe('RUNNING')
    expect(after.runPause?.reason).toBeUndefined()
    expect(after.sessionMeta.simulationOwner.sourceId).toBe(owner)
    await expect(page.locator('.tc-facts')).toContainText('3/3')

    await trainee.context.close()
  })

  // A tab that was a monitor keeps its window name when it becomes the trainee
  // page (signed out and in, or navigated there). Open my monitors must still
  // open the monitors in tabs of their own and leave the trainee page in place.
  for (const when of ['on load', 'after load'] as const) {
    test(`Open my monitors never takes over a tab that was a monitor (name left ${when})`, async ({ browser, request }) => {
      await freshExerciseWithTrainee(request)

      const context = await newSignedInContext(browser, await signInToken(request, TRAINEE.username))
      const join = await context.newPage()

      await join.goto('/session/join')
      await join.evaluate(() => {
        window.name = 'occ-monitor-3-timetable'
      })

      if (when === 'on load') {
        // The name outlives the page: as the tab that was a monitor loads the trainee page.
        await join.reload()
        await expect.poll(() => join.evaluate(() => window.name)).toBe('')
      }

      await join.getByRole('button', { name: 'Open my monitors' }).click()

      const lineMap = await findPage(context, '/screen/line-map')

      await findPage(context, '/screen/alarms')
      await findPage(context, '/screen/timetable')
      await expect(lineMap.locator('.line-map-dom-root')).toBeVisible()
      await join.waitForTimeout(1000)
      expect(new URL(join.url()).pathname).toBe('/session/join')
      await expect(join.getByRole('button', { name: 'Bring monitors to front' })).toBeVisible()
      expect(context.pages().length).toBe(4)

      await context.close()
    })
  }

  test('a blocked pop-up says so and leaves the Line Map in place', async ({ browser, page, request }) => {
    await freshExerciseWithTrainee(request)

    const trainee = await openTraineeMonitors(browser, request, { blockPopups: true })

    await startDoorFault(page, request)
    await page.waitForTimeout(9000)
    await trainee.lineMap.getByRole('tab', { name: 'Alarms' }).click()
    await trainee.lineMap.getByRole('link', { name: 'Display alarms page' }).click()
    await expect(trainee.lineMap.getByRole('alert').filter({ hasText: POPUP_BLOCKED_TEXT })).toBeVisible()
    expect(new URL(trainee.lineMap.url()).pathname).toBe('/screen/line-map')
    expect((await getSession(request)).scenarioMode).toBe('RUNNING')
    await trainee.lineMap.screenshot({ path: 'test-results/occ08-popup-blocked.png' })

    await trainee.context.close()
  })

  test('closing the Line Map pauses at once and both sides say the same fix', async ({ browser, page, request }) => {
    await freshExerciseWithTrainee(request)

    const trainee = await openTraineeMonitors(browser, request)
    const alarms = await findPage(trainee.context, '/screen/alarms')

    await findPage(trainee.context, '/screen/timetable')
    await startDoorFault(page, request)
    await page.waitForTimeout(9000)
    await expect(page.locator('.tc-facts')).toContainText('3/3')

    const closedAt = Date.now()

    await trainee.lineMap.close()

    // Paused, and shown closed on the console well before a heartbeat could lapse.
    await expect.poll(async () => (await getSession(request)).runPause?.reason, { timeout: 10_000 }).toBe('LINE_MAP_LOST')
    await expect(page.locator('.tc-facts')).toContainText('2/3', { timeout: 10_000 })
    await expect(page.locator('.tc-facts')).toContainText('no Line Map')
    expect(Date.now() - closedAt).toBeLessThan(15_000)
    await expect(page.getByRole('alert').filter({ hasText: LINE_MAP_LOST_NOTE })).toBeVisible()
    await expect(trainee.join.getByText(LINE_MAP_LOST_TRAINEE_NOTE)).toBeVisible({ timeout: 10_000 })
    await expect(alarms.getByTestId('monitor-lock')).toContainText(LINE_MAP_LOST_TRAINEE_NOTE, { timeout: 10_000 })
    await page.screenshot({ fullPage: true, path: 'test-results/occ08-console-closed.png' })
    await trainee.join.screenshot({ fullPage: true, path: 'test-results/occ08-trainee-closed.png' })

    // Open my monitors brings the Line Map back; the trainer can resume.
    await trainee.join.getByRole('button', { name: 'Open my monitors' }).click()
    await expect.poll(async () => (await getSession(request)).sessionMeta.simulationOwner?.userRole, { timeout: 15_000 }).toBe('trainee')
    await expect(page.locator('.tc-facts')).toContainText('3/3', { timeout: 10_000 })
    await expect(alarms.getByTestId('monitor-lock')).toContainText('Paused. Waiting for your trainer to resume.', { timeout: 10_000 })

    await trainee.context.close()
  })
})

test.describe('OCC-20 connections', () => {
  for (const windows of [5, 6, 7]) {
    test(`Save notes finishes with ${windows} trainer windows open`, async ({ browser, request }) => {
      const code = await freshExerciseWithTrainee(request)
      const trainer = await newSignedInContext(browser, trainerToken)
      const consolePage = await trainer.newPage()

      await consolePage.goto('/ios/modules')
      await consolePage.getByRole('radio', { name: /Train Door Fault/ }).click()
      await consolePage.getByRole('button', { name: 'Load scenario', exact: true }).click()

      const report = await trainer.newPage()

      await report.goto(`/report?session=${encodeURIComponent(code)}`)

      // Line Map, Timetable, then Alarms windows up to the count.
      const monitors = ['/screen/line-map', '/screen/timetable', ...Array.from({ length: windows - 4 }, () => '/screen/alarms')]

      for (const path of monitors) {
        const monitor = await trainer.newPage()

        await monitor.goto(`${path}?session=${encodeURIComponent(code)}`)
        await expect(monitor.locator('.scada-dom-root--alarms, .line-map-dom-root, .scada-dom-root--timetable').first()).toBeVisible()
      }

      expect(trainer.pages().length).toBeGreaterThanOrEqual(windows)

      // One shared stream for the exercise in this profile, not one per window.
      const status = await (await request.get('/api/session/status', { headers: trainerHeaders() })).json() as { clients: number }

      expect(status.clients).toBeLessThanOrEqual(2)

      // Every window still follows the session live: Start shows on each.
      await consolePage.getByRole('button', { name: 'Start', exact: true }).click()
      await expect.poll(async () => (await getSession(request)).scenarioMode).toBe('RUNNING')
      await expect(consolePage.locator('.trainer-console-chip').first()).toHaveText('RUNNING')

      for (const monitor of trainer.pages().filter((item) => item.url().includes('/screen/'))) {
        await expect(monitor.getByRole('complementary', { name: 'Practice coach' })).toBeVisible()
      }

      await report.bringToFront()
      await report.getByLabel('Trainer notes').fill(`OCC-20 ${windows} windows`)

      const started = Date.now()

      await report.getByRole('button', { name: 'Save notes' }).click()
      // The run is going, so this is a draft (sign-off only after the run ends, R3).
      await expect(report.locator('.report-saved')).toContainText('Saved', { timeout: 5000 })
      await expect(report.getByTestId('notes-status')).toHaveText('Draft')
      expect(Date.now() - started).toBeLessThan(5000)

      await trainer.close()
    })
  }

  test('a failed report save keeps the notes and can be tried again', async ({ browser, request }) => {
    const code = await freshExerciseWithTrainee(request)
    const trainer = await newSignedInContext(browser, trainerToken)
    const consolePage = await trainer.newPage()

    await consolePage.goto('/ios/modules')
    await consolePage.getByRole('radio', { name: /Train Door Fault/ }).click()
    await consolePage.getByRole('button', { name: 'Load scenario', exact: true }).click()

    // Notes belong to a run: start it first (OCC-02).
    await consolePage.getByRole('button', { name: 'Start', exact: true }).click()
    await expect.poll(async () => (await getSession(request)).scenarioMode).toBe('RUNNING')

    const report = await trainer.newPage()

    await report.goto(`/report?session=${encodeURIComponent(code)}`)
    await report.route('**/api/reports', (route) => route.abort())
    await report.getByLabel('Trainer notes').fill('Kept after a failed save')
    await report.getByRole('button', { name: 'Save notes' }).click()
    await expect(report.getByRole('alert')).toContainText('Not saved')
    await expect(report.getByLabel('Trainer notes')).toHaveValue('Kept after a failed save')
    await report.screenshot({ fullPage: true, path: 'test-results/occ20-save-failed.png' })
    await report.unroute('**/api/reports')
    await report.getByRole('button', { name: 'Save notes' }).click()
    await expect(report.locator('.report-saved')).toContainText('Saved')
    await expect(report.getByTestId('notes-status')).toHaveText('Draft')
    await expect(report.getByLabel('Trainer notes')).toHaveValue('Kept after a failed save')

    await trainer.close()
  })
})
