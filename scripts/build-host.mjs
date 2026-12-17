import { spawnSync } from 'node:child_process'
import { writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

// The host build (npm run host:build, start-occ-host.cmd): the app (dist/)
// and the server (dist-server/) built together from the same files, with one
// build id. The server reports it (/api/health, its start-up lines), the app
// shows it, and needs-build.mjs rebuilds when the two ids differ.
const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const pad = (value) => String(value).padStart(2, '0')
const now = new Date()
const buildId = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`
const env = { ...process.env, OCC_BUILD_ID: buildId }

function run(args) {
  const result = spawnSync(process.execPath, args, { cwd: rootDir, env, stdio: 'inherit' })

  if (result.status !== 0) {
    process.exit(result.status ?? 1)
  }
}

const bin = (name, file) => path.join(rootDir, 'node_modules', name, file)

console.log(`Building app and server, build ${buildId}`)
run([bin('typescript', 'bin/tsc'), '-b'])
run([bin('vite', 'bin/vite.js'), 'build'])
run([bin('vite', 'bin/vite.js'), 'build', '-c', 'vite.server.config.ts'])
writeFileSync(path.join(rootDir, 'dist-server', 'build.json'), JSON.stringify({ build: buildId }))
console.log(`Built app and server, build ${buildId}`)
