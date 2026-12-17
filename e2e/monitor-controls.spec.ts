import { readFile } from 'node:fs/promises'
import { expect, test } from '@playwright/test'
import type { APIRequestContext, Page } from '@playwright/test'
import { scenarioTemplates } from '../src/scenarioLibrary'
import { NOT_IN_SIMULATOR } from '../src/scadaUnavailable'
import { REFERENCE_ALARM_TEXT } from '../src/sessionState'
import { LINE_MAP_END_X, MAP_PAN_MAX, MONITOR_HEIGHT } from '../src/screens/line-map/model'
import { findTrainingScenarioDefinition } from '../src/trainingScenarios'
import { postSessionCommand } from './support/sessionCommands'

// Alarms views, footer controls, History export and Progress recovery
// (OCC-14, OCC-16, OCC-17, OCC-18).

const PASSWORD = 'e2e-password-1'
const TRAINER = { name: 'Test Trainer', username: 'e2e.trainer' }
const TRAINEE = { name: 'Aisyah', username: 'aisyah' }
let trainerToken = ''

const trainerHeaders = () => ({ authorization: `Bearer ${trainerToken}` })

async function signInToken(request: APIRequestContext, username: string) {
  return (await (await request.post('/api/auth/login', { data: { password: PASSWORD, username } })).json() as { token: string }).token
}

test.beforeEach(async ({ context, request }) => {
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

  await context.addInitScript((value) => window.localStorage.setItem('occ.auth.token.v1', value), trainerToken)
})

async function command(request: APIRequestContext, body: Record<string, unknown>) {
  const response = await postSessionCommand(request, { data: { command: body, sourceId: 'e2e' }, headers: trainerHeaders() })

  return (await response.json()) as { accepted: boolean; reason: string | null }
}

// A run of the scenario, started and stopped: History keeps it as Stopped.
async function saveStoppedRun(request: APIRequestContext, title: string) {
  const template = scenarioTemplates.find((item) => item.title === title)!
  const definition = findTrainingScenarioDefinition(template.trainingScenarioKind!, template.incidents[0])
  const session = (await (await request.get('/api/session', { headers: trainerHeaders() })).json()).session

  expect((await command(request, {
    duration: definition.duration,
    incident: definition.incident,
    kind: definition.kind,
    timetableName: session.timetableName,
    trainingMode: session.trainingMode,
    type: 'LOAD_SCENARIO',
  })).accepted).toBe(true)
  expect((await command(request, { type: 'START_SCENARIO' })).accepted).toBe(true)
  expect((await command(request, { type: 'RESET_SCENARIO' })).accepted).toBe(true)
}

async function joinTrainee(request: APIRequestContext) {
  const code = (await (await request.get('/api/session', { headers: trainerHeaders() })).json()).session.sessionMeta.code

  await request.post('/api/class/join', { data: { code }, headers: { authorization: `Bearer ${await signInToken(request, TRAINEE.username)}` } })
}

async function printCalls(page: Page) {
  return page.evaluate(() => (window as unknown as { printCalls: number }).printCalls)
}

