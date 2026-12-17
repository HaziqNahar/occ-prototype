import { expect, test } from '@playwright/test'
import type { APIRequestContext, Page } from '@playwright/test'
import { postSessionCommand } from './support/sessionCommands'

// The standby overlay (Haziq, 17 Dec) on the trainee's three monitors: up
// before Start on all three, gone at Start with no reload and nothing moved,
// back on Pause; while it shows, keys and right-clicks do nothing.

const PASSWORD = 'e2e-password-1'
const TRAINER = { name: 'Test Trainer', username: 'e2e.trainer' }
const TRAINEE = { name: 'Aisyah', username: 'aisyah' }
let trainerToken = ''

const trainerHeaders = () => ({ authorization: `Bearer ${trainerToken}` })
const getSession = async (request: APIRequestContext) => (await (await request.get('/api/session', { headers: trainerHeaders() })).json()).session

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
}

async function traineeToken(request: APIRequestContext) {
  const response = await request.post('/api/auth/login', { data: { password: PASSWORD, username: TRAINEE.username } })

  return (await response.json() as { token: string }).token
}

async function trainerCommand(request: APIRequestContext, command: Record<string, unknown>) {
  const response = await postSessionCommand(request, { data: { command, sourceId: 'e2e-standby' }, headers: trainerHeaders() })

  return response.json() as Promise<{ accepted: boolean; reason?: string }>
}

const lock = (page: Page) => page.getByTestId('monitor-lock')
const pan = (page: Page) => page.locator('[style*="--line-map-pan"]').first().evaluate((element) => (element as HTMLElement).style.getPropertyValue('--line-map-pan'))

