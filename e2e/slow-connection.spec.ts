import { createServer, request as httpRequest } from 'node:http'
import type { IncomingMessage, Server, ServerResponse } from 'node:http'
import { connect } from 'node:net'
import type { AddressInfo } from 'node:net'
import { chromium, expect, test } from '@playwright/test'
import type { APIRequestContext, Browser, Page, TestInfo } from '@playwright/test'
import { postSessionCommand } from './support/sessionCommands'

// A computer that holds back the live link (SBST UAT, 17 Dec: the Trainer
// Console sat on "Connecting…" while plain requests worked). The windows get
// the session at once, ask the server every second or two when no stream
// delivers, say "Slow connection on this computer", and stop asking once the
// stream delivers again. Where the stream works nothing changes.
//
// Test only: the blocked computer is a browser that reaches the app through
// a proxy run by this test, which holds back every request for the live link
// (/api/session/events), the shared stream worker's included (a page route
// does not see a SharedWorker's requests). Nothing of it is in the app.

const PASSWORD = 'e2e-password-1'
const TRAINER = { name: 'Test Trainer', username: 'e2e.trainer' }
const TRAINEE = { name: 'Aisyah', username: 'aisyah' }
const SLOW_TEXT = 'Slow connection on this computer'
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
  const response = await postSessionCommand(request, { data: { command, sourceId: 'e2e-slow-connection' }, headers: trainerHeaders() })

  return response.json() as Promise<{ accepted: boolean; reason?: string }>
}

// The proxy: while `held`, a request for the live link gets no answer at all
// (it hangs until the browser gives it up), as when something on the way
// holds the stream back. Everything else passes through.
async function startLinkBlocker() {
  const state = { held: true }
  const waiting = new Set<ServerResponse>()
  const server: Server = createServer((incoming: IncomingMessage, outgoing: ServerResponse) => {
    const target = new URL(incoming.url ?? '/')

    if (state.held && target.pathname === '/api/session/events') {
      waiting.add(outgoing)
      outgoing.on('close', () => waiting.delete(outgoing))
      return
    }

    const upstream = httpRequest(target, { headers: incoming.headers, method: incoming.method }, (answer) => {
      outgoing.writeHead(answer.statusCode ?? 502, answer.headers)
      answer.pipe(outgoing)
    })

    upstream.on('error', () => outgoing.destroy())
    outgoing.on('close', () => upstream.destroy())
    incoming.pipe(upstream)
  })

  // The dev server's own socket (HMR) passes straight through.
  server.on('connect', (incoming: IncomingMessage, socket, head: Buffer) => {
    const [host, port] = (incoming.url ?? '').split(':')
    const upstream = connect(Number(port), host, () => {
      socket.write('HTTP/1.1 200 Connection Established\r\n\r\n')
      upstream.write(head)
      upstream.pipe(socket)
      socket.pipe(upstream)
    })

    upstream.on('error', () => socket.destroy())
    socket.on('error', () => upstream.destroy())
  })

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))

  return {
    close: async () => {
      waiting.forEach((response) => response.destroy())
      server.closeAllConnections()
      await new Promise((resolve) => server.close(resolve))
    },
    port: (server.address() as AddressInfo).port,
    release: () => {
      state.held = false
      waiting.forEach((response) => response.destroy())
    },
  }
}

type LinkBlocker = Awaited<ReturnType<typeof startLinkBlocker>>

// Chromium takes a proxy per context only when launched with one.
async function launchBlockedBrowser() {
  return chromium.launch({ proxy: { server: 'http://per-context' } })
}

async function blockedContext(browser: Browser, blocker: LinkBlocker, token: string, testInfo: TestInfo) {
  const context = await browser.newContext({
    baseURL: testInfo.project.use.baseURL,
    // Loopback is normally never proxied: here it is.
    proxy: { bypass: '<-loopback>', server: `http://127.0.0.1:${blocker.port}` },
    viewport: { height: 768, width: 1366 },
  })

  await context.addInitScript((value) => window.localStorage.setItem('occ.auth.token.v1', value), token)

  return context
}

