import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { after, test } from 'node:test'

const LEASES = new URL('../verify/leases.mjs', import.meta.url).href
const VERIFY = new URL('../verify/ww-verify.mjs', import.meta.url).href
const MONKEY = new URL('../verify/monkey.mjs', import.meta.url).href

const homes = []
after(() => {
  for (const home of homes) fs.rmSync(home, { recursive: true, force: true })
})

function sandbox(env = {}) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'wwv-home-'))
  homes.push(home)
  const pool = path.join(home, 'pool.json')
  fs.writeFileSync(pool, '[]')
  return {
    home,
    pool,
    env: {
      ...process.env,
      WW_VERIFY_HOME: home,

      WW_VERIFY_RAM_GB: '64',
      WW_VERIFY_MAX_IOS: '2',
      WW_VERIFY_MAX_BUILDS: '1',
      WW_VERIFY_LEASE_IDLE_MIN: '30',
      WW_VERIFY_MEMORY_BUDGET_GB: '100',

      WW_VERIFY_MEMORY_LEVEL: '100',
      WW_VERIFY_SETTLE_SEC: '0',
      WW_VERIFY_SIMSLIM: '0',
      ...env,
    },
    worktree(name) {
      const dir = path.join(home, 'worktrees', name)
      fs.mkdirSync(dir, { recursive: true })
      return dir
    },
    lockFiles() {
      const dir = path.join(home, 'locks')
      return fs.existsSync(dir)
        ? fs.readdirSync(dir).filter((f) => f.endsWith('.json'))
        : []
    },
    writeLock(key, value) {
      fs.mkdirSync(path.join(home, 'locks'), { recursive: true })
      fs.writeFileSync(
        path.join(home, 'locks', `${key}.json`),
        JSON.stringify(value)
      )
    },
  }
}

function child(box, body) {
  const code = `
    import fs from 'node:fs'
    import * as L from ${JSON.stringify(LEASES)}
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
    const POOL = ${JSON.stringify(box.pool)}
    const pool = () => JSON.parse(fs.readFileSync(POOL, 'utf8'))
    const create = (devices) => {
      const device = { key: 'dev-' + (devices.length + 1), id: 'id-' + (devices.length + 1), name: 'Device ' + (devices.length + 1) }
      fs.writeFileSync(POOL, JSON.stringify([...devices, device]))
      return device
    }
    const result = await (async () => { ${body} })()
    console.log(JSON.stringify(result ?? null))
  `
  return new Promise((resolve, reject) => {
    const proc = spawn(process.execPath, ['--input-type=module', '-e', code], {
      env: box.env,
    })
    let out = ''
    let err = ''
    proc.stdout.on('data', (d) => (out += d))
    proc.stderr.on('data', (d) => (err += d))
    proc.on('exit', (status) =>
      status === 0
        ? resolve(JSON.parse(out.trim().split('\n').pop()))
        : reject(new Error(`child failed (${status}): ${err}`))
    )
  })
}

const claim = (worktree, waitMs = 0, platform = 'ios') => `
  const r = await L.claimLease(
    { worktree: ${JSON.stringify(worktree)}, platform: '${platform}', kind: 'iphone', pool, create },
    { waitMs: ${waitMs}, pollMs: 100 }
  )
  return r.lease ? { key: r.lease.key, port: r.lease.metroPort } : { wait: r.wait, position: r.position }
`

test('mutex serializes read-modify-write across processes', async () => {
  const box = sandbox()
  const counter = path.join(box.home, 'counter')
  fs.writeFileSync(counter, '0')
  await Promise.all(
    Array.from({ length: 6 }, () =>
      child(
        box,
        `for (let i = 0; i < 40; i++) L.withMutex(() => {
          const n = Number(fs.readFileSync(${JSON.stringify(counter)}, 'utf8'))
          fs.writeFileSync(${JSON.stringify(counter)}, String(n + 1))
        })`
      )
    )
  )
  assert.equal(fs.readFileSync(counter, 'utf8'), '240')
})

test('a mutex left by a dead process is broken', async () => {
  const box = sandbox()
  fs.mkdirSync(path.join(box.home, 'mutex'), { recursive: true })
  fs.writeFileSync(
    path.join(box.home, 'mutex', 'owner'),
    `999999 ${Date.now()} x`
  )
  const started = Date.now()
  assert.equal(await child(box, `return L.withMutex(() => 'ok')`), 'ok')
  assert.ok(Date.now() - started < 5000)
})

test('a named lock serializes holders and is broken only when its holder died', async () => {
  const box = sandbox()
  const counter = path.join(box.home, 'counter')
  fs.writeFileSync(counter, '0')
  await Promise.all(
    Array.from({ length: 4 }, () =>
      child(
        box,
        `for (let i = 0; i < 20; i++) L.withLock('api', () => {
          const n = Number(fs.readFileSync(${JSON.stringify(counter)}, 'utf8'))
          fs.writeFileSync(${JSON.stringify(counter)}, String(n + 1))
        })`
      )
    )
  )
  assert.equal(fs.readFileSync(counter, 'utf8'), '80')

  const lock = path.join(box.home, 'api.lock')
  fs.mkdirSync(lock)
  fs.writeFileSync(
    path.join(lock, 'owner'),
    `${process.pid} ${Date.now() - 5 * 60_000} x`
  )
  const waiting = spawnSync(
    process.execPath,
    [
      '--input-type=module',
      '-e',
      `import * as L from ${JSON.stringify(LEASES)}; L.withLock('api', () => {})`,
    ],
    { env: box.env, timeout: 1500 }
  )
  assert.equal(waiting.signal, 'SIGTERM')
  fs.writeFileSync(path.join(lock, 'owner'), `999999 ${Date.now()} x`)
  assert.equal(await child(box, `return L.withLock('api', () => 'ok')`), 'ok')
})

test('8 concurrent claimers for 2 slots: exactly 2 win and 2 devices exist', async () => {
  const box = sandbox()
  const results = await Promise.all(
    Array.from({ length: 8 }, (_, i) =>
      child(box, claim(box.worktree(`wt-${i}`), 1500))
    )
  )
  const winners = results.filter((r) => r.key)
  assert.equal(winners.length, 2)
  assert.equal(new Set(winners.map((w) => w.key)).size, 2)
  assert.equal(new Set(winners.map((w) => w.port)).size, 2)
  for (const r of results.filter((r) => !r.key))
    assert.match(r.wait, /leases are held|queued behind/)
  assert.equal(JSON.parse(fs.readFileSync(box.pool, 'utf8')).length, 2)
  assert.equal(box.lockFiles().length, 2)
  assert.deepEqual(
    JSON.parse(fs.readFileSync(path.join(box.home, 'waiters.json'))),
    []
  )
})

