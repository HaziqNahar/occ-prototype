import { defineConfig } from 'vite'

// Bundles the TypeScript backend (server/main.ts) into dist-server/ for the LAN host.
// Run with `npm run host:build` (app and server together, one build id:
// scripts/build-host.mjs), then `npm run start:server`.
export default defineConfig({
  build: {
    emptyOutDir: true,
    outDir: 'dist-server',
    ssr: 'server/main.ts',
    target: 'node24',
  },
  define: {
    __OCC_SERVER_BUILD__: JSON.stringify(process.env.OCC_BUILD_ID ?? new Date().toISOString()),
  },
  publicDir: false,
})
