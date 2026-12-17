import { expect, test } from '@playwright/test'
import type { APIRequestContext, Browser, Locator, Page } from '@playwright/test'
import { postSessionCommand } from './support/sessionCommands'

// Command truth through the real dialogs (OCC-03, 04, 05, 06, 07, 12, 13):
// a dialog says "Command successful" only after the server accepted the
// command; a refusal keeps the last confirmed state and shows the reason.
// Tests that send commands straight to the server cannot catch a dialog's
// false success, so these click through the trainee's own Line Map.

const PASSWORD = 'e2e-password-1'
const TRAINER = { name: 'Test Trainer', username: 'e2e.trainer' }
const TRAINEE = { name: 'Aisyah', username: 'aisyah' }
let trainerToken = ''

const trainerHeaders = () => ({ authorization: `Bearer ${trainerToken}` })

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

async function traineeToken(request: APIRequestContext) {
  const response = await request.post('/api/auth/login', { data: { password: PASSWORD, username: TRAINEE.username } })

  return (await response.json() as { token: string }).token
}

const getSession = async (request: APIRequestContext) => (await (await request.get('/api/session', { headers: trainerHeaders() })).json()).session
const trainerCommand = async (request: APIRequestContext, command: Record<string, unknown>) => (
  (await postSessionCommand(request, { data: { command, sourceId: 'e2e' }, headers: trainerHeaders() })).json()
) as Promise<{ accepted: boolean; reason: string | null }>
const actionsOfType = async (request: APIRequestContext, type: string) => {
  const listed = await (await request.get('/api/session/actions', { headers: trainerHeaders() })).json() as { actions: Array<{ action_type: string }> }

  return listed.actions.filter((action) => action.action_type === type).length
}

async function freshExercise(request: APIRequestContext) {
  await ensureAccounts(request)
  expect((await request.post('/api/session/runtime', { data: { sourceId: 'e2e' }, headers: trainerHeaders() })).ok()).toBeTruthy()

  const code = (await getSession(request)).sessionMeta.code

  expect((await request.post('/api/class/join', { data: { code }, headers: { authorization: `Bearer ${await traineeToken(request)}` } })).ok()).toBeTruthy()
}

async function loadLesson(request: APIRequestContext, kind: 'TRAIN_LAUNCH' | 'TRAIN_WITHDRAWAL', trainingMode: 'PRACTICE' | 'ASSESSMENT' = 'PRACTICE') {
  const current = await getSession(request)
  const loaded = await trainerCommand(request, { duration: '10:00', incident: 'AM peak', kind, timetableName: current.timetableName, trainingMode, type: 'LOAD_SCENARIO' })

  expect(loaded.accepted, loaded.reason ?? '').toBe(true)
}

async function start(request: APIRequestContext) {
  expect((await trainerCommand(request, { type: 'START_SCENARIO' })).accepted).toBe(true)
}

// The trainee's Line Map in its own browser profile.
async function openTraineeLineMap(browser: Browser, request: APIRequestContext, viewport = { height: 720, width: 1280 }) {
  const context = await browser.newContext({ viewport })
  const token = await traineeToken(request)

  await context.addInitScript((value) => window.localStorage.setItem('occ.auth.token.v1', value), token)

  const page = await context.newPage()

  await page.goto('/screen/line-map')
  await expect(page.locator('.line-map-dom-root')).toBeVisible()
  await expect.poll(async () => (await getSession(request)).sessionMeta.simulationOwner?.userRole, { timeout: 20_000 }).toBe('trainee')

  return { context, page }
}

async function openInspector(page: Page, trainId: string) {
  const hotspot = page.locator(`[data-testid^="train-hotspot-${trainId}-"]`)

  await expect(hotspot).toHaveCount(1, { timeout: 30_000 })
  await hotspot.dblclick()

  const inspector = page.locator('.train-inspector-window')

  await expect(inspector).toBeVisible()

  return inspector
}