test.describe('Standby overlay', () => {
  test('shows before Start on all three monitors, leaves on Start without a reload, returns on Pause, and refuses keys and right-clicks', async ({ browser, page, request }) => {
    test.setTimeout(150_000)
    await ensureAccounts(request)
    await page.addInitScript((value) => window.localStorage.setItem('occ.auth.token.v1', value), trainerToken)
    expect((await request.post('/api/session/runtime', { data: { sourceId: 'e2e-standby' }, headers: trainerHeaders() })).ok()).toBeTruthy()

    const token = await traineeToken(request)
    const code = (await getSession(request)).sessionMeta.code

    expect((await request.post('/api/class/join', { data: { code }, headers: { authorization: `Bearer ${token}` } })).ok()).toBeTruthy()

    // The trainee's three monitors, in their own browser profile.
    const context = await browser.newContext({ viewport: { height: 768, width: 1366 } })

    await context.addInitScript((value) => window.localStorage.setItem('occ.auth.token.v1', value), token)

    const alarms = await context.newPage()
    const lineMap = await context.newPage()
    const timetable = await context.newPage()
    const monitors = [alarms, lineMap, timetable]

    await alarms.goto('/screen/alarms')
    await lineMap.goto('/screen/line-map')
    await timetable.goto('/screen/timetable')
    await expect(lineMap.locator('.line-map-dom-root')).toBeVisible()
    await expect.poll(async () => (await getSession(request)).sessionMeta.simulationOwner?.userRole, { timeout: 20_000 }).toBe('trainee')

    // No lesson loaded.
    for (const monitor of monitors) {
      await expect(lock(monitor)).toHaveAttribute('data-state', 'NO_LESSON')
      await expect(lock(monitor)).toContainText('Waiting for your trainer to select a lesson')
    }

    // Loaded, not started: Standby on 01 and 03; the lesson on the Line Map.
    expect((await trainerCommand(request, { duration: '07:00', incident: 'AM peak', kind: 'TRAIN_WITHDRAWAL', timetableName: (await getSession(request)).timetableName, trainingMode: 'PRACTICE', type: 'LOAD_SCENARIO' })).accepted).toBe(true)

    for (const monitor of [alarms, timetable]) {
      await expect(lock(monitor)).toHaveAttribute('data-state', 'READY')
      await expect(lock(monitor)).toHaveText('StandbyWaiting for your trainer to start')
    }

    await expect(lock(lineMap)).toHaveAttribute('data-state', 'READY')
    await expect(lock(lineMap)).toContainText('Train withdrawal')
    await expect(lock(lineMap)).toContainText('AM peak · Practice')
    await expect(lock(lineMap)).toContainText('Waiting for your trainer to start')
    await expect(lock(lineMap)).toContainText('All 3 monitors connected', { timeout: 20_000 })

    // No coach while it shows.
    for (const monitor of monitors) {
      await expect(monitor.getByTestId('training-coach')).toHaveCount(0)
    }

    // Keys and right-clicks do nothing under it: no pan, no signal menu, no train window.
    const panBefore = await pan(lineMap)

    await lineMap.keyboard.press('ArrowRight')
    await lineMap.keyboard.press('End')
    expect(await pan(lineMap)).toBe(panBefore)

    const lamp = lineMap.getByRole('button', { name: 'Open signal menu for signal S655', exact: true }).locator('.line-map-signal-lamp')
    const lampBox = (await lamp.boundingBox())!

    await lineMap.mouse.click(lampBox.x + lampBox.width / 2, lampBox.y + lampBox.height / 2, { button: 'right' })
    await expect(lineMap.getByRole('button', { name: 'Define Route', exact: true })).toHaveCount(0)

    const hotspot = lineMap.locator('[data-testid^="train-hotspot-"]').first()
    const hotspotId = (await hotspot.getAttribute('data-testid'))!
    const before = (await hotspot.boundingBox())!

    await lineMap.mouse.dblclick(before.x + before.width / 2, before.y + before.height / 2)
    await expect(lineMap.locator('.train-inspector-window')).toHaveCount(0)
    expect((await getSession(request)).scenarioMode).toBe('READY')

    // Start from the trainer's console: the overlays leave all three, no reload.
    for (const monitor of monitors) {
      await monitor.evaluate(() => { (window as { standbyMark?: number }).standbyMark = 1 })
    }

    await page.goto('/ios/modules')
    await page.getByRole('button', { name: 'Start', exact: true }).click()

    for (const monitor of monitors) {
      await expect(lock(monitor)).toHaveCount(0)
      expect(await monitor.evaluate(() => (window as { standbyMark?: number }).standbyMark)).toBe(1)
    }

    // The train is where it was (the clock has only just started).
    const after = (await lineMap.locator(`[data-testid="${hotspotId}"]`).boundingBox())!

    expect(Math.abs(after.x - before.x)).toBeLessThan(40)
    expect(Math.abs(after.y - before.y)).toBeLessThan(2)
    // And input works again: the same right-click opens the signal menu.
    await lineMap.mouse.click(lampBox.x + lampBox.width / 2, lampBox.y + lampBox.height / 2, { button: 'right' })
    await expect(lineMap.getByRole('button', { name: 'Define Route', exact: true })).toBeVisible()

    // Pause: back on all three, with the reason; keys still do nothing.
    expect((await trainerCommand(request, { state: 'PAUSE', type: 'SET_SCENARIO_STATE' })).accepted).toBe(true)

    for (const monitor of monitors) {
      await expect(lock(monitor)).toHaveAttribute('data-state', 'PAUSED')
      await expect(lock(monitor)).toContainText('Lesson paused')
      await expect(lock(monitor)).toContainText('Paused by your trainer')
    }

    const panPaused = await pan(lineMap)

    await lineMap.keyboard.press('Home')
    expect(await pan(lineMap)).toBe(panPaused)
    await alarms.mouse.click(683, 400, { button: 'right' })
    expect((await getSession(request)).scenarioMode).toBe('PAUSED')
    await context.close()
  })

  // Haziq, 17 Dec: the regulation graph is gone from Monitor 03; the table
  // moves up; the trip buttons and the rows stay.
  test('Timetable: no regulation graph, the table at the top, the trip buttons unchanged', async ({ page, request }) => {
    await ensureAccounts(request)
    await page.addInitScript((value) => window.localStorage.setItem('occ.auth.token.v1', value), trainerToken)
    await page.goto('/screen/timetable')

    const root = page.locator('.scada-dom-root--timetable')

    await expect(root).toBeVisible()
    await expect(page.locator('.timetable-regulation-graph')).toHaveCount(0)
    await expect(page.getByLabel('Train regulation graph')).toHaveCount(0)
    await expect(root).not.toContainText('REFERENCE ONLY')
    await expect(root).not.toContainText('SOUTH BOUND DIRECTION')

    // The title strip is the first thing in the window.
    const rootBox = (await root.boundingBox())!
    const stripBox = (await page.locator('.timetable-dom-title-strip').boundingBox())!

    await expect(page.locator('.timetable-dom-title-strip')).toHaveText('Traffic current time table')
    expect(Math.abs(stripBox.y - rootBox.y)).toBeLessThan(2)

    // The rows and the six trip buttons, under the table.
    await expect(page.locator('[data-testid^="timetable-row-"]').first()).toBeVisible()

    const tableBox = (await page.locator('.timetable-dom-table').boundingBox())!
    const actions = page.locator('.timetable-dom-actions')

    for (const name of ['Service cancellation', 'Service restoration', 'Shift trips', 'Trip interruption', 'Trip modification', 'Creation of additional trips']) {
      await expect(actions.getByRole('button', { name, exact: true })).toBeVisible()
    }

    expect((await actions.boundingBox())!.y).toBeGreaterThanOrEqual(tableBox.y + tableBox.height)
  })
})
