import os from 'node:os'
import { defineConfig } from 'vitest/config'

const smallMachine = os.totalmem() / 2 ** 30 <= 16
const localMaxWorkers = smallMachine
  ? 3
  : Math.min(6, Math.max(2, Math.floor(os.availableParallelism() / 3)))

export default defineConfig({
  test: {
    maxWorkers:
      Number(process.env.WW_VITEST_WORKERS) ||
      (process.env.CI ? undefined : localMaxWorkers),
    include: ['tests/unit/**/*.test.ts'],
  },
})