test.describe('OCC-14 Alarms views', () => {
  test('only the live list is offered, feedback shows, and reference rows are marked', async ({ page }) => {
    await page.goto('/screen/alarms')

    const tabs = page.locator('.alarm-dom-tabs')

    await expect(tabs.getByRole('tab', { name: 'Alarms' })).toHaveAttribute('aria-selected', 'true')

    for (const name of ['Archives', 'Events']) {
      await expect(tabs.getByRole('tab', { name })).toBeDisabled()
      await expect(tabs.getByRole('tab', { name })).toHaveAttribute('title', NOT_IN_SIMULATOR)
    }

    await expect(page.getByRole('button', { name: 'Filter...' })).toBeDisabled()
    await expect(page.getByRole('button', { name: 'Filter...' })).toHaveAttribute('title', NOT_IN_SIMULATOR)
    await expect(page.locator('.alarm-dom-strip')).toHaveText('Alarm summary display (filter: none)')

    // The reference rows say what they are.
    const reference = page.locator('.alarm-dom-row--data.is-reference').first()

    await expect(reference).toHaveAttribute('title', REFERENCE_ALARM_TEXT)
    await expect(page.locator('.line-map-alarm-row.is-reference').first()).toHaveAttribute('title', REFERENCE_ALARM_TEXT)

    // Selecting and acknowledging say what happened, on screen.
    await reference.click()

    const status = page.getByRole('status').filter({ hasText: /^Selected:/ })

    await expect(status).toBeVisible()
    await expect(status).toContainText('Selected: SIG/')
    expect(await status.evaluate((element) => {
      const box = element.getBoundingClientRect()
      const hit = document.elementFromPoint(box.x + 4, box.y + 4)

      return Boolean(hit && element.contains(hit))
    })).toBe(true)

    // Display on the Alarms monitor itself opens no second Alarms window.
    const pagesBefore = page.context().pages().length

    await page.getByRole('link', { name: 'Display alarms page' }).click()
    await page.waitForTimeout(500)
    expect(page.context().pages().length).toBe(pagesBefore)
    await expect(page).toHaveURL(/\/screen\/alarms/)
    await page.screenshot({ path: 'test-results/occ14-alarms-1366.png' })
    await page.setViewportSize({ height: 1080, width: 1920 })
    await page.screenshot({ path: 'test-results/occ14-alarms-1920.png' })
  })
})

test.describe('OCC-18 footer', () => {
  test.beforeEach(async ({ context }) => {
    await context.addInitScript(() => {
      (window as unknown as { printCalls: number }).printCalls = 0
      window.print = () => {
        (window as unknown as { printCalls: number }).printCalls += 1
      }
    })
  })

  test('the Line Map footer: arrows and Print work, the rest is disabled and never pressed', async ({ page }) => {
    await page.goto('/screen/line-map')

    const footer = page.locator('.scada-dom-footer')

    await expect(footer).toBeVisible()

    for (const name of ['Previous layout page', 'Next layout page', 'Previous window', 'Next window']) {
      await expect(footer.getByRole('button', { name, exact: true })).toBeEnabled()
    }

    const pan = () => page.locator('[style*="--line-map-pan"]').first().evaluate((element) => (element as HTMLElement).style.getPropertyValue('--line-map-pan'))
    const before = await pan()

    await footer.getByRole('button', { name: 'Next window', exact: true }).click()
    await expect.poll(pan).not.toBe(before)

    await footer.getByRole('button', { name: 'Print', exact: true }).click()
    expect(await printCalls(page)).toBe(1)

    for (const name of ['LAYOUT', 'COMMAND', 'TRAFFIC', 'Point No.', 'NorthBound', 'Help', 'Move view', 'Device control']) {
      const button = footer.getByRole('button', { name, exact: true })

      await expect(button).toBeDisabled()
      await expect(button).toHaveAttribute('title', new RegExp(NOT_IN_SIMULATOR, 'i'))
    }

    await expect(footer.locator('[aria-pressed="true"], .is-selected')).toHaveCount(0)
    await page.screenshot({ path: 'test-results/occ18-line-map-footer-1366.png' })
  })

  // The Line Map window fills the browser width at the same scale (Haziq, 17 Dec 2026).
  test('at 1920 the Line Map window is as wide as the browser, and panning reaches both ends of the line', async ({ page }) => {
    await page.setViewportSize({ height: 1080, width: 1920 })
    await page.goto('/screen/line-map')

    const root = page.locator('.line-map-dom-root')
    const map = page.locator('.line-map-body-viewport')
    const box = (locator: typeof root) => locator.evaluate((element) => {
      const { left, right } = element.getBoundingClientRect()

      return { left: Math.round(left), right: Math.round(right) }
    })

    await expect(map).toBeVisible()
    await expect.poll(() => box(page.locator('.occ-monitor-frame'))).toEqual({ left: 0, right: 1920 })
    await expect.poll(() => box(map)).toEqual({ left: 0, right: 1920 })

    const pan = () => root.evaluate((element) => Number.parseFloat((element as HTMLElement).style.getPropertyValue('--line-map-pan')))
    // Map units across the window, at the map's scale (its height over the monitor's).
    const unitsAcross = async () => {
      const rootHeight = await root.evaluate((element) => element.getBoundingClientRect().height)
      const mapBox = await box(map)

      return (mapBox.right - mapBox.left) / (rootHeight / MONITOR_HEIGHT)
    }
    const footer = page.locator('.scada-dom-footer')

    // Left end: the line starts at the window's left edge.
    await footer.getByRole('button', { name: 'Previous window', exact: true }).click()
    await expect.poll(pan).toBe(0)
    expect((await box(page.locator('.line-map-body-world'))).left).toBe((await box(map)).left)

    // Right end: the window's right edge is the line's end, with no empty map past it.
    await footer.getByRole('button', { name: 'Next window', exact: true }).click()
    await expect.poll(pan).toBeGreaterThan(0)

    const end = await pan()

    expect(Math.abs(end + await unitsAcross() - LINE_MAP_END_X)).toBeLessThan(2)
    expect(end).toBeLessThan(MAP_PAN_MAX)

    // Stepping right never goes past the end; stepping left comes back to 0.
    await root.focus()
    await page.keyboard.press('ArrowRight')
    expect(await pan()).toBe(end)

    for (let step = 0; step < 6; step += 1) {
      await page.keyboard.press('ArrowLeft')
    }

    await expect.poll(pan).toBe(0)
  })

  for (const route of ['/screen/alarms', '/screen/timetable']) {
    test(`${route}: footer Print prints; arrows without an action are disabled`, async ({ page }) => {
      await page.goto(route)

      const footer = page.locator('.scada-dom-footer')

      await footer.getByRole('button', { name: 'Print', exact: true }).click()
      expect(await printCalls(page)).toBe(1)

      const arrows = footer.getByRole('button', { name: 'Next window', exact: true })

      if (await arrows.count()) {
        await expect(arrows).toBeDisabled()
      }

      await expect(footer.locator('button:enabled')).toHaveCount(1)
      await expect(footer.locator('[aria-pressed="true"], .is-selected')).toHaveCount(0)
    })
  }
})

