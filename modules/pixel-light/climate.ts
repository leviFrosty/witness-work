import type { Props } from './types'

type Settings = Props['settings']

function smooth(lower: number, upper: number, value: number) {
  const fraction = Math.min(1, Math.max(0, (value - lower) / (upper - lower)))
  return fraction * fraction * (3 - 2 * fraction)
}

function noise(index: number, salt: number) {
  let bits = Math.imul(index, 7919) + salt
  bits = Math.imul(bits ^ (bits >>> 16), 0x7feb352d)
  bits = Math.imul(bits ^ (bits >>> 15), 0x846ca68b)
  return ((bits ^ (bits >>> 16)) & 65535) / 65536
}

function lightning(seconds: number) {
  const slot = Math.floor(seconds / 18)
  if (noise(slot, 71) <= 0.24) return 0
  const age = seconds - slot * 18 - (2 + 10 * noise(slot, 73))
  return (
    (0.24 + 0.19 * noise(slot, 79)) *
    smooth(0, 0.18, age) *
    (1 - smooth(0.18, 1.6, age))
  )
}

function front(
  seconds: number,
  { weather, season, still }: Settings,
  morning: number
) {
  function drift(duration: number, salt: number) {
    const position = seconds / duration
    const index = Math.floor(position)
    const start = noise(index, salt)
    return (
      start + smooth(0, 1, position - index) * (noise(index + 1, salt) - start)
    )
  }
  let wet = 0,
    storm = 0,
    fog = 0,
    clouds = 0
  let snow = false
  switch (weather) {
    case 'auto': {
      const bias =
        season === 'winter' ? 0.1 : season === 'summer' ? -0.1 : 0.025
      const moisture = 0.68 * drift(239, 17) + 0.32 * drift(83, 23) + bias
      clouds = smooth(0.19, 0.72, moisture)
      wet = smooth(0.51, 0.71, moisture) * (0.67 + 0.33 * drift(37, 13))
      snow = season === 'winter' && wet > 0
      storm = wet * smooth(0.58, 0.9, drift(137, 29))
      const bank =
        drift(179, 31) + 0.22 * morning + (season === 'autumn' ? 0.1 : 0)
      fog = 0.8 * smooth(0.62, 1, bank) * (1 - wet)
      break
    }
    case 'fog':
      clouds = 0.45 + 0.25 * drift(71, 37)
      fog = 0.72 + 0.28 * drift(53, 41)
      break
    case 'cloudy':
      clouds = 0.71 + 0.29 * drift(97, 43)
      break
    case 'rain':
    case 'snow':
    case 'thunder':
    case 'blizzard': {
      const violent = weather === 'thunder' || weather === 'blizzard'
      const squall = drift(37, 13)
      snow = weather === 'snow' || weather === 'blizzard'
      wet = violent ? 0.85 + 0.15 * squall : 0.58 + 0.42 * squall
      storm = violent ? wet : 0
      clouds = violent ? 1 : 0.7 + 0.3 * drift(73, 47)
      break
    }
  }
  fog += wet * (snow ? 0.15 + 0.37 * storm : 0.09 + 0.15 * storm)
  let wind = 0,
    flash = 0
  if (!still && weather !== 'off') {
    const bearing = 2 * smooth(0.32, 0.68, drift(149, 53)) - 1
    const gust = 0.6 * drift(7.3, 59) + 0.4 * drift(2.7, 61)
    const force =
      (season === 'autumn' ? 0.29 : 0.19) + 0.15 * clouds + 0.56 * storm
    wind = bearing * force * (0.45 + 0.55 * gust) * (1 - 0.45 * fog)
    if (storm > 0 && !snow) flash = storm * lightning(seconds)
  }
  return { wet, storm, snow, flash, wind, fog, clouds }
}

type Front = ReturnType<typeof front>

function transition(from: Front, next: Front, elapsed: number) {
  const weight = smooth(0, 4, elapsed)
  const mix = (key: 'wet' | 'storm' | 'wind' | 'fog' | 'clouds') =>
    from[key] + weight * (next[key] - from[key])
  const phase = weight < 0.5 ? from : next
  const precipitation = (key: 'wet' | 'storm') =>
    from.snow === next.snow ? mix(key) : phase[key] * Math.abs(2 * weight - 1)
  return {
    wet: precipitation('wet'),
    storm: precipitation('storm'),
    snow: phase.snow,
    flash: next.flash * weight,
    wind: mix('wind'),
    fog: mix('fog'),
    clouds: mix('clouds'),
  }
}