test('waiters are served first-come when a lease is released', async () => {
  const box = sandbox()
  const holders = [box.worktree('a'), box.worktree('b')]
  for (const wt of holders) assert.ok((await child(box, claim(wt))).key)
  const first = child(box, claim(box.worktree('first'), 4000))
  await new Promise((r) => setTimeout(r, 700))
  const second = child(box, claim(box.worktree('second'), 2500))
  await new Promise((r) => setTimeout(r, 700))
  await child(box, `return L.release(${JSON.stringify(holders[0])}).length`)
  assert.ok((await first).key, 'first waiter gets the freed device')
  const late = await second
  assert.equal(late.key, undefined)
})

test('a worktree re-claiming gets its own lease back', async () => {
  const box = sandbox()
  const wt = box.worktree('same')
  const a = await child(box, claim(wt))
  const b = await child(box, claim(wt))
  assert.deepEqual(a, b)
})

test('expired heartbeats and deleted worktrees are reaped; fresh leases stay', async () => {
  const box = sandbox()
  const now = Date.now()
  const lease = (key, worktree, heartbeatAt) => ({
    key,
    worktree,
    platform: 'ios',
    kind: 'iphone',
    deviceId: key,
    deviceName: key,
    metroPort: 8090,
    createdAt: heartbeatAt,
    heartbeatAt,
    at: heartbeatAt,
  })
  box.writeLock('idle', lease('idle', box.worktree('idle'), now - 31 * 60_000))
  box.writeLock('gone', lease('gone', path.join(box.home, 'deleted'), now))
  box.writeLock(
    'fresh',
    lease('fresh', box.worktree('fresh'), now - 5 * 60_000)
  )
  const reaped = await child(
    box,
    `const seen = []
     await L.gc(async (l) => { seen.push(l.key) })
     return seen.sort()`
  )
  assert.deepEqual(reaped, ['gone', 'idle'])
  assert.deepEqual(box.lockFiles(), ['fresh.json'])
})

test('heartbeat keeps a lease alive and reports what is still held', async () => {
  const box = sandbox({ WW_VERIFY_LEASE_IDLE_MIN: '0.01' })
  const wt = box.worktree('beat')
  const { key } = await child(box, claim(wt))
  const held = await child(
    box,
    `await new Promise((r) => setTimeout(r, 300))
     const held = L.heartbeat(${JSON.stringify(wt)})
     const lease = L.readLeases().find((l) => l.key === held[0])
     return { held, expired: lease.expired }`
  )
  assert.deepEqual(held, { held: [key], expired: false })
})

test('old-harness locks stay held for 24 h and count toward the cap', async () => {
  const box = sandbox()
  fs.writeFileSync(
    box.pool,
    JSON.stringify([
      { key: 'dev-1', id: 'dev-1', name: 'Device 1' },
      { key: 'dev-2', id: 'dev-2', name: 'Device 2' },
    ])
  )
  box.writeLock('dev-1', {
    worktree: box.worktree('old'),
    at: Date.now() - 2 * 3600_000,
  })
  const mine = await child(box, claim(box.worktree('new')))
  assert.equal(mine.key, 'dev-2')
  const blocked = await child(box, claim(box.worktree('third')))
  assert.match(blocked.wait, /all 2 ios leases are held/)
  assert.equal(JSON.parse(fs.readFileSync(box.pool, 'utf8')).length, 2)
  box.writeLock('dev-1', {
    worktree: box.worktree('old'),
    at: Date.now() - 25 * 3600_000,
  })
  const reaped = await child(
    box,
    `return (await L.gc(async () => {})).map((l) => l.key)`
  )
  assert.deepEqual(reaped, ['dev-1'])
})

test('memory budget queues leases and builds; build slots are capped', async () => {
  const box = sandbox({
    WW_VERIFY_MEMORY_BUDGET_GB: '9',
    WW_VERIFY_EST_IOS_GB: '1.5',
    WW_VERIFY_EST_METRO_GB: '1',
    WW_VERIFY_EST_IOS_BUILD_GB: '6',
  })
  const a = box.worktree('a')
  assert.ok((await child(box, claim(a))).key)
  const b = box.worktree('b')
  assert.ok((await child(box, claim(b))).key)
  const build = (wt, pid) =>
    `return L.tryAcquireBuild({ worktree: ${JSON.stringify(wt)}, platform: 'ios', fingerprint: 'f', pid: ${pid} })`
  const overBudget = await child(box, build(a, process.pid))
  assert.match(overBudget.wait, /memory budget: 5 GB in use \+ 6 GB/)
  await child(box, `return L.release(${JSON.stringify(b)}).length`)
  assert.deepEqual(await child(box, build(a, process.pid)), { ok: true })
  const second = await child(box, build(b, process.pid + 1))
  assert.match(second.wait, /1 of 1 build slots busy/)
  const third = await child(box, claim(b))
  assert.match(third.wait, /memory budget: 8.5 GB in use \+ 2.5 GB > 9 GB/)
  await child(box, `L.releaseBuild(${process.pid}); return true`)
  assert.ok((await child(box, claim(b))).key)
})

test('a request larger than the whole budget fails fast', async () => {
  const box = sandbox({ WW_VERIFY_MEMORY_BUDGET_GB: '2' })
  const started = Date.now()
  const r = await child(box, claim(box.worktree('big'), 10_000))
  assert.match(r.wait, /needs 4 GB but WW_VERIFY_MEMORY_BUDGET_GB is 2/)
  assert.ok(Date.now() - started < 5000)
})

const buildsFile = (box) => path.join(box.home, 'active-builds.json')
const build = (pid) =>
  `return L.tryAcquireBuild({ worktree: 'w', platform: 'ios', fingerprint: 'f', pid: ${pid} })`

test('a build slot held by a dead or silent pid is free at once', async () => {
  const box = sandbox()
  const now = Date.now()

  for (const holder of [
    { pid: 999999, startedAt: now, seenAt: now },
    { pid: process.pid, startedAt: now - 3600_000, seenAt: now - 10 * 60_000 },
  ]) {
    fs.writeFileSync(
      buildsFile(box),
      JSON.stringify([
        { ...holder, worktree: 'gone', platform: 'ios', fingerprint: 'x' },
      ])
    )
    assert.deepEqual(await child(box, build(process.pid + 1)), { ok: true })
    const left = JSON.parse(fs.readFileSync(buildsFile(box), 'utf8'))
    assert.deepEqual(
      left.map((b) => b.pid),
      [process.pid + 1]
    )
    fs.rmSync(buildsFile(box))
  }
})