const commandRow = (inspector: Locator, label: string) => inspector.locator('.train-inspector-command-row', { has: inspector.page().getByText(label, { exact: true }) })

// What the hit test finds at the middle of a control: the control itself when nothing covers it.
async function isUncovered(page: Page, control: Locator) {
  const box = await control.boundingBox()

  if (!box) {
    return false
  }

  return control.evaluate((element, point) => {
    const hit = document.elementFromPoint(point.x, point.y)

    // A signal's lamp sits under its own hit area: either is the signal.
    const owner = element.closest('[data-signal-id]') ?? element

    return hit === element || element.contains(hit) || owner.contains(hit)
  }, { x: box.x + box.width / 2, y: box.y + box.height / 2 })
}

test.describe('Command truth', () => {
  test('OCC-03, 12: a refused ITAMA command says why and never "Command successful"; unsupported commands are disabled', async ({ browser, request }) => {
    test.setTimeout(120_000)
    await freshExercise(request)

    const trainee = await openTraineeLineMap(browser, request)

    await loadLesson(request, 'TRAIN_WITHDRAWAL')
    await start(request)

    // Another train than the lesson's 336.
    const other = trainee.page.locator('[data-testid^="train-hotspot-"]:not([data-testid^="train-hotspot-336-"])').first()

    await expect(other).toBeVisible({ timeout: 30_000 })
    const otherId = (await other.getAttribute('data-testid'))!.split('-')[2]
    const inspector = await openInspector(trainee.page, otherId)

    await inspector.getByRole('button', { name: 'Control', exact: true }).click()

    // The ITAMA preparation this train offers (granted: Not Authorised; else Authorised).
    const before = (await getSession(request)).trains.find((train: { id: string }) => train.id === otherId)
    const granted = before.itamaStatus === 'GRANTED' || before.itamaGranted === true
    const preparation = commandRow(inspector, granted ? 'ITAMA AM/CM Not Authorised Preparation' : 'ITAMA AM/CM Authorised Preparation')
    const confirmation = commandRow(inspector, granted ? 'ITAMA AM/CM Not Authorised Confirmation' : 'ITAMA AM/CM Authorised Confirmation')

    await preparation.getByRole('button', { name: 'OK' }).click()
    await trainee.page.locator('.train-command-confirmation').getByRole('button', { name: 'Confirm' }).click()

    const status = inspector.locator('.train-inspector-status-field')

    await expect(status).toContainText('Command rejected')
    await expect(status).toContainText('Use 336')
    await expect(status).not.toContainText('Command successful')
    // The last confirmed state stays: no confirmation step offered, nothing saved.
    await expect(confirmation.getByRole('button', { name: 'OK' })).toBeDisabled()
    await expect(preparation.getByRole('button', { name: 'OK' })).toBeEnabled()

    const after = (await getSession(request)).trains.find((train: { id: string }) => train.id === otherId)

    expect(Boolean(after.itamaNotAuthorisedPreparationConfirmed || after.itamaAuthorisedPreparationConfirmed)).toBe(false)

    // OCC-12: commands the simulator does not run are disabled, with the reason.
    for (const label of ['Trainborne ATC Reset Request', 'Trainborne ATC Changeover Request', 'Reset Propulsion Equipment Isolation', 'Reset of 2 Pantographs (General Auto Drop)', 'Reset of 1 Pantograph (Partial Auto Drop)']) {
      await expect(commandRow(inspector, label).getByRole('button', { name: 'OK' })).toBeDisabled()
      await expect(commandRow(inspector, label)).toHaveAttribute('title', 'Not available in this simulator.')
    }

    for (const [button, dialog, reason] of [
      ['Skip Stop', '.skip-stop-dialog', 'Skip Stop is not available in this simulator.'],
      ['Change of Ends Request', '.change-ends-dialog', 'Change of Ends is not available in this simulator.'],
    ] as const) {
      await inspector.getByRole('button', { name: button, exact: true }).click()
      await expect(trainee.page.locator(dialog).locator('output')).toHaveText(reason)
      await expect(trainee.page.locator(dialog).getByRole('button', { name: 'Apply' })).toBeDisabled()
      await trainee.page.locator(dialog).getByRole('button', { name: 'Close' }).click()
    }

    await expect(status).not.toContainText('Command successful')
    await trainee.context.close()
  })

  test('OCC-04, 05: a blank Departure Time stays open and sends nothing; Hold applies through the server and Release is unavailable', async ({ browser, request }) => {
    test.setTimeout(120_000)
    await freshExercise(request)

    const trainee = await openTraineeLineMap(browser, request)

    await loadLesson(request, 'TRAIN_WITHDRAWAL')
    await start(request)

    const inspector = await openInspector(trainee.page, '336')
    const page = trainee.page

    await inspector.getByRole('button', { name: 'Control', exact: true }).click()
    await inspector.getByRole('button', { name: 'Departure Time', exact: true }).click()

    const timeDialog = page.locator('.arrival-time-dialog')

    await timeDialog.getByRole('button', { name: 'Apply', exact: true }).click()
    await page.locator('.arrival-time-command-confirmation').getByRole('button', { name: 'Confirm' }).click()
    await expect(timeDialog.locator('.arrival-time-dialog__fieldset--status output')).toContainText('Set the Arrival Time first, or choose a station and platform.')
    await expect(timeDialog).toBeVisible()
    await expect(inspector.locator('.train-inspector-status-field')).not.toContainText('Command successful')
    expect(await actionsOfType(request, 'TRAIN_DEPARTURE')).toBe(0)
    await timeDialog.getByRole('button', { name: 'Close', exact: true }).click()

    // Hold: Request goes to the server; HOLD shows only once it is accepted.
    await inspector.getByRole('button', { name: 'Train Hold', exact: true }).click()

    const holdDialog = page.locator('.train-hold-dialog')

    await expect(holdDialog.getByRole('radio').nth(1)).toBeDisabled()
    await expect(holdDialog.locator('output')).toHaveText('Hold release is not available in this simulator.')
    await holdDialog.getByRole('button', { name: 'Apply', exact: true }).click()
    await expect(holdDialog).toHaveCount(0)
    await expect(inspector.locator('.train-inspector-status-field')).toContainText('Train hold request\nCommand successful')
    await expect.poll(async () => (await getSession(request)).trains.find((train: { id: string }) => train.id === '336').status).toBe('HOLD')
    expect(await actionsOfType(request, 'TRAIN_HOLD')).toBe(1)
    await trainee.context.close()
  })

  test('OCC-13: a call before Start cannot be made; a refused call keeps the remarks and is not Logged', async ({ browser, request }) => {
    test.setTimeout(120_000)
    await freshExercise(request)

    const trainee = await openTraineeLineMap(browser, request)
    const page = trainee.page
    const teleph = page.getByLabel('Call controls').getByRole('button', { name: /^Teleph\. \d+$/ })
    const dialog = page.getByRole('dialog', { name: 'OCC communications' })

    await loadLesson(request, 'TRAIN_WITHDRAWAL')

    // Before Start the standby overlay takes the click (Haziq, 17 Dec): no call window opens.
    await expect(page.getByTestId('monitor-lock')).toHaveAttribute('data-state', 'READY')
    await teleph.click({ force: true })
    await expect(dialog).toHaveCount(0)

    await start(request)
    await expect(page.getByTestId('monitor-lock')).toHaveCount(0)
    await teleph.click()
    await expect(dialog.getByRole('button', { name: 'Send' })).toBeEnabled()
    await dialog.getByPlaceholder('Optional').fill('Keep this note')

    // The server refuses this one (as a paused run would): the remarks stay, nothing is Logged.
    const sentRunIds: string[] = []

    await page.route('**/api/session/commands', async (route) => {
      const body = route.request().postDataJSON() as { command: { type: string }; runId?: string }

      if (body.command.type !== 'LOG_CALL') {
        await route.continue()
        return
      }

      sentRunIds.push(body.runId ?? '')

      const snapshot = await (await request.get('/api/session', { headers: trainerHeaders() })).json() as { sessionId: string; version: number }

      await route.fulfill({ json: { accepted: false, ok: true, reason: 'Paused by your trainer.', sessionId: snapshot.sessionId, update: null, version: snapshot.version } })
    })
    await dialog.getByRole('button', { name: 'Send' }).click()
    await expect(dialog.locator('output')).toHaveText('Paused by your trainer.\nCommand rejected')
    await expect(dialog.getByPlaceholder('Optional')).toHaveValue('Keep this note')
    await page.unroute('**/api/session/commands')

    // OCC-06: each command names the run it was meant for (session id # Start time).
    const running = await (await request.get('/api/session', { headers: trainerHeaders() })).json() as { session: { sessionMeta: { code: string; createdAt: string; startedAt: string } } }

    expect(sentRunIds).toEqual([`${running.session.sessionMeta.code}-${running.session.sessionMeta.createdAt}#${running.session.sessionMeta.startedAt}`])

    // Accepted: Logged, and the remarks clear.
    await dialog.getByRole('button', { name: 'Send' }).click()
    await expect(dialog.locator('output')).toHaveText(/^Logged: /)
    await expect(dialog.getByPlaceholder('Optional')).toHaveValue('')
    expect(await actionsOfType(request, 'LOG_CALL')).toBe(1)
    await trainee.context.close()
  })

  test('OCC-06: the last lesson\'s train window and dialog close when the next lesson loads; Pause keeps them', async ({ browser, request }) => {
    test.setTimeout(120_000)
    await freshExercise(request)

    const trainee = await openTraineeLineMap(browser, request)
    const page = trainee.page

    await loadLesson(request, 'TRAIN_WITHDRAWAL')
    await start(request)

    const inspector = await openInspector(page, '336')

    await inspector.getByRole('button', { name: 'Control', exact: true }).click()
    await inspector.getByRole('button', { name: 'Skip Stop', exact: true }).click()
    await expect(page.locator('.skip-stop-dialog')).toBeVisible()

    // Pause keeps the windows.
    expect((await trainerCommand(request, { state: 'PAUSE', type: 'SET_SCENARIO_STATE' })).accepted).toBe(true)
    await expect(page.locator('[data-testid="monitor-lock"]')).toBeVisible()
    await expect(inspector).toBeVisible()
    await expect(page.locator('.skip-stop-dialog')).toBeVisible()
    expect((await trainerCommand(request, { state: 'RESUME', type: 'SET_SCENARIO_STATE' })).accepted).toBe(true)
    await expect(page.locator('[data-testid="monitor-lock"]')).toHaveCount(0)

    // The trainer ends it and loads Launch: the 336 windows go, and stay gone after Start.
    expect((await trainerCommand(request, { type: 'RESET_SCENARIO' })).accepted).toBe(true)
    await loadLesson(request, 'TRAIN_LAUNCH')
    await expect(page.locator('.train-inspector-window')).toHaveCount(0)
    await expect(page.locator('.skip-stop-dialog')).toHaveCount(0)
    await start(request)
    await page.waitForTimeout(1500)
    await expect(page.locator('.train-inspector-window')).toHaveCount(0)
    await expect(page.locator('.arrival-time-dialog')).toHaveCount(0)
    await trainee.context.close()
  })

  for (const viewport of [{ height: 720, width: 1280 }, { height: 1080, width: 1920 }]) {
    test(`OCC-07: Define Route opens above the train window at ${viewport.width} x ${viewport.height}, with its commands reachable`, async ({ browser, request }) => {
      test.setTimeout(150_000)
      await freshExercise(request)

      const trainee = await openTraineeLineMap(browser, request, viewport)
      const page = trainee.page

      await loadLesson(request, 'TRAIN_WITHDRAWAL')
      await start(request)
      // The coach open, as a trainee has it.
      const coachHead = page.locator('.training-coach-head')

      if (await coachHead.getAttribute('aria-expanded') !== 'true') {
        await coachHead.focus()
        await page.keyboard.press('Enter')
      }

      await expect(coachHead).toHaveAttribute('aria-expanded', 'true')

      const inspector = await openInspector(page, '336')

      let overlapped = 0

      for (const signal of ['S1104', 'S608', 'S655']) {
        // The lamp: the signal's own target (S608's hit area past the lamp does not open the menu; see report).
        const marker = page.getByRole('button', { name: `Open signal menu for signal ${signal}`, exact: true }).locator('.line-map-signal-lamp')

        // Bring the signal into view: the map pans by section.
        const mapView = page.locator('.line-map-body-viewport')
        const inView = async () => {
          const [view, box] = [await mapView.boundingBox(), await marker.boundingBox()]

          return Boolean(view && box && box.x >= view.x && box.x + box.width <= view.x + view.width)
        }

        for (const key of ['End', 'ArrowLeft', 'ArrowLeft', 'ArrowLeft', 'ArrowLeft', 'ArrowLeft']) {
          if (await inView()) {
            break
          }

          await page.keyboard.press(key)
          // The map pans smoothly: let it settle before measuring.
          await page.waitForTimeout(600)
        }

        expect(await inView(), `${signal} in view`).toBe(true)

        // The train window may cover the signal: drag it aside, as an operator would
        // (a drag moves the window less than the mouse on a scaled monitor, so a few tries).
        for (let attempt = 0; attempt < 4 && !(await isUncovered(page, marker)); attempt += 1) {
          const [title, lamp, view] = [(await inspector.locator('.train-inspector-titlebar').boundingBox())!, (await marker.boundingBox())!, (await mapView.boundingBox())!]
          const toRight = lamp.x + lamp.width + 24
          const dx = toRight + title.width <= view.x + view.width ? toRight - title.x : (lamp.x - 24 - title.width) - title.x

          await page.mouse.move(title.x + 40, title.y + title.height / 2)
          await page.mouse.down()
          await page.mouse.move(title.x + 40 + dx, title.y + title.height / 2, { steps: 5 })
          await page.mouse.up()
        }

        expect(await isUncovered(page, marker), `${signal} uncovered`).toBe(true)
        await marker.click({ button: 'right' })
        await page.getByRole('button', { name: 'Define Route', exact: true }).click()

        const window = page.locator('.sig-route-window')

        await expect(window).toBeVisible()
        await expect(window).toContainText(`{Signal ${signal}}`)
        // The new window is on top and has focus.
        expect(await window.evaluate((element) => element.closest('.monitor-window-frame')?.contains(document.activeElement) ?? false)).toBe(true)

        const [routeBox, inspectorBox] = [await window.boundingBox(), await inspector.boundingBox()]

        if (routeBox && inspectorBox && routeBox.x < inspectorBox.x + inspectorBox.width && inspectorBox.x < routeBox.x + routeBox.width
          && routeBox.y < inspectorBox.y + inspectorBox.height && inspectorBox.y < routeBox.y + routeBox.height) {
          overlapped += 1
        }

        await window.locator('.sig-route-row').first().click()

        for (const name of ['Unset', 'Set', 'Unfleet', 'Fleet']) {
          expect(await isUncovered(page, window.getByRole('button', { name, exact: true })), `${signal} ${name}`).toBe(true)
        }

        await page.screenshot({ path: `test-results/occ-07-${signal}-${viewport.width}.png` })
        await window.getByRole('button', { name: 'Close', exact: true }).click()

        // Clicking the train window brings it back to the top.
        await inspector.locator('.train-inspector-titlebar').click()
        expect(await inspector.evaluate((element) => element.closest('.monitor-window-frame')?.getAttribute('data-window'))).toBe('inspector')
        expect(await isUncovered(page, inspector.locator('.train-inspector-titlebar'))).toBe(true)
      }

      // At least once Define Route opened over the train window (the OCC-07 case), and won.
      expect(overlapped).toBeGreaterThan(0)
      await trainee.context.close()
    })
  }
})
