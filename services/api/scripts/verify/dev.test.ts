import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join, resolve } from 'node:path'
import { URL, fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import {
  buildVarsFile,
  isPrivateContinuityRunId,
  parseFlags,
  resolveContinuityProbeRoutesEnabled,
} from './dev.mjs'

const API_ROOT = resolve(fileURLToPath(new URL('../..', import.meta.url)))
const DEV_SCRIPT = join(API_ROOT, 'scripts', 'verify', 'dev.mjs')

const minimalEnv = (extra: Record<string, string> = {}): NodeJS.ProcessEnv => ({
  HOME: process.env.HOME,
  PATH: process.env.PATH,
  TMPDIR: process.env.TMPDIR,
  CI: '1',
  WRANGLER_SEND_METRICS: 'false',
  ...extra,
})

describe('verify dev launcher continuity probe routes flag', () => {
  it('stays disabled by default and ignores env or secrets-from attempts to enable it', () => {
    const tempDir = mkdtempSync(join(tmpdir(), 'ww-dev-vars-'))
    try {
      const secretsFile = join(tempDir, 'secrets.env')
      writeFileSync(
        secretsFile,
        [
          'CONTINUITY_PROBE_ROUTES_ENABLED=true',
          'SENTRY_DSN=https://should-never-pass@example.invalid/1',
          'ACCOUNT_TOKEN_SECRET=should-never-override',
          'POSTHOG_HOST=http://127.0.0.1:9999',
        ].join('\n')
      )

      const flags = parseFlags(['--secrets-from', secretsFile])
      expect(
        resolveContinuityProbeRoutesEnabled(flags, {
          NODE_ENV: 'test',
          CONTINUITY_PROBE_ROUTES_ENABLED: 'true',
        })
      ).toBe(false)

      const built = buildVarsFile(
        flags,
        {},
        {},
        {
          CONTINUITY_PROBE_ROUTES_ENABLED: 'true',
          SENTRY_DSN: 'https://should-never-pass@example.invalid/2',
        }
      )

      expect(built.content).not.toContain('CONTINUITY_PROBE_ROUTES_ENABLED')
      expect(built.content).not.toContain('SENTRY_DSN')
      expect(built.content).not.toContain('should-never-override')
      expect(built.content).toContain('POSTHOG_HOST="http://127.0.0.1:9999"')
    } finally {
      rmSync(tempDir, { recursive: true, force: true })
    }
  })

  it('enables CONTINUITY_PROBE_ROUTES_ENABLED only when explicitly opted in for a private continuity-* test run', () => {
    const flags = parseFlags(['--enable-continuity-probe-routes'])
    expect(
      resolveContinuityProbeRoutesEnabled(flags, {
        NODE_ENV: 'test',
        WW_VERIFY_RUN_ID: 'continuity-Ab12Cd',
      })
    ).toBe(true)

    const built = buildVarsFile(
      flags,
      {},
      { CONTINUITY_PROBE_ROUTES_ENABLED: 'true' },
      {
        NODE_ENV: 'test',
        WW_VERIFY_RUN_ID: 'continuity-Ab12Cd',
        SENTRY_DSN: 'https://should-never-pass@example.invalid/3',
        APPLE_TEAM_ID: 'ambient-team',
        POSTHOG_PROJECT_TOKEN: 'ambient-token',
        OPENROUTER_API_KEY: 'ambient-key',
      }
    )
    expect(built.content).toContain('CONTINUITY_PROBE_ROUTES_ENABLED="true"')
    expect(built.content).not.toContain('SENTRY_DSN')
    expect(built.content).not.toContain('ambient-')
    expect(Object.values(built.configured).some(Boolean)).toBe(false)
  })

  it('rejects duplicate opt-ins and private runs with external inputs', () => {
    const flag = '--enable-continuity-probe-routes'
    const env = { NODE_ENV: 'test', WW_VERIFY_RUN_ID: 'continuity-abc123' }
    for (const first of [flag, flag + '=false']) {
      expect(() => parseFlags([first, flag])).toThrow(/duplicate/)
    }
    for (const option of ['--persist-to', '--secrets-from']) {
      for (const args of [[option, 'elsewhere'], [flag, option + '=elsewhere']]) {
        expect(() => resolveContinuityProbeRoutesEnabled(parseFlags(args), env))
          .toThrow(/private continuity/)
      }
    }
  })

  it('rejects non-private run ids, non-test environments, and flag values', () => {
    const flag = parseFlags(['--enable-continuity-probe-routes'])

    for (const badRunId of [
      undefined,
      '',
      'default',
      'continuity-12345',
      'continuity-1234567',
      'continuity-../123',
      'other-abc123',
    ]) {
      expect(isPrivateContinuityRunId(badRunId)).toBe(false)
      expect(() =>
        resolveContinuityProbeRoutesEnabled(flag, {
          NODE_ENV: 'test',
          ...(badRunId !== undefined ? { WW_VERIFY_RUN_ID: badRunId } : {}),
        })
      ).toThrow(/private continuity-\* WW_VERIFY_RUN_ID/)
    }

    for (const badNodeEnv of [undefined, '', 'development', 'production']) {
      expect(() =>
        resolveContinuityProbeRoutesEnabled(flag, {
          WW_VERIFY_RUN_ID: 'continuity-abc123',
          ...(badNodeEnv !== undefined ? { NODE_ENV: badNodeEnv } : {}),
        })
      ).toThrow(/NODE_ENV=test/)
    }

    for (const badArgs of [
      ['--enable-continuity-probe-routes', ''],
      ['--enable-continuity-probe-routes='],
      ['--enable-continuity-probe-routes=true'],
      ['--enable-continuity-probe-routes=false'],
      ['--enable-continuity-probe-routes', 'true'],
    ]) {
      expect(() =>
        resolveContinuityProbeRoutesEnabled(parseFlags(badArgs), {
          NODE_ENV: 'test',
          WW_VERIFY_RUN_ID: 'continuity-abc123',
        })
      ).toThrow(/takes no value/)
    }
  })

  it('refuses a private Worker with persisted or symlinked storage outside its run', () => {
    const base = join(API_ROOT, '.verify')
    mkdirSync(base, { recursive: true })
    const directory = mkdtempSync(join(base, 'continuity-'))
    const target = mkdtempSync(join(base, 'continuity-'))
    try {
      const start = () => spawnSync(
        process.execPath,
        [DEV_SCRIPT, 'up', '--enable-continuity-probe-routes'],
        {
          cwd: API_ROOT,
          encoding: 'utf8',
          env: minimalEnv({ NODE_ENV: 'test', WW_VERIFY_RUN_ID: basename(directory) }),
        }
      )
      const state = join(directory, 'state.json')
      writeFileSync(state, JSON.stringify({ persistDir: target }))
      const inherited = start()
      expect(inherited.status).toBe(1)
      expect(inherited.stderr).toContain('private continuity runs require their own persistence')
      rmSync(state)
      symlinkSync(target, join(directory, 'wrangler-state'), 'dir')
      const linked = start()
      expect(linked.status).toBe(1)
      expect(linked.stderr).toContain('expected a private continuity persistence directory')
    } finally {
      rmSync(directory, { recursive: true, force: true })
      rmSync(target, { recursive: true, force: true })
    }
  })

  it('fails closed at the CLI boundary when run outside a private continuity-* test worker', () => {
    const noRunId = spawnSync(
      process.execPath,
      [DEV_SCRIPT, 'up', '--enable-continuity-probe-routes'],
      {
        cwd: API_ROOT,
        encoding: 'utf8',
        env: minimalEnv({ NODE_ENV: 'test' }),
      }
    )
    expect(noRunId.status).not.toBe(0)
    expect(noRunId.stderr).toContain('--enable-continuity-probe-routes requires')

    const verifyBase = join(API_ROOT, '.verify')
    mkdirSync(verifyBase, { recursive: true })
    const privateDir = mkdtempSync(join(verifyBase, 'continuity-'))
    try {
      const nonTest = spawnSync(
        process.execPath,
        [DEV_SCRIPT, 'up', '--enable-continuity-probe-routes'],
        {
          cwd: API_ROOT,
          encoding: 'utf8',
          env: minimalEnv({
            NODE_ENV: 'development',
            WW_VERIFY_RUN_ID: basename(privateDir),
          }),
        }
      )
      expect(nonTest.status).not.toBe(0)
      expect(nonTest.stderr).toContain('--enable-continuity-probe-routes requires')

      const withValue = spawnSync(
        process.execPath,
        [DEV_SCRIPT, 'up', '--enable-continuity-probe-routes=true'],
        {
          cwd: API_ROOT,
          encoding: 'utf8',
          env: minimalEnv({
            NODE_ENV: 'test',
            WW_VERIFY_RUN_ID: basename(privateDir),
          }),
        }
      )
      expect(withValue.status).not.toBe(0)
      expect(withValue.stderr).toContain('--enable-continuity-probe-routes takes no value')
    } finally {
      rmSync(privateDir, { recursive: true, force: true })
    }
  })
})