test('a cached artifact never waits for a build slot', async () => {
  const box = sandbox()
  const now = Date.now()
  fs.writeFileSync(
    buildsFile(box),
    JSON.stringify([
      {
        pid: process.pid,
        worktree: 'other',
        platform: 'ios',
        fingerprint: 'x',
        startedAt: now,
        seenAt: now,
      },
    ])
  )
  const marker = path.join(box.home, 'cached')
  const started = Date.now()
  const result = await child(
    box,
    `let polls = 0
     return L.acquireBuild(
       { worktree: 'w', platform: 'android', fingerprint: 'f' },
       {
         waitMs: 20_000,
         pollMs: 100,
         onWait: () => polls++ === 2 && fs.writeFileSync(${JSON.stringify(marker)}, '1'),
         ready: () => fs.existsSync(${JSON.stringify(marker)}) && { path: 'cached.apk' },
       }
     )`
  )
  assert.deepEqual(result, { cached: { path: 'cached.apk' } })
  assert.ok(Date.now() - started < 5000)

  const instant = await child(
    box,
    `return L.acquireBuild({ worktree: 'w', platform: 'ios', fingerprint: 'f' },
       { waitMs: 20_000, ready: () => ({ path: 'cached.app' }) })`
  )
  assert.deepEqual(instant, { cached: { path: 'cached.app' } })
  assert.equal(JSON.parse(fs.readFileSync(buildsFile(box), 'utf8')).length, 1)
})

test('machines with 16 GB or less get the small policy; env vars win', async () => {
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([k]) => !k.startsWith('WW_VERIFY_'))
  )
  const policy = async (extra) => {
    const box = sandbox()
    box.env = { ...env, WW_VERIFY_HOME: box.home, ...extra }
    return child(
      box,
      'return { config: L.CONFIG, policy: L.POLICY, ram: L.RAM_GB }'
    )
  }
  const small = await policy({ WW_VERIFY_RAM_GB: '16', WW_VERIFY_SIMSLIM: '0' })
  assert.deepEqual(
    {
      budget: small.config.budgetGb,
      ios: small.config.max.ios,
      android: small.config.max.android,
      builds: small.config.maxBuilds,
      estIos: small.config.est.ios,
      idle: small.config.idleMin,
    },
    { budget: 16, ios: 2, android: 2, builds: 1, estIos: 3.4, idle: 15 }
  )
  assert.ok(
    Object.entries(small.policy).every(
      ([name, from]) => name === 'WW_VERIFY_SIMSLIM' || from === 'auto'
    )
  )
  const big = await policy({ WW_VERIFY_RAM_GB: '64', WW_VERIFY_SIMSLIM: '0' })
  assert.deepEqual(
    [big.config.budgetGb, big.config.max.android, big.config.idleMin],
    [45, 2, 30]
  )
  assert.equal(big.config.max.ios, 2)
  assert.equal(big.config.est.ios, 3.4)
  if (process.platform === 'darwin') {
    const slim = await policy({
      WW_VERIFY_RAM_GB: '16',
      WW_VERIFY_SIMSLIM: process.execPath,
    })
    assert.equal(slim.config.est.ios, 1.8)
    assert.equal(slim.policy.WW_VERIFY_SIMSLIM, 'env')
  }
  const overridden = await policy({
    WW_VERIFY_RAM_GB: '16',
    WW_VERIFY_MAX_ANDROID: '2',
    WW_VERIFY_MEMORY_BUDGET_GB: '11',
  })
  assert.equal(overridden.config.max.android, 2)
  assert.equal(overridden.config.budgetGb, 11)
  assert.equal(overridden.policy.WW_VERIFY_MAX_ANDROID, 'env')
  assert.equal(overridden.policy.WW_VERIFY_MEMORY_BUDGET_GB, 'env')
  assert.equal(overridden.policy.WW_VERIFY_LEASE_IDLE_MIN, 'auto')
})

test('only the development bundle id may be cached or installed', async () => {
  const box = sandbox()
  const app = (id) => {
    const dir = path.join(box.home, `${id}.app`)
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(
      path.join(dir, 'Info.plist'),
      `<?xml version="1.0" encoding="UTF-8"?><plist version="1.0"><dict><key>CFBundleIdentifier</key><string>${id}</string></dict></plist>`
    )
    return dir
  }
  const { assertDevArtifact } = await import(VERIFY)
  assert.doesNotThrow(() =>
    assertDevArtifact(app('com.leviwilkerson.jwtimedev'))
  )
  assert.throws(
    () => assertDevArtifact(app('com.leviwilkerson.jwtime')),
    /is com.leviwilkerson.jwtime, not com.leviwilkerson.jwtimedev; refusing/
  )
})

const upLike = (box, worktree, cache, builds) => `
  const wt = ${JSON.stringify(worktree)}
  const CACHE = ${JSON.stringify(cache)}
  const holdsLease = () => L.readLeases().some((l) => l.worktree === wt)
  let waiterHeldLease = false
  const r = await L.acquireBuild(
    { worktree: wt, platform: 'ios', fingerprint: 'same' },
    {
      waitMs: 20_000,
      pollMs: 100,
      ready: () => fs.existsSync(CACHE) && { path: CACHE },
      onWait: () => { waiterHeldLease ||= holdsLease() },
    }
  )
  let seen = null
  if (r.ok) {
    // While building, the other up waits to build and holds no lease.
    for (let i = 0; i < 40 && !seen; i++) {
      const s = L.snapshot()
      if (s.buildWaiters.length) seen = { buildWaiters: s.buildWaiters.length, leases: s.leases.length }
      else await sleep(50)
    }
    await sleep(1000)
    fs.appendFileSync(${JSON.stringify(builds)}, 'x')
    fs.writeFileSync(CACHE, 'app')
    L.releaseBuild()
  }
  const c = await L.claimLease(
    { worktree: wt, platform: 'ios', kind: 'iphone', pool, create },
    { waitMs: 20_000, pollMs: 100 }
  )
  await sleep(500)
  L.release(wt)
  return { built: Boolean(r.ok), cached: Boolean(r.cached), lease: Boolean(c.lease), waiterHeldLease, seen }
`

