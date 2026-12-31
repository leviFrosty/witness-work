import os from 'node:os'
import { fileURLToPath } from 'node:url'
import { configDefaults, defineConfig } from 'vitest/config'

const smallMachine = os.totalmem() / 2 ** 30 <= 16
const localMaxWorkers = smallMachine
  ? 3
  : Math.min(6, Math.max(2, Math.floor(os.availableParallelism() / 3)))

// Unit tests only. The live-worker suites under src/e2e run via
// `pnpm test:e2e` (vitest.e2e.config.ts) against `scripts/verify/dev.mjs up`.
export default defineConfig({
  resolve: {
    alias: {
      '@shared': fileURLToPath(new URL('../../shared', import.meta.url)),
    },
  },
  test: {
    maxWorkers:
      Number(process.env.WW_VITEST_WORKERS) ||
      (process.env.CI ? undefined : localMaxWorkers),
    exclude: [...configDefaults.exclude, 'src/e2e/**', '.verify/**'],
  },
})