// The window's own requests to the server (a SharedWorker's are not seen here).
function watchRequests(page: Page) {
  const seen: Array<{ at: number; path: string }> = []

  page.on('request', (sent) => {
    const url = new URL(sent.url())

    if (url.pathname.startsWith('/api/')) {
      seen.push({ at: Date.now(), path: url.pathname })
    }
  })

  return {
    since: (at: number, path: string) => seen.filter((item) => item.at >= at && item.path === path).length,
  }
}

const lock = (page: Page) => page.getByTestId('monitor-lock')
const slowNote = (page: Page) => page.getByTestId('monitor-slow-note')
const consoleNote = (page: Page) => page.locator('[data-notice="slow-link"]')

async function joinTrainee(request: APIRequestContext) {
  const token = await traineeToken(request)
  const code = (await getSession(request)).sessionMeta.code

  expect((await request.post('/api/class/join', { data: { code }, headers: { authorization: `Bearer ${token}` } })).ok()).toBeTruthy()

  return token
}

test.describe('Slow connection', () => {
  test('the live link held back from the start: console and Line Map show the session and the note; Start and Pause reach the Line Map within 3 s', async ({ request }, testInfo) => {
    test.setTimeout(150_000)
    await ensureAccounts(request)
    expect((await request.post('/api/session/runtime', { data: { sourceId: 'e2e-slow-connection' }, headers: trainerHeaders() })).ok()).toBeTruthy()

    const token = await joinTrainee(request)

    expect((await trainerCommand(request, { duration: '07:00', incident: 'AM peak', kind: 'TRAIN_WITHDRAWAL', timetableName: (await getSession(request)).timetableName, trainingMode: 'PRACTICE', type: 'LOAD_SCENARIO' })).accepted).toBe(true)

    const blocker = await startLinkBlocker()
    const browser = await launchBlockedBrowser()

    try {
      const trainerContext = await blockedContext(browser, blocker, trainerToken, testInfo)
      const traineeContext = await blockedContext(browser, blocker, token, testInfo)
      const consolePage = await trainerContext.newPage()
      const lineMap = await traineeContext.newPage()
      const lineMapRequests = watchRequests(lineMap)

      await consolePage.goto('/ios/modules')
      await lineMap.goto('/screen/line-map')

      // The session at once, not "Connecting…".
      await expect(consolePage.getByRole('button', { name: 'Start', exact: true })).toBeVisible({ timeout: 5000 })
      await expect(consolePage.getByText('Connecting to the training server…')).toHaveCount(0)
      await expect(lock(lineMap)).toHaveAttribute('data-state', 'READY', { timeout: 5000 })

      // No stream delivers: after the shared stream's and its own stream's
      // waits (about 10 s) both ask, and say so.
      await expect(consoleNote(consolePage)).toHaveText(SLOW_TEXT, { timeout: 15_000 })
      await expect(slowNote(lineMap)).toHaveText(SLOW_TEXT, { timeout: 15_000 })
      await expect(consolePage.locator('[data-notice="link"]')).toHaveCount(0)

      const asking = Date.now()

      await lineMap.waitForTimeout(4000)

      const asks = lineMapRequests.since(asking, '/api/session/status')

      expect(asks, 'asked every second or two').toBeGreaterThanOrEqual(2)
      expect(asks).toBeLessThanOrEqual(5)
      // The trainee's Line Map runs the trains, by its heartbeat and its claim.
      await expect.poll(async () => (await getSession(request)).sessionMeta.simulationOwner?.userRole, { timeout: 20_000 }).toBe('trainee')

      // Start on the console: the Line Map's overlay goes within 3 s.
      await consolePage.getByRole('button', { name: 'Start', exact: true }).click()

      const started = Date.now()

      await expect(lock(lineMap)).toHaveCount(0, { timeout: 3000 })
      testInfo.annotations.push({ description: `${Date.now() - started} ms`, type: 'Start reached the Line Map in' })
      // Running: the note stays, on its own.
      await expect(slowNote(lineMap)).toHaveText(SLOW_TEXT)

      // Pause: back within 3 s, with the reason; still no lost link. (A
      // click within 0.7 s of Start is taken as the same click: wait past it.)
      await consolePage.waitForTimeout(1500)
      await consolePage.getByRole('button', { name: 'Pause', exact: true }).click()

      const paused = Date.now()

      await expect(lock(lineMap)).toHaveAttribute('data-state', 'PAUSED', { timeout: 3000 })
      testInfo.annotations.push({ description: `${Date.now() - paused} ms`, type: 'Pause reached the Line Map in' })
      await expect(lock(lineMap)).toContainText('Paused by your trainer')
      await expect(consoleNote(consolePage)).toHaveText(SLOW_TEXT)
      expect((await getSession(request)).scenarioMode).toBe('PAUSED')
      await trainerContext.close()
      await traineeContext.close()
    } finally {
      await browser.close()
      await blocker.close()
    }
  })

  test('the live link held back, then let through: the note goes and the asking stops', async ({ request }, testInfo) => {
    test.setTimeout(120_000)
    await ensureAccounts(request)

    const token = await joinTrainee(request)
    const blocker = await startLinkBlocker()
    const browser = await launchBlockedBrowser()

    try {
      const context = await blockedContext(browser, blocker, token, testInfo)
      const alarms = await context.newPage()
      const requests = watchRequests(alarms)

      await alarms.goto('/screen/alarms')
      await expect(slowNote(alarms)).toHaveText(SLOW_TEXT, { timeout: 15_000 })

      // The stream gets through again: a background try finds it (every 15 s).
      blocker.release()
      await expect(slowNote(alarms)).toHaveCount(0, { timeout: 25_000 })

      const live = Date.now()

      await alarms.waitForTimeout(5000)
      expect(requests.since(live, '/api/session/status')).toBe(0)
      expect(requests.since(live, '/api/session')).toBe(0)
      await context.close()
    } finally {
      await browser.close()
      await blocker.close()
    }
  })

  test('the live link works: no note, and nothing asked once it is up', async ({ browser, page, request }) => {
    test.setTimeout(90_000)
    await ensureAccounts(request)

    const token = await joinTrainee(request)

    await page.addInitScript((value) => window.localStorage.setItem('occ.auth.token.v1', value), trainerToken)

    const consoleRequests = watchRequests(page)

    await page.goto('/ios/modules')

    const context = await browser.newContext({ viewport: { height: 768, width: 1366 } })

    await context.addInitScript((value) => window.localStorage.setItem('occ.auth.token.v1', value), token)

    const alarms = await context.newPage()
    const alarmsRequests = watchRequests(alarms)

    await alarms.goto('/screen/alarms')
    await expect(page.getByRole('button', { name: /^(Start|Pause|Resume|Open Report)$/ }).first()).toBeVisible()
    await expect(lock(alarms)).toBeVisible()

    // Past the shared stream's wait and its own stream's: still the shared
    // stream, no note, and no session asked for since it came up.
    await page.waitForTimeout(3000)

    const up = Date.now()

    await page.waitForTimeout(10_000)

    for (const [watched, label] of [[consoleRequests, 'console'], [alarmsRequests, 'alarms']] as const) {
      expect(watched.since(up, '/api/session'), `${label}: whole session`).toBe(0)
      expect(watched.since(up, '/api/session/status'), `${label}: asks`).toBe(0)
      expect(watched.since(up, '/api/session/events'), `${label}: own stream`).toBe(0)
    }

    await expect(consoleNote(page)).toHaveCount(0)
    await expect(slowNote(alarms)).toHaveCount(0)
    await context.close()
  })
})