function sky(light: Float32Array, settings: Settings, date: Date) {
  const { season, time, still, weather } = settings
  const halfDay = season === 'summer' ? 7 : season === 'winter' ? 5 : 6
  const noon = 12.5
  const seconds = date.getTime() / 1000
  let hour = date.getHours() + (date.getMinutes() + (seconds % 60) / 60) / 60
  if (time === 'dawn') hour = noon - halfDay + 0.1
  if (time === 'day') hour = noon
  if (time === 'dusk') hour = noon + halfDay - 0.1
  if (time === 'night') hour = 23
  const lunations = (seconds - 947182440) / (29.53059 * 86400)
  const phase = Math.min(1 - 2 ** -24, lunations - Math.floor(lunations))
  const moonlight = 0.055 + 0.065 * (1 - Math.cos(phase * 2 * Math.PI))
  const offset = hour - noon
  const altitude = halfDay - Math.abs(offset)
  const daylight = smooth(-1.15, 1.25, altitude)
  const golden =
    smooth(-0.95, 0.05, altitude) * (1 - smooth(0.15, 1.8, altitude))
  const sunlight = 0.78 + 0.22 * smooth(0, 4, altitude)
  const slope = 0.865 + 0.255 * Math.sin((offset * Math.PI) / 12)
  const animation = weather === 'off' ? (still ? 4 : 3) : still ? 1 : 2
  light.set(
    [
      moonlight + (sunlight - moonlight) * daylight,
      Math.round(slope * 256) / 256,
      daylight,
      83,
    ],
    4
  )
  light.set([hour, phase, golden, animation], 32)
  light[31] =
    season === 'summer'
      ? 1
      : season === 'autumn'
        ? 2
        : season === 'winter'
          ? 3
          : 0
  return front(
    seconds,
    settings,
    1 - smooth(0, 2.8, Math.abs(offset + halfDay))
  )
}

function lampTint(light: Float32Array, optics: Uint8Array) {
  let red = 0,
    green = 0,
    blue = 0,
    decor = false
  for (let index = 0; index < optics.length; index += 4) {
    if ((optics[index + 3] & 7) === 4) {
      red += optics[index]
      green += optics[index + 1]
      blue += optics[index + 2]
    } else if (optics[index] | optics[index + 1] | optics[index + 2])
      decor = true
  }
  const peak = Math.max(red, green, blue)
  light.set(
    peak
      ? [red, green, blue].map((channel) => 0.1 + 0.9 * (channel / peak) ** 2)
      : [1, 0.53, 0.19],
    20
  )
  return decor
}

export class RoomUniforms {
  private readonly light = new Float32Array(36)
  private readonly flags = new Uint32Array(this.light.buffer, 64, 4)
  private mask?: Uint8Array
  private optics?: Uint8Array
  private decor = false
  private clock = Math.random() * 500
  private lastTick?: number
  private previous?: Settings
  private current?: Front
  private fading?: { from: Front; start: number }
  private nextSample = 0

  sample(
    settings: Settings,
    tier: number,
    now: number,
    mask: Uint8Array,
    optics: Uint8Array
  ) {
    const { light, previous } = this
    if (mask !== this.mask) {
      let back = 62
      for (const layer of mask)
        if (layer >= 4 && layer < back + 4) back = layer - 4
      light[24] = back < 62 ? Math.max(0, back - 2) : 0
      this.mask = mask
    }
    if (optics !== this.optics) {
      this.decor = lampTint(light, optics)
      this.optics = optics
    }
    const { still, weather, effects } = settings
    if (
      previous?.still !== still ||
      previous.time !== settings.time ||
      previous.season !== settings.season
    ) {
      this.current = this.fading = undefined
    } else if (previous.weather !== weather) {
      this.fading =
        this.current &&
        !still &&
        weather !== 'off' &&
        previous.weather !== 'off'
          ? { from: this.current, start: now }
          : undefined
      this.current = undefined
    }
    if (!this.current || now >= this.nextSample) {
      const next = sky(light, settings, new Date())
      if (this.fading && now - this.fading.start >= 4) this.fading = undefined
      const current = (this.current = this.fading
        ? transition(this.fading.from, next, now - this.fading.start)
        : next)
      light.set(
        [current.wet, current.storm, Number(current.snow), current.flash],
        8
      )
      light.set([current.wind, current.fog, current.clouds], 28)
      this.nextSample =
        now + (current.flash > 0 ? 0 : weather === 'off' ? 1 : 0.05)
    }
    if (!still && this.lastTick !== undefined)
      this.clock += Math.min(0.1, now - this.lastTick)
    this.lastTick = now
    this.previous = settings
    light[0] = settings.lampX
    light[1] = settings.lampY
    light[2] = settings.flame
    light[3] = still ? 0 : this.clock
    light[12] = still ? 0 : tier === 2 ? 0.64 : 0.35
    light[13] = settings.lampHeight
    light[14] = 22
    light[15] = 8
    this.flags[0] = tier
    this.flags[1] =
      tier === 0 ? effects & 563 : this.decor ? effects : effects & ~256
    this.flags[3] = settings.debug
    light[23] = Number(settings.openFlame)
    light[25] = settings.sourceRadius
    light[26] = settings.beam
    light[27] = settings.pulse
    return light
  }
}
