import { INTEGRATION_BRANCH, gitState } from './web-host.mjs'
import { createFrameCli, runIfMain, short } from './web-frame.mjs'
import {
  FRAME_ENVIRONMENTS,
  appOriginsFor,
  frameHeadersFile,
} from '../web/maps-frame/src/headers.ts'

const cli = createFrameCli({
  name: 'maps',
  scriptName: 'web-maps.mjs',
  frameDir: 'web/maps-frame',
  originsDefine: 'WW_MAPS_APP_ORIGINS',
  buildLabel: 'maps frame',
  resultPrefix: 'MAPS_RESULT',
  defaultPort: '8789',
  allowPreview: true,
  environments: FRAME_ENVIRONMENTS,
  appOriginsFor,
  frameHeadersFile,
  getGitState: gitState,
  fetchArgs: ['fetch', '--quiet', 'origin', INTEGRATION_BRANCH, 'main'],
  checkGit({ target, options, git }) {
    if (
      target === 'beta' &&
      !options.preview &&
      git.head !== git.integrationHead
    )
      return [
        `maps-beta serves only the latest ${INTEGRATION_BRANCH}: deploy from a clean checkout of origin/${INTEGRATION_BRANCH} (HEAD ${short(git.head)}, origin ${short(git.integrationHead)})`,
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
