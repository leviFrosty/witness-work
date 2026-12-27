import fs from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { isConfirmed, refusal } from './release-confirm.mjs'
import {
  PRODUCTION_TOKEN_ITEM,
  PRODUCTION_TOKEN_VAULT,
  deployTokenRead,
  profiles,
  wranglerEnv,
} from './web-host.mjs'

export const root = fileURLToPath(new URL('../', import.meta.url))

export const short = (sha) => sha?.slice(0, 9) ?? 'missing'

const packageVersion = () =>
  JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).version

const wrangler = path.join(root, 'node_modules/.bin/wrangler')

function run(command, args, options = {}) {
  const result = spawnSync(command, args, {
    cwd: root,
    stdio: 'inherit',
    ...options,
  })
  if (result.error) throw result.error
  return result.status ?? 1
}

function readProductionToken() {
  const { args, env } = deployTokenRead()
  const read = spawnSync('op', args, {
    env,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'inherit'],
  })
  const token = read.stdout?.trim()
  if (read.status !== 0 || !token)
    throw new Error(
      `Couldn't read "${PRODUCTION_TOKEN_ITEM}" from the ${PRODUCTION_TOKEN_VAULT} vault in 1Password (docs/web-hosting.md)`
    )
  return token
}

export function createFrameCli({
  name,
  scriptName,
  frameDir,
  originsDefine,
  buildLabel,
  resultPrefix,
  defaultPort,
  allowPreview = false,
  environments,
  appOriginsFor,
  frameHeadersFile,
  getGitState,
  fetchArgs,
  checkGit,
}) {
  const FRAME_DIR = path.join(root, frameDir)
  const WRANGLER_CONFIG = `${frameDir}/wrangler.jsonc`
  const dist = path.join(FRAME_DIR, 'dist')

  const usage = [
    `Usage: ${scriptName} build <beta|production> [--out <dir>]`,
    `       ${scriptName} deploy <beta|production> [--dry-run]${allowPreview ? ' [--preview]' : ''}`,
    `       ${scriptName} serve [beta|production] [--port ${defaultPort}]`,
  ].join('\n')

  function frameAppOrigins(target) {
    const environment = environments[target]
    if (!environment) throw new Error(usage)
    return appOriginsFor(environment.origin, profiles)
  }

  async function buildFrame(target, out = dist) {
    const origins = frameAppOrigins(target)
    const { build } = await import('esbuild')
    fs.rmSync(out, { recursive: true, force: true })
    fs.cpSync(path.join(FRAME_DIR, 'public'), out, { recursive: true })
    await build({
      entryPoints: [path.join(FRAME_DIR, 'src/frame.ts')],
      outfile: path.join(out, 'frame.js'),
      bundle: true,
      format: 'esm',
      target: 'es2022',
      minify: true,
      legalComments: 'none',
      define: { [originsDefine]: JSON.stringify(origins) },
      logLevel: 'warning',
    })
    fs.writeFileSync(path.join(out, '_headers'), frameHeadersFile(origins))
    return { out, origins }
  }

  function wranglerArgs(target, { preview = false, commit } = {}) {
    return [
      ...(allowPreview && preview ? ['versions', 'upload'] : ['deploy']),
      '--config',
      WRANGLER_CONFIG,
      '--env',
      target,
      '--message',
      `${name} ${short(commit)}`,
    ]
  }

  function deployPlan(
    target,
    args,
    { env = process.env, git, version = packageVersion() } = {}
  ) {
    const environment = environments[target]
    if (!environment) throw new Error(usage)
    const options = allowPreview
      ? { dryRun: false, preview: false }
      : { dryRun: false }
    for (const arg of args) {
      if (arg === '--dry-run') options.dryRun = true
      else if (allowPreview && arg === '--preview') options.preview = true
      else throw new Error(`Unknown ${name} deploy argument: ${arg}`)
    }
    if (
      target === 'production' &&
      !isConfirmed(version, env.WW_RELEASE_CONFIRM)
    )
      throw new Error(refusal(version))
    if (allowPreview && options.preview && target !== 'beta')
      throw new Error('Only beta uploads preview versions')
    const blocked = []
    if (!git.clean)
      blocked.push(
        'Commit all changes first: frame deploys ship committed code'
      )
    if (checkGit) blocked.push(...checkGit({ target, options, git }))
    if (target === 'production') {
      if (!git.onMain)
        blocked.push('Production frame code must be on origin/main')
      if (!git.tags.includes(`v${version}`))
        blocked.push(
          `Production deploys the release commit: tag v${version} must point at HEAD`
        )
    }
    return {
      target,
      worker: environment.worker,
      host:
        allowPreview && options.preview
          ? 'a preview URL on workers.dev'
          : new URL(environment.origin).host,
      appOrigins: frameAppOrigins(target),
      version,
      commit: git.head,
      ...options,
      build: `node scripts/${scriptName} build ${target}`,
      credential:
        target === 'production'
          ? `"${PRODUCTION_TOKEN_ITEM}" from the ${PRODUCTION_TOKEN_VAULT} vault in 1Password`
          : "wrangler's own login on this Mac",
      command: [
        'wrangler',
        ...wranglerArgs(target, { ...options, commit: git.head }),
      ],
      blocked,
    }
  }

  async function deploy(target, args) {
    let git = getGitState()
    let plan = deployPlan(target, args, { git })
    if (!plan.dryRun) {
      const fetched = spawnSync('git', fetchArgs, {
        cwd: root,
        stdio: 'inherit',
      })
      if (fetched.status !== 0)
        throw new Error("Couldn't fetch origin to check what may deploy")
      git = getGitState()
      plan = deployPlan(target, args, { git })
    }
    if (plan.dryRun) console.log(JSON.stringify(plan, null, 2))
    if (plan.blocked.length) {
      console.error(
        plan.blocked.map((reason) => `refused: ${reason}`).join('\n')
      )
      process.exitCode = 1
      return
    }
    if (plan.dryRun) return
    await buildFrame(target)
    const token = target === 'production' ? readProductionToken() : undefined
    const status = run(wrangler, wranglerArgs(target, { ...plan }), {
      env: wranglerEnv(target, process.env, token),
    })
    if (status !== 0) throw new Error(`wrangler exited with ${status}`)
    console.log(
      `${resultPrefix} target=${target} worker=${plan.worker} commit=${short(git.head)} status=${plan.preview ? 'preview' : 'deployed'}`
    )
  }

  async function serve(args) {
    const target = args[0]?.startsWith('--') ? 'beta' : (args.shift() ?? 'beta')
    let port = defaultPort
    for (let i = 0; i < args.length; i++) {
      if (args[i] === '--port' && /^\d+$/.test(args[i + 1] ?? ''))
        port = args[++i]
      else throw new Error(usage)
    }
    await buildFrame(target)
    process.exitCode = run(wrangler, [
      'dev',
      '--config',
      WRANGLER_CONFIG,
      '--port',
      port,
    ])
  }

  async function main() {
    const [command, target, ...args] = process.argv.slice(2)
    if (command === 'build') {
      let out = dist
      if (args[0] === '--out' && args[1]) out = path.resolve(args[1])
      else if (args.length) throw new Error(usage)
      const built = await buildFrame(target, out)
      console.log(
        `Built the ${target} ${buildLabel} in ${path.relative(root, built.out)} for ${built.origins.join(', ')}`
      )
    } else if (command === 'deploy') await deploy(target, args)
    else if (command === 'serve') await serve([target, ...args].filter(Boolean))
    else throw new Error(usage)
  }

  return {
    FRAME_DIR,
    WRANGLER_CONFIG,
    frameAppOrigins,
    buildFrame,
    wranglerArgs,
    deployPlan,
    main,
  }
}

export function runIfMain(metaUrl, main) {
  if (
    process.argv[1] &&
    path.resolve(process.argv[1]) === fileURLToPath(metaUrl)
  ) {
    main().catch((error) => {
      console.error(error.message)
      process.exitCode = 1
    })
  }
}
