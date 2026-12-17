import { readFileSync } from 'node:fs'
import path from 'node:path'
import { STATIC_DIR } from './config'

// Set by vite.server.config.ts when the server is bundled for the host, from
// the same build id as the app (scripts/build-host.mjs). Run from source
// (npm run backend) it is "dev".
declare const __OCC_SERVER_BUILD__: string | undefined

export const SERVER_BUILD = typeof __OCC_SERVER_BUILD__ === 'string' ? __OCC_SERVER_BUILD__ : 'dev'

// The build of the app this server serves (dist/build.json), or null.
export function readAppBuild(): string | null {
  try {
    const info = JSON.parse(readFileSync(path.join(STATIC_DIR, 'build.json'), 'utf8')) as { build?: unknown }

    return typeof info.build === 'string' ? info.build : null
  } catch {
    return null
  }
}