for (const budget of ['9', '8'])
  test(`two same-fingerprint ups build once and never deadlock (budget ${budget}, 1 iOS)`, async () => {
    const box = sandbox({
      WW_VERIFY_MEMORY_BUDGET_GB: budget,
      WW_VERIFY_MAX_IOS: '1',
      WW_VERIFY_EST_IOS_GB: '3.4',
      WW_VERIFY_EST_METRO_GB: '0.6',
      WW_VERIFY_EST_IOS_BUILD_GB: '6',
    })
    const cache = path.join(box.home, 'cached.app')
    const builds = path.join(box.home, 'builds-run')
    const results = await Promise.all(
      ['w1', 'w2'].map((name) =>
        child(box, upLike(box, box.worktree(name), cache, builds))
      )
    )
    assert.equal(fs.readFileSync(builds, 'utf8'), 'x', 'exactly one build')
    assert.deepEqual(results.map((r) => [r.built, r.cached, r.lease]).sort(), [
      [false, true, true],
      [true, false, true],
    ])
    assert.ok(results.every((r) => !r.waiterHeldLease))
    assert.deepEqual(results.find((r) => r.built).seen, {
      buildWaiters: 1,
      leases: 0,
    })
    assert.equal(box.lockFiles().length, 0)
  })

test('a device claim yields to an earlier build that waits for memory', async () => {
  const box = sandbox({
    WW_VERIFY_MEMORY_BUDGET_GB: '8',
    WW_VERIFY_MAX_ANDROID: '1',
    WW_VERIFY_EST_IOS_GB: '3.4',
    WW_VERIFY_EST_ANDROID_GB: '3.2',
    WW_VERIFY_EST_METRO_GB: '0.6',
    WW_VERIFY_EST_ANDROID_BUILD_GB: '6.5',
  })
  const holder = box.worktree('holder')
  assert.ok((await child(box, claim(holder))).key)
  const builder = child(
    box,
    `return L.acquireBuild(
       { worktree: ${JSON.stringify(box.worktree('builder'))}, platform: 'android', fingerprint: 'f' },
       { waitMs: 3000, pollMs: 100 }
     ).then((r) => r.wait ?? 'ok')`
  )
  await new Promise((r) => setTimeout(r, 600))
  const late = await child(box, claim(box.worktree('late'), 0, 'android'))
  assert.match(late.wait, /yielding memory to an earlier android build/)
  assert.match(
    await builder,
    /memory budget: 4 GB in use \+ 6.5 GB build > 8 GB; held by ios lease holder/
  )
})

const acquire = (worktree, platform = 'ios') =>
  `return L.tryAcquireBuild({ worktree: ${JSON.stringify(worktree)}, platform: '${platform}', fingerprint: 'f', pid: process.pid })`

test('a boot or build waits while live memory is short or under pressure', async () => {
  const at = (level) => sandbox({ WW_VERIFY_MEMORY_LEVEL: level })

  const box = at('30')
  assert.ok((await child(box, claim(box.worktree('a')))).key)
  assert.match(
    (await child(box, acquire(box.worktree('b')))).wait,
    /30% of memory free, under the 35% a build needs \(WW_VERIFY_MIN_FREE_PCT_BUILD\)/
  )
  const low = at('20')
  assert.match(
    (await child(low, claim(low.worktree('a')))).wait,
    /20% of memory free, under the 25% a device needs/
  )
  const warn = at('70,2')
  assert.match(
    (await child(warn, claim(warn.worktree('a')))).wait,
    /macOS reports memory pressure \(70% free\)/
  )
})

test('a cold boot waits for the previous boot to settle; a warm takeover does not', async () => {
  const box = sandbox({ WW_VERIFY_SETTLE_SEC: '60' })
  const [a, b, c] = ['a', 'b', 'c'].map((n) => box.worktree(n))
  assert.equal((await child(box, claim(a))).key, 'dev-1')
  assert.match(
    (await child(box, claim(b))).wait,
    /letting the ios boot for a settle before the next boot or build/
  )
  assert.match((await child(box, acquire(c))).wait, /letting the ios boot/)
  writeWarm(box, [{ key: 'dev-2', since: Date.now() }])
  fs.writeFileSync(
    box.pool,
    JSON.stringify([
      { key: 'dev-1', id: 'id-1', name: 'Device 1' },
      { key: 'dev-2', id: 'id-2', name: 'Device 2' },
    ])
  )
  assert.equal((await child(box, claim(b))).key, 'dev-2', 'warm, so no boot')
})

test('live memory pressure shuts one warm device down, then lets it settle', async () => {
  const box = sandbox({
    WW_VERIFY_MEMORY_LEVEL: '10',
    WW_VERIFY_SETTLE_SEC: '60',
  })
  const now = Date.now()
  writeWarm(box, [
    { key: 'warm-new', since: now },
    { key: 'warm-old', since: now - 60_000 },
  ])
  const got = await child(
    box,
    `const r = await L.claimLease(
       { worktree: ${JSON.stringify(box.worktree('a'))}, platform: 'ios', kind: 'iphone', pool, create },
       { waitMs: 0, shutdown: ${logShutdown(box)} }
     )
     return r.lease?.key ?? r.wait`
  )
  assert.match(got, /letting the shutdown of warm warm-old settle/)
  assert.deepEqual(shutdowns(box), ['warm-old'], 'only one, not the pool')
})

test('a device claim yields to an earlier build that waits on live memory', async () => {
  const box = sandbox({ WW_VERIFY_MEMORY_LEVEL: '30' })
  const builder = child(
    box,
    `return L.acquireBuild(
       { worktree: ${JSON.stringify(box.worktree('builder'))}, platform: 'ios', fingerprint: 'f' },
       { waitMs: 3000, pollMs: 100 }
     ).then((r) => r.wait ?? 'ok')`
  )
  await new Promise((r) => setTimeout(r, 600))
  const late = await child(box, claim(box.worktree('late')))
  assert.match(late.wait, /yielding memory to an earlier ios build for builder/)
  assert.match(await builder, /under the 35% a build needs/)
})

const warmFile = (box) => path.join(box.home, 'warm.json')
const readWarm = (box) =>
  fs.existsSync(warmFile(box))
    ? JSON.parse(fs.readFileSync(warmFile(box), 'utf8'))
    : []
const park = (worktree, force = false) => `
  const lease = L.readLeases().find((l) => l.worktree === ${JSON.stringify(worktree)})
  return L.parkWarm(lease, { force: ${force} })
`