test.describe('OCC-16 History export', () => {
  test('Export CSV holds the rows shown, and a late answer for another trainee is not shown', async ({ page, request }) => {
    await joinTrainee(request)
    await saveStoppedRun(request, 'Train Withdrawal')
    await saveStoppedRun(request, 'Manual train launch')

    await page.goto('/history')
    await page.getByRole('searchbox', { name: 'Search runs' }).fill('Withdrawal')

    const count = page.locator('.table-count')
    const shown = Number((await count.textContent())!.split(' of ')[0])

    expect(shown).toBeGreaterThan(0)

    const [download] = await Promise.all([
      page.waitForEvent('download'),
      page.locator('.app-shell-actions').getByRole('button', { name: 'Export CSV' }).click(),
    ])
    const csv = await readFile((await download.path())!, 'utf8')
    const rows = csv.trim().split(/\r?\n/).slice(1)

    expect(rows.length).toBe(shown)
    expect(csv).toMatch(/withdrawal/i)
    expect(csv).not.toMatch(/launch/i)

    // The trainee's runs answer slowly; switching back to All trainees first
    // must not end with the trainee's list under All.
    await page.getByRole('searchbox', { name: 'Search runs' }).fill('')
    await page.route('**/api/history?trainee=*', async (route) => {
      await new Promise((resolve) => setTimeout(resolve, 2500))
      await route.fulfill({ body: JSON.stringify({ runs: [] }), contentType: 'application/json' })
    })

    const all = await count.textContent()
    const trainee = page.getByRole('button', { name: /^Trainee:/ })

    await trainee.click()
    await page.getByRole('option', { name: TRAINEE.name }).click()
    await trainee.click()
    await page.getByRole('option', { name: 'All trainees' }).click()
    await page.waitForTimeout(3500)
    await expect(count).toHaveText(all!)
  })
})

