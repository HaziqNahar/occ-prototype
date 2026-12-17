import { expect, test } from '@playwright/test'
import type { APIRequestContext, Browser, BrowserContext, Page, Route } from '@playwright/test'
import { postSessionCommand } from './support/sessionCommands'

// Command delivery through the real dialogs and windows (OCC-06, R1, R2, R5,
// R6). A command with no answer in 15 s says "Not confirmed yet", never
// "Command rejected", and cannot be applied twice; the window asks the server
// what became of it and shows that: accepted, the server's refusal, or never
// received ("Nothing was changed"). A window's action meant for a lesson that
// has since been replaced changes nothing.

const PASSWORD = 'e2e-password-1'
const TRAINER = { name: 'Test Trainer', username: 'e2e.trainer' }
const TRAINEE = { name: 'Aisyah', username: 'aisyah' }
const HOLD_STATUS = 'Train hold request'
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
}

async function traineeToken(request: APIRequestContext) {
  return (await (await request.post('/api/auth/login', { data: { password: PASSWORD, username: TRAINEE.username } })).json() as { token: string }).token
}

const getSession = async (request: APIRequestContext) => (await (await request.get('/api/session', { headers: trainerHeaders() })).json()).session
const trainerCommand = async (request: APIRequestContext, command: Record<string, unknown>) => (
  (await postSessionCommand(request, { data: { command, sourceId: 'e2e' }, headers: trainerHeaders() })).json()
) as Promise<{ accepted: boolean; reason: string | null }>
const holdActions = async (request: APIRequestContext) => {
  const listed = await (await request.get('/api/session/actions', { headers: trainerHeaders() })).json() as { actions: Array<{ accepted: number | null; action_type: string }> }

  return listed.actions.filter((action) => action.action_type === 'TRAIN_HOLD').map((action) => action.accepted)
}
const trainStatus = async (request: APIRequestContext, id: string) => (await getSession(request)).trains.find((train: { id: string }) => train.id === id)?.status

async function freshExercise(request: APIRequestContext) {
  await ensureAccounts(request)
  expect((await request.post('/api/session/runtime', { data: { sourceId: 'e2e' }, headers: trainerHeaders() })).ok()).toBeTruthy()

  const code = (await getSession(request)).sessionMeta.code

  expect((await request.post('/api/class/join', { data: { code }, headers: { authorization: `Bearer ${await traineeToken(request)}` } })).ok()).toBeTruthy()
}

async function loadLesson(request: APIRequestContext, kind: 'TRAIN_LAUNCH' | 'TRAIN_WITHDRAWAL') {
  const current = await getSession(request)
  const loaded = await trainerCommand(request, { duration: '15:00', incident: 'AM peak', kind, timetableName: current.timetableName, trainingMode: 'PRACTICE', type: 'LOAD_SCENARIO' })

  expect(loaded.accepted, loaded.reason ?? '').toBe(true)
}

async function start(request: APIRequestContext) {
  expect((await trainerCommand(request, { type: 'START_SCENARIO' })).accepted).toBe(true)
}

async function openWindow(browser: Browser, token: string, path: string) {
  const context = await browser.newContext({ viewport: { height: 720, width: 1280 } })

  await context.addInitScript((value) => window.localStorage.setItem('occ.auth.token.v1', value), token)

  const page = await context.newPage()

  await page.goto(path)

  return { context, page }
}

// The trainee's Line Map, running the traffic, with Withdrawal started and
// 336's Train Hold dialog open.
async function openHoldDialog(browser: Browser, request: APIRequestContext) {
  await freshExercise(request)

  const trainee = await openWindow(browser, await traineeToken(request), '/screen/line-map')
  const page = trainee.page

  await expect(page.locator('.line-map-dom-root')).toBeVisible()
  await expect.poll(async () => (await getSession(request)).sessionMeta.simulationOwner?.userRole, { timeout: 20_000 }).toBe('trainee')
  await loadLesson(request, 'TRAIN_WITHDRAWAL')
  await start(request)

  const hotspot = page.locator('[data-testid^="train-hotspot-336-"]')

  await expect(hotspot).toHaveCount(1, { timeout: 30_000 })
  await hotspot.dblclick()

  const inspector = page.locator('.train-inspector-window')

  await expect(inspector).toBeVisible()
  await inspector.getByRole('button', { name: 'Control', exact: true }).click()
  await inspector.getByRole('button', { name: 'Train Hold', exact: true }).click()

  const dialog = page.locator('.train-hold-dialog')

  await expect(dialog).toBeVisible()

  return { ...trainee, dialog, inspector }
}

const isHold = (route: Route) => (route.request().postDataJSON() as { command?: { type?: string } } | null)?.command?.type === 'TRAIN_HOLD'

function gate() {
  let open!: () => void
  const opened = new Promise<void>((resolve) => {
    open = resolve
  })

  return { open, opened }
}