const writeWarm = (box, entries) =>
  fs.writeFileSync(
    warmFile(box),
    JSON.stringify(
      entries.map((e) => ({ platform: 'ios', deviceName: e.key, ...e }))
    )
  )
const shutdownLog = (box) => path.join(box.home, 'shutdowns')
const shutdowns = (box) =>
  fs.existsSync(shutdownLog(box))
    ? fs.readFileSync(shutdownLog(box), 'utf8').trim().split('\n')
    : []
const logShutdown = (box) =>
  `async (w) => fs.appendFileSync(${JSON.stringify(shutdownLog(box))}, w.key + '\\n')`

test('a released device stays warm up to the cap and the next claim takes it first', async () => {
  const box = sandbox({ WW_VERIFY_WARM: '1' })
  const [a, b, c] = ['a', 'b', 'c'].map((n) => box.worktree(n))
  assert.equal((await child(box, claim(a))).key, 'dev-1')
  assert.equal((await child(box, claim(b))).key, 'dev-2')
  assert.equal(await child(box, park(a)), true)
  assert.equal(await child(box, park(b)), false, 'over WW_VERIFY_WARM')
  assert.deepEqual(
    readWarm(box).map((w) => w.key),
    ['dev-1']
  )
  assert.deepEqual(box.lockFiles(), ['dev-2.json'], 'b keeps its lease')
  const taken = await child(
    box,
    `const r = await L.claimLease(
       { worktree: ${JSON.stringify(c)}, platform: 'ios', kind: 'iphone', pool, create },
       { waitMs: 0 }
     )
     return { key: r.lease.key, warm: r.warm }`
  )
  assert.deepEqual(taken, { key: 'dev-1', warm: true })
  assert.deepEqual(readWarm(box), [])
  assert.equal(await child(box, park(b, true)), true, 'force ignores the cap')
})

test('parking refuses a device the memory budget has no room for', async () => {
  const box = sandbox({
    WW_VERIFY_MEMORY_BUDGET_GB: '8',
    WW_VERIFY_EST_IOS_GB: '3',
    WW_VERIFY_EST_METRO_GB: '1',
  })
  const a = box.worktree('a')
  assert.ok((await child(box, claim(a))).key)
  writeWarm(box, [
    { key: 'warm-x', since: Date.now() },
    { key: 'warm-y', since: Date.now() },
  ])
  assert.equal(await child(box, park(a)), false)
  assert.equal(box.lockFiles().length, 1, 'the caller shuts down and releases')
  writeWarm(box, [{ key: 'warm-x', since: Date.now() }])
  assert.equal(await child(box, park(a)), true)
})

test('a claim short of memory shuts warm devices down, oldest first', async () => {
  const box = sandbox({
    WW_VERIFY_MEMORY_BUDGET_GB: '8',
    WW_VERIFY_EST_IOS_GB: '3',
    WW_VERIFY_EST_METRO_GB: '1',
  })
  const now = Date.now()
  writeWarm(box, [
    { key: 'warm-new', since: now },
    { key: 'warm-old', since: now - 60_000 },
  ])
  const got = await child(
    box,
    `const r = await L.claimLease(
       { worktree: ${JSON.stringify(box.worktree('a'))}, platform: 'ios', kind: 'iphone', pool, create },
       { waitMs: 0, shutdown: ${logShutdown(box)} }
     )
     return r.lease?.key ?? r.wait`
  )
  assert.equal(got, 'dev-1')
  assert.deepEqual(shutdowns(box), ['warm-old'], 'one eviction frees enough')
  assert.deepEqual(
    readWarm(box).map((w) => w.key),
    ['warm-new']
  )
})

test('a build short of memory shuts warm devices down instead of waiting', async () => {
  const box = sandbox({
    WW_VERIFY_MEMORY_BUDGET_GB: '8',
    WW_VERIFY_EST_IOS_GB: '3',
    WW_VERIFY_EST_IOS_BUILD_GB: '6',
  })
  writeWarm(box, [{ key: 'warm-x', since: Date.now() }])
  const got = await child(
    box,
    `const r = await L.acquireBuild(
       { worktree: 'w', platform: 'ios', fingerprint: 'f' },
       { waitMs: 0, shutdown: ${logShutdown(box)} }
     )
     L.releaseBuild()
     return r.ok ?? r.wait`
  )
  assert.equal(got, true)
  assert.deepEqual(shutdowns(box), ['warm-x'])
  assert.deepEqual(readWarm(box), [])
})

test('warm devices past WW_VERIFY_WARM_HOURS are marked for shutdown', async () => {
  const box = sandbox({ WW_VERIFY_WARM_HOURS: '1' })
  const now = Date.now()
  writeWarm(box, [
    { key: 'fresh', since: now },
    { key: 'stale', since: now - 2 * 3600_000 },
  ])
  assert.deepEqual(
    await child(box, `return L.evictStaleWarm().map((w) => w.key)`),
    ['stale']
  )

  assert.deepEqual(
    await child(box, `return L.snapshot().warm.map((w) => w.key)`),
    ['fresh']
  )
})

test('WW_VERIFY_WARM_MIN keeps a device per platform running; only builds go below it', async () => {
  const box = sandbox({
    WW_VERIFY_WARM: '0',
    WW_VERIFY_WARM_MIN: '1',
    WW_VERIFY_WARM_HOURS: '1',
    WW_VERIFY_MEMORY_BUDGET_GB: '8',
    WW_VERIFY_EST_IOS_GB: '3',
    WW_VERIFY_EST_ANDROID_GB: '3',
    WW_VERIFY_EST_METRO_GB: '1',
    WW_VERIFY_EST_IOS_BUILD_GB: '6',
  })
  assert.deepEqual(await child(box, `return L.belowFloor()`), {
    ios: 1,
    android: 1,
  })
  const a = box.worktree('a')
  assert.ok((await child(box, claim(a))).key)
  assert.equal(await child(box, park(a)), true, 'parks below the floor')
  assert.deepEqual(await child(box, `return L.belowFloor()`), { android: 1 })

  const old = readWarm(box).map((w) => ({ ...w, since: 0 }))
  fs.writeFileSync(warmFile(box), JSON.stringify(old))
  assert.deepEqual(await child(box, `return L.evictStaleWarm()`), [])

  const android = (name) => `
    const r = L.tryClaim({ worktree: ${JSON.stringify(box.worktree(name))}, platform: 'android', kind: 'emulator',
      pool: () => [], create: () => ({ key: 'avd-${name}', id: '${name}', name: '${name}' }) })
    return r.lease?.key ?? r.wait ?? r.evict`
  assert.equal(await child(box, android('b')), 'avd-b', '3 warm + 4 <= 8')
  assert.match(await child(box, android('c')), /memory budget/)
  assert.equal(readWarm(box).length, 1)

  await child(
    box,
    `return L.release(${JSON.stringify(box.worktree('b'))}).length`
  )
  const built = await child(
    box,
    `const r = await L.acquireBuild(
       { worktree: 'w', platform: 'ios', fingerprint: 'f' },
       { waitMs: 0, shutdown: ${logShutdown(box)} }
     )
     L.releaseBuild()
     return r.ok ?? r.wait`
  )
  assert.equal(built, true)
  assert.deepEqual(shutdowns(box), ['dev-1'])
})

