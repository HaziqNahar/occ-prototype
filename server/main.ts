import { createServer } from 'node:http'
import { networkInterfaces } from 'node:os'
import { scheduleDailyBackups } from './backup'
import { readAppBuild, SERVER_BUILD } from './buildInfo'
import { BACKUP_DIR, DATA_DIR, HOST, PORT, STATIC_DIR } from './config'
import { AuthService } from './auth'
import { OccDatabase } from './database'
import { createRoutes } from './routes'
import { SessionStore } from './sessionStore'

// OCC training server: owns the training sessions, serves the app and the API
// on one port, and backs up its database daily. See docs/lan-setup.md.

const db = new OccDatabase()

db.migrateLegacyFiles()

const store = new SessionStore(db)
const server = createServer(createRoutes(db, store, new AuthService(db)))
const stopBackups = scheduleDailyBackups(db, (error) => console.error('Daily backup failed:', error))
const backgroundAlarmTimer = setInterval(() => store.addBackgroundAlarms(), 15_000)

backgroundAlarmTimer.unref()

// Runs on the server's clock: commanded moves, trains due at RT1 and missed
// deadlines, four times a second. A gap in these ticks (the host PC slept)
// holds running lessons as a restart does.
const scenarioClockTimer = setInterval(() => store.tickServerClock(), 250)

scenarioClockTimer.unref()

// "Alive at", once a second: after a crash or power cut a running lesson
// comes back held at this time (src/session-commands/serverRestart.ts).
const aliveTimer = setInterval(() => store.recordAlive(), 1000)

aliveTimer.unref()
store.recordAlive()

// The addresses other PCs on the LAN can open.
function getLanAddresses() {
  return Object.values(networkInterfaces())
    .flat()
    .filter((address) => address && address.family === 'IPv4' && !address.internal)
    .map((address) => `http://${address!.address}:${PORT}/`)
}

server.on('error', (error: NodeJS.ErrnoException) => {
  console.error(error.code === 'EADDRINUSE'
    ? `Port ${PORT} is already in use. Is the training server already running?`
    : `The training server could not start: ${error.message}`)
  process.exit(1)
})

server.listen(PORT, HOST, () => {
  console.log(`OCC training server listening on http://${HOST}:${PORT}/`)
  console.log(`  Data:    ${DATA_DIR}`)
  console.log(`  Backups: ${BACKUP_DIR}`)
  console.log(`  App:     ${STATIC_DIR}`)
  console.log(`  Build:   ${SERVER_BUILD}`)

  // The app and this server must come from one build (scripts/build-host.mjs).
  const appBuild = readAppBuild()

  if (SERVER_BUILD !== 'dev' && appBuild !== SERVER_BUILD) {
    console.warn(`  WARNING: the app is build ${appBuild ?? 'missing'}, this server is build ${SERVER_BUILD}. Run npm run host:build.`)
  }

  if (HOST === '0.0.0.0') {
    getLanAddresses().forEach((address) => console.log(`  Open on the other PCs: ${address}`))
  }
})

const shutdown = () => {
  stopBackups()
  clearInterval(backgroundAlarmTimer)
  clearInterval(scenarioClockTimer)
  clearInterval(aliveTimer)
  server.close()
  store.holdForShutdown()
  store.flush()
  db.close()
  process.exit(0)
}

process.on('SIGINT', shutdown)
process.on('SIGTERM', shutdown)
// Closing the server's console window on Windows.
process.on('SIGHUP', shutdown)