test.describe('OCC-17 Progress recovery', () => {
  test('a failed trainee list says so, with a retry that keeps the page', async ({ page }) => {
    await page.route('**/api/trainees', (route) => route.fulfill({ body: '{"error":"down"}', contentType: 'application/json', status: 503 }))
    await page.goto('/progress')

    const notice = page.getByRole('alert').filter({ hasText: 'Trainee list not loaded.' })

    await expect(notice).toBeVisible()
    await page.screenshot({ fullPage: true, path: 'test-results/occ17-progress-failed.png' })
    await page.unroute('**/api/trainees')
    await notice.getByRole('button', { name: 'Try again' }).click()
    await expect(notice).toHaveCount(0)
    await expect(page.getByRole('button', { name: /^Trainee:/ })).toBeVisible()
    await expect(page.getByRole('region', { name: 'Totals' })).toBeVisible()
  })

  test('a failed progress request keeps the chosen trainee and can be tried again', async ({ page, request }) => {
    const trainees = (await (await request.get('/api/trainees', { headers: trainerHeaders() })).json()).trainees as Array<{ id: string }>
    const chosen = trainees[0].id

    await page.route('**/api/progress?*', (route) => route.fulfill({ body: '{}', contentType: 'application/json', status: 503 }))
    await page.goto(`/progress?trainee=${encodeURIComponent(chosen)}`)

    const notice = page.getByRole('alert').filter({ hasText: 'Progress not loaded.' })

    await expect(notice).toBeVisible()
    await page.unroute('**/api/progress?*')
    await notice.getByRole('button', { name: 'Try again' }).click()
    await expect(page.getByRole('region', { name: 'Totals' })).toBeVisible()
    expect(new URL(page.url()).searchParams.get('trainee')).toBe(chosen)
  })
})

test.describe('R15 signal hit boxes', () => {
  test('every signal lamp takes its own right-click; no hit box covers another lamp', async ({ page }) => {
    await page.goto('/screen/line-map')
    await expect(page.locator('[data-signal-id]').first()).toBeAttached()

    // Drawn boxes, whether on screen or not: another signal's hit box over a
    // lamp, where that signal is painted on top (later in the page).
    const covered = await page.evaluate(() => {
      const signals = [...document.querySelectorAll<HTMLElement>('[data-signal-id]')]
      const box = (element: Element | null) => element?.getBoundingClientRect()
      const found: string[] = []

      signals.forEach((signal, index) => {
        const lamp = box(signal.querySelector('.line-map-signal-lamp'))

        if (!lamp || lamp.width === 0) {
          return
        }

        signals.slice(index + 1).forEach((other) => {
          const hit = box(other.querySelector('.line-map-signal-hitbox'))

          if (hit && hit.width > 0 && hit.left < lamp.right && hit.right > lamp.left && hit.top < lamp.bottom && hit.bottom > lamp.top) {
            found.push(`${signal.dataset.signalId} under ${other.dataset.signalId}`)
          }
        })
      })

      return { checked: signals.length, found }
    })

    expect(covered.checked).toBeGreaterThan(50)
    expect(covered.found).toEqual([])

    // On screen: every point of S519's and S611's lamps (and their
    // neighbours S523 and S615) finds that signal.
    for (const id of ['S519', 'S523', 'S611', 'S615']) {
      const signal = page.locator(`[data-signal-id="${id}"]`)

      await signal.scrollIntoViewIfNeeded()

      const sweep = await signal.evaluate((element) => {
        const lamp = element.querySelector('.line-map-signal-lamp')!.getBoundingClientRect()
        const wrong: string[] = []
        let points = 0

        for (let dx = 0.5; dx < lamp.width; dx += 1) {
          for (let dy = 0.5; dy < lamp.height; dy += 1) {
            const hit = document.elementFromPoint(lamp.left + dx, lamp.top + dy)?.closest<HTMLElement>('[data-signal-id]')

            points += 1

            if (hit?.dataset.signalId !== element.dataset.signalId) {
              wrong.push(hit?.dataset.signalId ?? 'none')
            }
          }
        }

        return { points, wrong }
      })

      expect(sweep.points, id).toBeGreaterThan(20)
      expect(sweep.wrong, id).toEqual([])
    }

    // A right-click on the edge of S519's and S611's lamp nearest the next
    // signal opens their own menu (titled SIG/.../SIGN0519).
    for (const id of ['S519', 'S611']) {
      const lamp = page.locator(`[data-signal-id="${id}"] .line-map-signal-lamp`)
      const edge = (await lamp.boundingBox())!

      await page.mouse.click(edge.x + edge.width - 0.5, edge.y + edge.height / 2, { button: 'right' })
      await expect(page.locator('.line-map-signal-menu-title')).toHaveText(new RegExp(`SIGN0*${id.slice(1)}$`))
    }
  })
})