async function shoot(page: Page, name: string) {
  await page.screenshot({ path: `test-results/w9a-${name}.png` })
}

test.describe('Command delivery', () => {
  test('R5: late acceptance: no answer in 15 s says "Not confirmed yet" with Apply disabled, then the server\'s acceptance; one Hold', async ({ browser, request }) => {
    test.setTimeout(150_000)

    const { context, dialog, inspector, page } = await openHoldDialog(browser, request)
    const reply = gate()
    const settleOpen = gate()
    let holds = 0

    // The Hold reaches the server; its answer is held back. Asking what became
    // of it fails until the link is "back".
    await page.route('**/api/session/commands', async (route) => {
      if (!isHold(route)) {
        await route.continue()
        return
      }

      holds += 1

      const response = await route.fetch()

      await reply.opened
      await route.fulfill({ response }).catch(() => undefined)
    })
    let linkBack = false

    void settleOpen.opened.then(() => {
      linkBack = true
    })
    await page.route('**/api/session/commands/settle', async (route) => {
      await (linkBack ? route.continue() : route.abort())
    })

    await dialog.getByRole('button', { name: 'Apply', exact: true }).click()
    await expect(dialog.locator('output')).toHaveText(`${HOLD_STATUS}\nPending`)
    await expect.poll(async () => trainStatus(request, '336')).toBe('HOLD')
    await expect(dialog.locator('output')).toHaveText(`${HOLD_STATUS}\nNot confirmed yet`, { timeout: 20_000 })
    await expect(dialog.getByRole('button', { name: 'Apply', exact: true })).toBeDisabled()
    await expect(page.locator('body')).not.toContainText('Command rejected')
    await shoot(page, 'not-confirmed')

    // The link is back: the server says it was accepted.
    settleOpen.open()
    await expect(dialog).toHaveCount(0, { timeout: 10_000 })
    await expect(inspector.locator('.train-inspector-status-field')).toContainText(`${HOLD_STATUS}\nCommand successful`)
    await shoot(page, 'late-acceptance')

    // The held reply arrives late: nothing more happens.
    reply.open()
    await page.waitForTimeout(500)
    expect(holds).toBe(1)
    expect(await holdActions(request)).toEqual([1])
    await context.close()
  })

  test('R5: late refusal: the server refused it and the answer was late: shown as the server\'s refusal, nothing changed', async ({ browser, request }) => {
    test.setTimeout(150_000)

    const { context, dialog, page } = await openHoldDialog(browser, request)
    const reply = gate()

    // The trainer pauses just before the Hold arrives: the server refuses it;
    // the refusal reaches the window only after 15 s.
    await page.route('**/api/session/commands', async (route) => {
      if (!isHold(route)) {
        await route.continue()
        return
      }

      expect((await trainerCommand(request, { state: 'PAUSE', type: 'SET_SCENARIO_STATE' })).accepted).toBe(true)

      const response = await route.fetch()

      await reply.opened
      await route.fulfill({ response }).catch(() => undefined)
    })

    await dialog.getByRole('button', { name: 'Apply', exact: true }).click()
    await expect(dialog.locator('output')).toHaveText(/\nCommand rejected$/, { timeout: 25_000 })
    await expect(dialog.locator('output')).toContainText('Paused')
    await shoot(page, 'late-refusal')
    expect(await trainStatus(request, '336')).not.toBe('HOLD')
    expect(await holdActions(request)).toEqual([0])
    reply.open()
    await context.close()
  })

  test('R5, R6: never received: "Nothing was changed"; the late copy is refused; Apply again holds once', async ({ browser, request }) => {
    test.setTimeout(150_000)

    const { context, dialog, inspector, page } = await openHoldDialog(browser, request)
    const release = gate()
    let held = true

    // The Hold is stuck on its way and reaches the server only after 15 s.
    await page.route('**/api/session/commands', async (route) => {
      if (isHold(route) && held) {
        held = false
        await release.opened
      }

      await route.continue().catch(() => undefined)
    })

    const late = page.waitForResponse((response) => response.url().endsWith('/api/session/commands') && isHoldRequest(response.request().postDataJSON()), { timeout: 40_000 })

    await dialog.getByRole('button', { name: 'Apply', exact: true }).click()
    await expect(dialog.locator('output')).toHaveText(`${HOLD_STATUS}\nNo answer in time. Nothing was changed.`, { timeout: 25_000 })
    await expect(dialog.getByRole('button', { name: 'Apply', exact: true })).toBeEnabled()
    await expect(page.locator('body')).not.toContainText('Command rejected')
    await shoot(page, 'not-received')

    release.open()

    const lateAnswer = await (await late).json() as { accepted: boolean; duplicate?: boolean; error?: string }

    expect([lateAnswer.accepted, lateAnswer.duplicate, lateAnswer.error]).toEqual([false, true, 'not_received'])
    expect(await trainStatus(request, '336')).not.toBe('HOLD')
    expect(await holdActions(request)).toEqual([])

    // Applied again: one Hold.
    await dialog.getByRole('button', { name: 'Apply', exact: true }).click()
    await expect(dialog).toHaveCount(0)
    await expect(inspector.locator('.train-inspector-status-field')).toContainText(`${HOLD_STATUS}\nCommand successful`)
    expect(await holdActions(request)).toEqual([1])
    await context.close()
  })

  test('OCC-06: two trainer windows: a Start held in one while the other loads Launch is refused; Launch stays Ready', async ({ browser, request }) => {
    test.setTimeout(120_000)
    await freshExercise(request)
    await loadLesson(request, 'TRAIN_WITHDRAWAL')

    // Window B is the trainer's console; window A (the same trainer, another
    // window) loads Launch while B's Start is on its way.
    const windowB = await openWindow(browser, trainerToken, '/ios/modules')
    const release = gate()
    const sent = gate()

    // The console names its exercise (?session=...).
    await windowB.page.route((url) => url.pathname === '/api/session/commands', async (route) => {
      if ((route.request().postDataJSON() as { command: { type: string } }).command.type === 'START_SCENARIO') {
        sent.open()
        await release.opened
      }

      await route.continue()
    })

    const reply = windowB.page.waitForResponse((response) => new URL(response.url()).pathname === '/api/session/commands' && (response.request().postDataJSON() as { command: { type: string } }).command.type === 'START_SCENARIO')

    await windowB.page.getByRole('button', { name: 'Start', exact: true }).click()
    await sent.opened

    await loadLesson(request, 'TRAIN_LAUNCH')

    release.open()

    const answer = await (await reply).json() as { accepted: boolean; error?: string; reason: string }

    expect([answer.accepted, answer.error, answer.reason]).toEqual([false, 'stale_lesson', 'This was for an earlier lesson. Nothing was changed.'])

    const after = await getSession(request)

    expect(after.scenarioMode).toBe('READY')
    expect(after.activeScenario.title).toMatch(/launch/i)
    expect(after.sessionMeta.startedAt).toBeUndefined()
    // Window B shows the Launch lesson, Ready to start.
    await expect(windowB.page.getByText(/launch/i).first()).toBeVisible()
    await expect(windowB.page.getByRole('button', { name: 'Start', exact: true })).toBeEnabled()
    await shoot(windowB.page, 'two-windows-stale-start')
    await windowB.context.close()
  })

  test('OCC-06, R5: a window offline while the lesson changes: its Hold stays "Not confirmed yet", then changes nothing when it is back', async ({ browser, request }) => {
    test.setTimeout(150_000)

    const { context, dialog, page } = await openHoldDialog(browser, request)
    const commandIds: string[] = []

    page.on('request', (sentRequest) => {
      if (sentRequest.url().endsWith('/api/session/commands') && isHoldRequest(sentRequest.postDataJSON())) {
        commandIds.push((sentRequest.postDataJSON() as { commandId: string }).commandId)
      }
    })

    await (context as BrowserContext).setOffline(true)
    await dialog.getByRole('button', { name: 'Apply', exact: true }).click()
    await expect(dialog.locator('output')).toHaveText(`${HOLD_STATUS}\nNot confirmed yet`, { timeout: 25_000 })
    await expect(dialog.getByRole('button', { name: 'Apply', exact: true })).toBeDisabled()
    await shoot(page, 'offline-not-confirmed')

    // Meanwhile the trainer stops and loads Launch, and starts it.
    expect((await trainerCommand(request, { type: 'RESET_SCENARIO' })).accepted).toBe(true)
    await loadLesson(request, 'TRAIN_LAUNCH')
    await start(request)

    const before = await getSession(request)

    await context.setOffline(false)

    // The window catches up: the Withdrawal windows close; the Hold never happened.
    await expect(page.locator('.train-hold-dialog')).toHaveCount(0, { timeout: 20_000 })
    expect(commandIds.length).toBeGreaterThan(0)

    const settled = await (await request.post('/api/session/commands/settle', { data: { commandId: commandIds[0] }, headers: { authorization: `Bearer ${await traineeToken(request)}` } })).json() as { accepted: boolean; error?: string }

    expect([settled.accepted, settled.error]).toEqual([false, 'not_received'])
    expect(await holdActions(request)).toEqual([])

    const after = await getSession(request)

    expect(after.sessionMeta.startedAt).toBe(before.sessionMeta.startedAt)
    expect(after.activeScenario.title).toBe(before.activeScenario.title)
    expect(after.trains.find((train: { id: string }) => train.id === '336')?.status).not.toBe('HOLD')
    await context.close()
  })
})

function isHoldRequest(body: unknown) {
  return (body as { command?: { type?: string } } | null)?.command?.type === 'TRAIN_HOLD'
}