test('an orphaned build group is killed, its slot freed and its dirs removed', async () => {
  const box = sandbox()
  const wt = box.worktree('orphan')
  const dir = path.join(wt, '.verify/DerivedData')
  fs.mkdirSync(dir, { recursive: true })

  const group = spawn(
    '/bin/sh',
    ['-c', `perl -e 'setpgrp(0, 0); sleep 300' & sleep 300; echo ${wt}`],
    { detached: true, stdio: 'ignore' }
  )
  let compiler
  for (let i = 0; i < 50 && !compiler; i++) {
    await new Promise((r) => setTimeout(r, 100))
    compiler = spawnSync('pgrep', ['-P', String(group.pid), 'perl'], {
      encoding: 'utf8',
    }).stdout.trim()
  }
  assert.ok(compiler, 'the child in its own group started')
  const stranger = spawn('/bin/sh', ['-c', 'sleep 300; echo elsewhere'], {
    detached: true,
    stdio: 'ignore',
  })
  try {
    const now = Date.now()
    const entry = (pgid, worktree, dirs) => ({
      pid: 999999,
      pgid,
      worktree,
      platform: 'ios',
      fingerprint: 'f',
      dirs,
      startedAt: now,
      seenAt: now,
    })
    fs.writeFileSync(
      buildsFile(box),
      JSON.stringify([entry(group.pid, wt, [dir])])
    )
    const before = await child(box, build(process.pid))
    assert.match(before.wait, /1 of 1 build slots busy/)
    const reaped = await child(
      box,
      `return (await L.reapBuilds()).map((b) => b.pgid)`
    )
    assert.deepEqual(reaped, [group.pid])
    assert.throws(() => process.kill(-group.pid, 0), /ESRCH/)
    assert.throws(() => process.kill(Number(compiler), 0), /ESRCH/)
    assert.ok(!fs.existsSync(dir))
    assert.deepEqual(await child(box, build(process.pid)), { ok: true })

    fs.writeFileSync(
      buildsFile(box),
      JSON.stringify([entry(stranger.pid, wt, [])])
    )
    await child(box, `return (await L.reapBuilds()).length`)
    assert.equal(stranger.exitCode, null)
    assert.equal(stranger.signalCode, null)
  } finally {
    for (const p of [group, stranger])
      try {
        process.kill(-p.pid, 'SIGKILL')
      } catch {}
  }
})

test('the install record is cleared before installing and set only after', async () => {
  const box = sandbox()
  const installs = path.join(box.home, 'installs.json')
  fs.writeFileSync(installs, JSON.stringify({ dev: { fingerprint: 'old' } }))
  const verify = (installHash) => `
    const V = await import(${JSON.stringify(VERIFY)})
    const read = () => JSON.parse(fs.readFileSync(${JSON.stringify(installs)}, 'utf8')).dev ?? null
    let during
    try {
      V.installRecorded('dev', { fingerprint: 'new', hash: 'h', artifact: 'a.app' }, {
        install: () => { during = read() },
        installedHash: () => ${JSON.stringify(installHash)},
        name: 'Device',
      })
    } catch (error) {
      return { during, after: read(), error: error.message }
    }
    return { during, after: read() }
  `
  const failed = await child(box, verify('other'))
  assert.equal(failed.during, null)
  assert.equal(failed.after, null)
  assert.match(failed.error, /does not run the binary just installed/)
  const ok = await child(box, verify('h'))
  assert.equal(ok.during, null)
  assert.equal(ok.after.fingerprint, 'new')
  assert.equal(ok.after.hash, 'h')
})

test('androidUnlockStep: storage first, then the lock screen', async () => {
  const { androidUnlockStep } = await import(VERIFY)
  const showing = 'isKeyguardShowing=true'
  const hidden = 'isKeyguardShowing=false'
  assert.equal(androidUnlockStep('State: BOOTING', showing), 'storage')
  assert.equal(androidUnlockStep('State: RUNNING_LOCKED', showing), 'storage')
  assert.equal(androidUnlockStep('State: RUNNING_UNLOCKING', hidden), 'storage')
  assert.equal(androidUnlockStep('', ''), 'storage')
  assert.equal(
    androidUnlockStep('State: RUNNING_UNLOCKED', showing),
    'keyguard'
  )
  assert.equal(androidUnlockStep('State: RUNNING_UNLOCKED', hidden), null)
})

test('openApp: recovers a stale session or a daemon cut off from simulators, else fails at once', async () => {
  const { openApp } = await import(VERIFY)
  const unreachable =
    'Error Domain=NSPOSIXErrorDomain Code=61 "Connection refused" UserInfo={NSLocalizedDescription=Unable to lookup com.apple.CoreSimulator.CoreSimulatorService'
  const harness = (results, { reachable = true, running = false } = {}) => {
    const calls = []
    return {
      calls,
      io: {
        open: () => {
          calls.push('open')
          return results.shift()
        },
        closeSession: () => calls.push('close'),
        simulatorsReachable: () => reachable,
        restartDaemon: () => calls.push('restart'),
        appRunning: async () => running,
        log: () => {},
      },
    }
  }
  const ok = { status: 0, stdout: '', stderr: '' }
  const failed = (stderr) => ({ status: 1, stdout: '', stderr })
  const iphone = { platform: 'ios', name: 'WW Verify iPhone 1' }

  const first = harness([ok])
  await openApp(iphone, first.io)
  assert.deepEqual(first.calls, ['open'])

  const daemon = harness([failed(unreachable), ok])
  await openApp(iphone, daemon.io)
  assert.deepEqual(daemon.calls, ['open', 'restart', 'open'])

  const shell = harness([failed(unreachable)], { reachable: false })
  await assert.rejects(openApp(iphone, shell.io), /CoreSimulator/)
  assert.deepEqual(
    shell.calls,
    ['open'],
    'no restart when this shell is cut off too'
  )

  const session = harness([
    failed(
      'Session already active. Close it first or pass a new --session name.'
    ),
    ok,
  ])
  await openApp(iphone, session.io)
  assert.deepEqual(session.calls, ['open', 'close', 'open'])

  const other = harness([
    failed('APP_NOT_INSTALLED: com.leviwilkerson.jwtimedev'),
  ])
  await assert.rejects(openApp(iphone, other.io), /APP_NOT_INSTALLED/)
  assert.deepEqual(other.calls, ['open'])

  const running = harness([failed('COMMAND_FAILED')], { running: true })
  await openApp(iphone, running.io)

  const sandboxed = harness([
    failed('simctl[55248] CoreSimulatorService connection became invalid.'),
    ok,
  ])
  await openApp(iphone, sandboxed.io)
  assert.deepEqual(sandboxed.calls, ['open', 'restart', 'open'])

  const android = harness([failed(unreachable)])
  await assert.rejects(
    openApp({ platform: 'android', name: 'ww-verify-1' }, android.io)
  )
  assert.deepEqual(android.calls, ['open'])
})

