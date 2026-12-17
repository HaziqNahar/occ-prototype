import { readFileSync, readdirSync, statSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

// Used by start-occ-host.cmd: exits 0 when the built app (dist/) and server
// (dist-server/) come from one host build (the same build id,
// scripts/build-host.mjs) and are newer than the source; 1 when either is
// missing, out of date, or from a different build.
const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const builtFiles = ['dist/index.html', 'dist/build.json', 'dist-server/main.js', 'dist-server/build.json']
const sources = ['src', 'server', 'public', 'index.html', 'package.json', 'vite.config.ts', 'vite.server.config.ts', 'scripts/build-host.mjs']

function readBuildId(file) {
  try {
    return JSON.parse(readFileSync(path.join(rootDir, file), 'utf8')).build ?? null
  } catch {
    return null
  }
}

function newestModified(target) {
  let stats

  try {
    stats = statSync(target)
  } catch {
    return 0
  }

  if (!stats.isDirectory()) {
    return stats.mtimeMs
  }

  return readdirSync(target).reduce((newest, entry) => (
    entry === 'data' || entry === 'node_modules'
      ? newest
      : Math.max(newest, newestModified(path.join(target, entry)))
  ), stats.mtimeMs)
}

let oldestBuild = Infinity

for (const file of builtFiles) {
  try {
    oldestBuild = Math.min(oldestBuild, statSync(path.join(rootDir, file)).mtimeMs)
  } catch {
    console.log(`Not built yet: ${file}`)
    process.exit(1)
  }
}

const appBuild = readBuildId('dist/build.json')
const serverBuild = readBuildId('dist-server/build.json')

if (!appBuild || appBuild !== serverBuild) {
  console.log(`The app (build ${appBuild ?? 'unknown'}) and server (build ${serverBuild ?? 'unknown'}) come from different builds.`)
  process.exit(1)
}

const newestSource = Math.max(...sources.map((source) => newestModified(path.join(rootDir, source))))

if (newestSource > oldestBuild) {
  console.log('The simulator files are newer than the last build.')
  process.exit(1)
}
