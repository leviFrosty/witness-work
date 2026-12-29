import type { Props } from '../types'

function refreshRate(ticks: number[]) {
  ticks.sort((left, right) => left - right)
  const typical = ticks[Math.floor(ticks.length * 0.2)]
  let elapsed = 0
  let count = 0
  for (const interval of ticks) {
    if (interval > typical * 1.25) break
    if (interval >= typical * 0.75) {
      elapsed += interval
      count++
    }
  }
  return Math.round((1000 * count) / elapsed)
}

export class Cadence {
  tier: number
  private peak = 0
  private slow = 0
  private stable = 0
  private next?: number
  private tick?: number
  private last?: number
  private start = 0
  private warmupUntil?: number
  private ticks: number[] = []
  private frames: number[] = []
  private gpuTime = 0
  private gpuCount = 0

  constructor(
    private profile: string,
    private limit: number,
    initialAutoTier = 2,
    private warmupMs = 0
  ) {
    this.tier =
      profile === 'low'
        ? 0
        : profile === 'medium'
          ? 1
          : profile === 'high'
            ? 2
            : Math.max(0, Math.min(2, initialAutoTier))
  }

  due(now: number) {
    if (this.tick !== undefined) {
      const delta = now - this.tick
      if (delta <= 0) return false
      if (delta >= 1000) {
        this.reset(now)
        this.last = undefined
        this.next = undefined
      } else this.ticks.push(delta)
    }
    this.tick = now
    if (!this.limit) return true
    const next = this.next ?? now
    if (now + 0.5 < next) return false
    const period = 1000 / this.limit
    this.next = (now - next >= period ? now : next) + period
    return true
  }

  private reset(now: number) {
    this.start = now
    this.ticks.length = 0
    this.frames.length = 0
    this.gpuCount = this.gpuTime = 0
  }

  record(now: number, gpuMs: number | undefined, report?: Props['onStats']) {
    const last = this.last
    this.last = now
    if (last === undefined) {
      if (this.warmupMs > 0) this.warmupUntil = now + this.warmupMs
      return this.reset(now)
    }
    this.frames.push(now - last)
    if (gpuMs !== undefined) {
      this.gpuTime += gpuMs
      this.gpuCount++
    }
    const elapsed = now - this.start
    if (elapsed < 1000) return
    this.peak = Math.max(this.peak, refreshRate(this.ticks))
    const targetFps = this.limit ? Math.min(this.limit, this.peak) : this.peak
    const fps = (1000 * this.frames.length) / elapsed
    const gpu = this.gpuCount ? this.gpuTime / this.gpuCount : undefined
    if (report) {
      const history = this.frames.slice(-48)
      this.frames.sort((left, right) => left - right)
      report({
        nativeEvent: {
          backend: 'webgl2',
          targetFps,
          fps,
          frame: 1000 / fps,
          p99: this.frames[Math.ceil(this.frames.length * 0.99) - 1],
          history,
          ...(gpu === undefined ? {} : { gpu }),
          tier: this.tier,
          traced: false,
        },
      })
    }
    if (
      this.profile === 'auto' &&
      (this.warmupUntil === undefined || now >= this.warmupUntil)
    ) {
      const ratio = fps / targetFps
      const load = ((gpu ?? 0) * targetFps) / 1000
      this.slow = ratio < 0.89 || load > 0.86 ? this.slow + 1 : 0
      this.stable = ratio > 0.97 && load < 0.55 ? this.stable + 1 : 0
      if (this.slow >= 2 || this.stable >= 12) {
        this.tier = Math.max(
          0,
          Math.min(2, this.tier + (this.slow >= 2 ? -1 : 1))
        )
        this.slow = this.stable = 0
      }
    }
    this.reset(now)
  }
}