test('actsOnRef: ref commands skip the open that would expire their ref', async () => {
  const { actsOnRef } = await import(VERIFY)
  assert.equal(actsOnRef(['press', '@e12']), true)
  assert.equal(actsOnRef(['press', '@e12~s174355', '--settle']), true)
  assert.equal(actsOnRef(['fill', '@e8', 'sync']), true)
  assert.equal(actsOnRef(['press', 'label="Help Center"']), false)
  assert.equal(actsOnRef(['press', '187', '458']), false)
  assert.equal(actsOnRef(['press', '@a4']), false)
  assert.equal(actsOnRef(['snapshot', '-i']), false)
})

test('fastAppearanceCommand routes dark/light directly to simctl or adb', async () => {
  const { fastAppearanceCommand } = await import(VERIFY)
  assert.deepEqual(
    fastAppearanceCommand('ios', 'UDID-1', ['settings', 'appearance', 'dark']),
    ['xcrun', ['simctl', 'ui', 'UDID-1', 'appearance', 'dark']]
  )
  assert.deepEqual(
    fastAppearanceCommand('ios', 'UDID-1', ['settings', 'appearance', 'light']),
    ['xcrun', ['simctl', 'ui', 'UDID-1', 'appearance', 'light']]
  )
  assert.deepEqual(
    fastAppearanceCommand('android', 'emulator-5580', [
      'settings',
      'appearance',
      'dark',
    ]),
    ['adb', ['-s', 'emulator-5580', 'shell', 'cmd', 'uimode', 'night', 'yes']]
  )
  assert.deepEqual(
    fastAppearanceCommand('android', 'emulator-5580', [
      'settings',
      'appearance',
      'light',
    ]),
    ['adb', ['-s', 'emulator-5580', 'shell', 'cmd', 'uimode', 'night', 'no']]
  )
  assert.equal(
    fastAppearanceCommand('ios', 'UDID-1', ['settings', 'appearance', 'auto']),
    null
  )
  assert.equal(fastAppearanceCommand('ios', 'UDID-1', ['snapshot', '-i']), null)
})

test('needsEagerSession skips redundant open when session is active or command uses fast path', async () => {
  const { SESSION_MISSING, needsEagerSession } = await import(VERIFY)
  const iphone = {
    devices: { ios: { id: 'UDID-1', kind: 'iphone' } },
    sessions: { ios: 'UDID-1' },
  }
  const ipad = {
    devices: { ios: { id: 'UDID-2', kind: 'ipad' } },
    sessions: {},
  }
  assert.equal(needsEagerSession(iphone, 'ios', ['snapshot', '-i']), false)
  assert.equal(
    needsEagerSession({ devices: iphone.devices, sessions: {} }, 'ios', [
      'snapshot',
      '-i',
    ]),
    true
  )
  assert.equal(
    needsEagerSession(
      { devices: iphone.devices, sessions: { ios: 'OLD-UDID' } },
      'ios',
      ['snapshot', '-i']
    ),
    true
  )
  assert.equal(
    needsEagerSession({ devices: iphone.devices, sessions: {} }, 'ios', [
      'settings',
      'appearance',
      'dark',
    ]),
    false
  )
  assert.equal(
    needsEagerSession(ipad, 'ios', ['snapshot', '-i'], { hasAxe: true }),
    false
  )
  assert.equal(
    needsEagerSession(ipad, 'ios', ['snapshot', '-i'], { hasAxe: false }),
    true
  )
  assert.equal(SESSION_MISSING.test('SESSION_NOT_FOUND: wwv-abc-ios'), true)
  assert.equal(SESSION_MISSING.test('No active session'), true)
  assert.equal(SESSION_MISSING.test('Selector did not match'), false)
})

function fakeEmulator({
  storage = true,
  keyguard = true,
  ignoredPins = 0,
  pin = '1111',
} = {}) {
  const calls = []
  let typed = ''
  const shell = (...args) => {
    const call = args.join(' ')
    calls.push(call)
    if (call === 'dumpsys user')
      return `State: ${storage ? 'RUNNING_LOCKED' : 'RUNNING_UNLOCKED'}`
    if (call === 'dumpsys window') return `isKeyguardShowing=${keyguard}`
    if (call.startsWith('locksettings verify --old ')) {
      if (args[3] !== pin) return `Old password '${args[3]}' didn't match`
      storage = false
      return 'Lock credential verified successfully'
    }
    if (args[0] === 'input' && args[1] === 'text') typed = args[2]
    if (call === 'input keyevent 66') {
      if (ignoredPins > 0) ignoredPins--
      else if (!storage && typed === pin) keyguard = false
      typed = ''
    }
    return ''
  }
  return { calls, shell, sleep: async () => {} }
}

const pinTyped = (calls) => calls.filter((c) => c === 'input text 1111').length

test('unlockAndroid unlocks a cold-booted emulator whose lock screen drops the first PIN', async () => {
  const { unlockAndroid } = await import(VERIFY)
  const emulator = fakeEmulator({ ignoredPins: 1 })
  assert.equal(await unlockAndroid('emulator-5580', emulator), true)
  assert.equal(
    emulator.calls.filter((c) => c.startsWith('locksettings')).length,
    1
  )
  assert.equal(pinTyped(emulator.calls), 2)
  assert.ok(
    emulator.calls.indexOf('locksettings verify --old 1111') <
      emulator.calls.indexOf('input text 1111')
  )
})

