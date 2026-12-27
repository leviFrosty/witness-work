import { spawnSync } from 'node:child_process'
import { createFrameCli, root, runIfMain, short } from './web-frame.mjs'
import {
  FRAME_ENVIRONMENTS,
  appOriginsFor,
  frameHeadersFile,
} from '../web/verify-frame/src/headers.ts'

export function gitState(cwd = root) {
  const git = (...args) => spawnSync('git', args, { cwd, encoding: 'utf8' })
  const status = git('status', '--porcelain')
  return {
    clean: status.status === 0 && !status.stdout.trim(),
    head: git('rev-parse', 'HEAD').stdout.trim(),
    pushed: Boolean(
      git('branch', '--remotes', '--contains', 'HEAD').stdout.trim()
    ),
    onMain:
      git('merge-base', '--is-ancestor', 'HEAD', 'origin/main').status === 0,
    tags: git('tag', '--points-at', 'HEAD').stdout.split('\n').filter(Boolean),
  }
}

const cli = createFrameCli({
  name: 'verify',
  scriptName: 'web-verify.mjs',
  frameDir: 'web/verify-frame',
  originsDefine: 'WW_VERIFY_APP_ORIGINS',
  buildLabel: 'Turnstile frame',
  resultPrefix: 'VERIFY_RESULT',
  defaultPort: '8791',
  environments: FRAME_ENVIRONMENTS,
  appOriginsFor,
  frameHeadersFile,
  getGitState: gitState,
  fetchArgs: ['fetch', '--quiet', 'origin'],
  checkGit({ git }) {
    if (!git.pushed)
      return [
        `Push HEAD first: frame deploys ship only pushed commits (HEAD ${short(git.head)})`,
      ]
    return []
  },
})

export const {
  FRAME_DIR,
  WRANGLER_CONFIG,
  frameAppOrigins,
  buildFrame,
  wranglerArgs,
  deployPlan,
} = cli

runIfMain(import.meta.url, cli.main)