test('unlockAndroid clears a lock screen over an unlocked user', async () => {
  const { unlockAndroid } = await import(VERIFY)
  const emulator = fakeEmulator({ storage: false })
  assert.equal(await unlockAndroid('emulator-5580', emulator), true)
  assert.ok(!emulator.calls.some((c) => c.startsWith('locksettings')))
  assert.deepEqual(emulator.calls.slice(2, 6), [
    'input keyevent KEYCODE_WAKEUP',
    'wm dismiss-keyguard',
    'input text 1111',
    'input keyevent 66',
  ])
})

test('unlockAndroid leaves an unlocked emulator alone', async () => {
  const { unlockAndroid } = await import(VERIFY)
  const emulator = fakeEmulator({ storage: false, keyguard: false })
  assert.equal(await unlockAndroid('emulator-5580', emulator), false)
  assert.deepEqual(emulator.calls, ['dumpsys user', 'dumpsys window'])
})

test('unlockAndroid stops at a wrong PIN without typing it', async () => {
  const { unlockAndroid } = await import(VERIFY)
  const emulator = fakeEmulator({ pin: '2222' })
  await assert.rejects(
    unlockAndroid('emulator-5580', emulator),
    /rejected the screen-lock PIN 1111/
  )
  assert.equal(pinTyped(emulator.calls), 0)
})

test('unlockAndroid fails when the lock screen never takes the PIN', async () => {
  const { unlockAndroid } = await import(VERIFY)
  await assert.rejects(
    unlockAndroid('emulator-5580', fakeEmulator({ ignoredPins: Infinity })),
    /still locked \(keyguard\)/
  )
})

test('monkey: popups the app owns are its focus; other windows are not', async () => {
  const { androidFocus, focusIsOurs, isStuck } = await import(MONKEY)
  const app =
    'mFocusedApp=ActivityRecord{1a u0 com.leviwilkerson.jwtimedev/.MainActivity t9}'
  assert.ok(
    focusIsOurs(
      `mCurrentFocus=Window{2b u0 com.leviwilkerson.jwtimedev/com.leviwilkerson.jwtimedev.MainActivity}\n${app}`
    )
  )
  assert.ok(
    focusIsOurs(`mCurrentFocus=Window{3c u0 PopupWindow:4f3e2d1}\n${app}`)
  )
  assert.ok(focusIsOurs(`mCurrentFocus=null\n${app}`))
  assert.equal(
    androidFocus(`mCurrentFocus=Window{3c u0 PopupWindow:4f3e2d1}\n${app}`),
    'popup'
  )
  assert.ok(
    !focusIsOurs(`mCurrentFocus=Window{4d u0 NotificationShade}\n${app}`)
  )
  assert.ok(
    !focusIsOurs(
      'mCurrentFocus=Window{5e u0 com.google.android.apps.nexuslauncher/com.google.android.apps.nexuslauncher.NexusLauncherActivity}\nmFocusedApp=ActivityRecord{6f u0 com.google.android.apps.nexuslauncher/.NexusLauncherActivity t1}'
    )
  )
  assert.ok(
    !focusIsOurs(
      `mCurrentFocus=Window{7a u0 com.google.android.gms/com.google.android.location.settings.LocationOffWarningActivity}\n${app}`
    )
  )
  assert.ok(!isStuck(10, 40))
  assert.ok(isStuck(11, 40))
})

test('monkey: a run that cannot reach the app fails as stuck', async () => {
  const { runMonkey } = await import(MONKEY)
  const outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wwv-monkey-'))
  homes.push(outDir)
  const launcher =
    'mCurrentFocus=Window{1 u0 com.google.android.apps.nexuslauncher/x.Launcher}\nmFocusedApp=ActivityRecord{2 u0 com.google.android.apps.nexuslauncher/x.Launcher t1}'
  const calls = []
  const { summary } = await runMonkey({
    platform: 'android',
    device: { id: 'emulator-0' },
    steps: 40,
    seed: 1,
    scenario: 'pioneer',
    eval: async () => ({ errors: 0 }),
    agentDevice: () => ({ stdout: '{}', stderr: '' }),
    shot: () => 'shot.png',
    sleep: async () => {},
    relaunch: async () => calls.push('relaunch'),
    run: (cmd, args) => {
      calls.push(args.join(' '))
      return { stdout: args.join(' ').includes('dumpsys') ? launcher : '' }
    },
    outDir,
    root: outDir,
  })
  assert.equal(summary.ok, false)
  assert.equal(summary.failure.kind, 'stuck')
  assert.equal(summary.actions, 0)
  assert.equal(summary.refocused, 11)
  assert.equal(calls[0], 'relaunch', 'each run starts from a relaunch')
  assert.ok(
    calls.some((c) => c.endsWith('input keyevent 4')),
    'stuck runs press back'
  )
})

test('iOS verify builds cap xcodebuild parallelism with -jobs', async () => {
  const { buildSteps } = await import(VERIFY)
  const [, xcode] = buildSteps('ios')
  const idx = xcode.indexOf('-jobs')
  assert.ok(idx !== -1, 'expected -jobs flag in xcodebuild args')
  const jobs = Number(xcode[idx + 1])
  assert.ok(Number.isInteger(jobs) && jobs >= 2 && jobs <= 6)
})

test('shutdown pressure eviction uses WW_VERIFY_SHUTDOWN_SETTLE_SEC instead of full boot settle', async () => {
  const box = sandbox({
    WW_VERIFY_MEMORY_LEVEL: '10',
    WW_VERIFY_SETTLE_SEC: '60',
    WW_VERIFY_SHUTDOWN_SETTLE_SEC: '0.05',
  })
  writeWarm(box, [{ key: 'warm-old', since: Date.now() - 60_000 }])
  const first = await child(
    box,
    `const r = await L.claimLease(
       { worktree: ${JSON.stringify(box.worktree('a'))}, platform: 'ios', kind: 'iphone', pool, create },
       { waitMs: 0, shutdown: ${logShutdown(box)} }
     )
     return r.wait`
  )
  assert.match(first, /letting the shutdown of warm warm-old settle/)
  await new Promise((r) => setTimeout(r, 80))
  const second = await child(
    box,
    `const r = await L.claimLease(
       { worktree: ${JSON.stringify(box.worktree('a'))}, platform: 'ios', kind: 'iphone', pool, create },
       { waitMs: 0 }
     )
     return r.wait`
  )
  assert.match(second, /under the 25% a device needs/)
})
