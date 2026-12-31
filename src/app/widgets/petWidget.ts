import moment from 'moment'
import { hashBuffer, type PixelBuffer, type Viewport } from '@/lib/pixelArt'
import i18n, { type TranslationKey } from '@/lib/locales'
import { contentHash } from '@/lib/contentHash'
import { formatMonthDayCompact } from '@/lib/dates'
import { formatMinutesCompact } from '@/lib/minutes'
import { formatNumber } from '@/lib/numbers'
import { petSeed } from '@/features/pet/lib/sceneInput'
import {
  lightWidgetScene,
  type SnapshotRoom,
  type WidgetGraphics,
} from '@/app/widgets/petWidgetLight'
import type {
  GiftKind,
  PetMood,
  PetRecord,
  PetRoomRecord,
  PetRoomSettings,
  Season,
  SignId,
  TimeOfDay,
} from '@/types/pet'
import {
  composeScene,
  cropScene,
  DEMO_SIGN_DATA,
  particles as petParticles,
  resolveRoom,
  SCENE_W,
  isBigHat,
  VIEW_PET_SQUARE,
  VIEW_PET_TALL_HAT,
  VIEW_WIDGET_LARGE,
  type Particle,
  type ParticleState,
  type SceneInput,
} from '@/features/pet/art'
import { daysBetween, localDayKey } from '@/features/pet/lib/dayKeys'
import { shouldShowRainbow } from '@/features/pet/lib/eggs'
import { pendingGift } from '@/features/pet/lib/gifts'
import { lampLevel } from '@/features/pet/lib/lamp'
import {
  MAX_HEARTS,
  MONTHLY_HOLD_MAX_DAYS,
  QUIET_DAYS_UNTIL_DEATH,
  type HeartsPace,
  type PetLife,
} from '@/features/pet/lib/life'
import { resolveWindow } from '@/features/pet/lib/liveWindow'
import { petLifeAhead } from '@/features/pet/lib/petInputs'
import { readPet, readRoom } from '@/features/pet/lib/records'
import { petDisplayName, speciesName } from '@/features/pet/lib/names'
import type { SignData } from '@/features/pet/art'

export type PetWidgetEntryStatus = {
  lampLevel: number

  signLine: string | null

  accessibilityLabel: string
}

export type PetWidgetEntry = {
  date: number

  small: string
  medium: string
  large: string

  hearts: number
  dead: boolean
  gold: boolean

  status: PetWidgetEntryStatus
}

export type PetWidgetSnapshot = {
  name: string

  accessibilityLabel: string

  hearts: number
  dead: boolean
  gold: boolean
  lampLevel: number
  signLine: string | null

  entries: PetWidgetEntry[]
}

export const PET_TIMELINE_HOURS = 48

export const PET_TIMELINE_DAYS =
  MONTHLY_HOLD_MAX_DAYS + QUIET_DAYS_UNTIL_DEATH + 1

export const PET_TIMELINE_MAX_ENTRIES = 12

export const WINDOW_BOUNDARY_HOURS = [6, 9, 17, 20] as const

const SILL_KEEPSAKES = 5
const SKY_REFRESH_MS = 15 * 60_000

export const PET_WIDGET_RENDER_VERSION = 2

export type PetWidgetEncoder = (buffer: PixelBuffer) => string | null

export type PetSignValues = {
  sign: SignData

  nextPlanDate: Date | null
}

export type PetWidgetInput = {
  pet: PetRecord | null

  room: PetRoomRecord | null

  roomDefaults: PetRoomSettings

  activeDays: ReadonlySet<string>

  heartsPace: (month: string) => HeartsPace

  graphics?: WidgetGraphics
  regionalWeather?: string
  hatGrowth?: number
  daysOut?: ReadonlySet<string>

  signAt: (at: Date) => PetSignValues

  regionCode: string | null
}

export type PetWidgetState = {
  hearts: number
  dead: boolean
  gold: boolean
  mood: PetMood
  asleep: boolean
  lampLevel: number
  time: TimeOfDay
  season: Season
  rainbow: boolean
  gift: GiftKind | null
  sill: GiftKind[]
  hatGrowth?: number
  wentOut?: boolean
}

export type PetTimelineEntry = {
  date: number
  state: PetWidgetState

  windowDate: number

  sign: PetSignValues | null
}

export type PetWidgetFile = { name: string; base64: string }

export type PetWidgetBuild = {
  snapshot: PetWidgetSnapshot | null

  files: PetWidgetFile[]

  hash: string | null
}

export class PetWidgetRenderError extends Error {
  constructor(message = 'A pet widget image failed to encode') {
    super(message)
    this.name = 'PetWidgetRenderError'
  }
}

export function localMidnight(at: Date, days = 0): Date {
  return new Date(at.getFullYear(), at.getMonth(), at.getDate() + days)
}

const localHour = (at: Date, days: number, hour: number): Date =>
  new Date(at.getFullYear(), at.getMonth(), at.getDate() + days, hour)

export function timelineChangePoints(
  now: Date,
  liveTime: boolean,
  horizonHours = PET_TIMELINE_HOURS
): Date[] {
  const nowMs = now.getTime()
  const endMs = nowMs + horizonHours * 3_600_000
  let currentStart = localMidnight(now).getTime()
  const points = new Set<number>()
  for (let day = 0; ; day++) {
    const midnight = localMidnight(now, day).getTime()
    if (midnight >= endMs) break
    if (midnight > nowMs) points.add(midnight)
    if (!liveTime) continue
    for (const hour of WINDOW_BOUNDARY_HOURS) {
      const at = localHour(now, day, hour).getTime()
      if (at <= nowMs) currentStart = Math.max(currentStart, at)
      else if (at < endMs) points.add(at)
    }
  }
  return [currentStart, ...[...points].sort((a, b) => a - b)].map(
    (ms) => new Date(ms)
  )
}

function signKey(kind: SignId, values: PetSignValues | null): unknown {
  if (!values) return null
  const { sign } = values
  switch (kind) {
    case 'none':
      return null
    case 'month':
      return [sign.monthMinutes, sign.monthGoal, sign.digits]
    case 'year':
      return [
        sign.yearBars,
        sign.currentMonthIndex,
        sign.yearMinutes,
        sign.digits,
      ]
    case 'shared':
      return [sign.sharedMonths, sign.currentMonthIndex, sign.digits]
    case 'plan':
      return [
        sign.planDay,
        sign.planMinutes,
        sign.digits,
        values.nextPlanDate ? localDayKey(values.nextPlanDate) : null,
      ]
    case 'convos':
      return [sign.conversations, sign.returnVisits, sign.digits]
  }
}

const lifeChanged = (before: PetLife, after: PetLife): boolean =>
  before.hearts !== after.hearts ||
  before.dead !== after.dead ||
  before.gold !== after.gold ||
  before.mood !== after.mood ||
  before.asleep !== after.asleep ||
  before.rainbowToday !== after.rainbowToday ||
  before.gift?.on !== after.gift?.on

function sparseRank(entry: PetTimelineEntry, before: PetTimelineEntry): number {
  const { state } = entry
  if (state.dead !== before.state.dead) return 4
  if (state.asleep !== before.state.asleep) return 3
  if (state.mood !== before.state.mood) return 2
  if (
    state.hearts !== before.state.hearts ||
    state.gold !== before.state.gold ||
    state.gift !== before.state.gift
  )
    return 1
  return 0
}

export function petWidgetTimeline(
  input: PetWidgetInput,
  now: Date
): PetTimelineEntry[] {
  if (!input.pet) return []
  const pet = readPet(input.pet)
  const room = readRoom(input.room, input.roomDefaults)
  const liveTime = room.window.time === 'live'
  const sill = [...pet.keepsakes]
    .sort((a, b) => (a.on < b.on ? -1 : a.on > b.on ? 1 : 0))
    .slice(-SILL_KEEPSAKES)
    .map((keepsake) => keepsake.kind)

  const todayKey = localDayKey(now)
  const lives = petLifeAhead(
    pet,
    input.activeDays,
    todayKey,
    PET_TIMELINE_DAYS,
    input.heartsPace
  )
  const lifeOn = (dayKey: string): PetLife =>
    lives[
      Math.min(lives.length - 1, Math.max(0, daysBetween(todayKey, dayKey)))
    ]

  const entryAt = (at: Date, windowAt: Date): PetTimelineEntry => {
    const life = lifeOn(localDayKey(at))
    const window = resolveWindow(room.window, windowAt, input.regionCode)
    return {
      date: at.getTime(),
      state: {
        hearts: life.hearts,
        dead: life.dead,
        gold: life.gold,
        mood: life.mood,
        asleep: life.asleep,

        lampLevel: lampLevel(life),
        time: window.time,
        season: window.season,
        rainbow: shouldShowRainbow(life, window),
        gift: pendingGift({ life, keepsakes: pet.keepsakes })?.kind ?? null,
        sill,
        hatGrowth: room.hat === 'fig' ? input.hatGrowth : undefined,
        wentOut:
          room.hat === 'mailbox'
            ? input.daysOut?.has(localDayKey(at))
            : undefined,
      },
      windowDate: windowAt.getTime(),
      sign: room.sign === 'none' ? null : input.signAt(at),
    }
  }

  const keyOf = (entry: PetTimelineEntry) =>
    JSON.stringify([entry.state, signKey(room.sign, entry.sign)])

  const dense: PetTimelineEntry[] = []
  let lastKey = ''
  for (const at of timelineChangePoints(now, liveTime)) {
    const entry = entryAt(at, at)
    const key = keyOf(entry)
    if (key === lastKey) continue
    lastKey = key
    dense.push(entry)
    if (dense.length >= PET_TIMELINE_MAX_ENTRIES) return dense
  }

  const denseEndMs = now.getTime() + PET_TIMELINE_HOURS * 3_600_000
  const sparse: { entry: PetTimelineEntry; rank: number }[] = []
  let previous = dense[dense.length - 1]
  for (let day = 1; day <= PET_TIMELINE_DAYS && day < lives.length; day++) {
    const midnight = localMidnight(now, day)
    if (midnight.getTime() < denseEndMs) continue
    if (midnight.getDate() !== 1 && !lifeChanged(lives[day - 1], lives[day]))
      continue
    const entry = entryAt(midnight, localHour(now, day, 12))
    if (previous && keyOf(entry) === keyOf(previous)) continue
    sparse.push({ entry, rank: previous ? sparseRank(entry, previous) : 0 })
    previous = entry
  }
  const slots = PET_TIMELINE_MAX_ENTRIES - dense.length
  const kept = [...sparse]
    .sort((a, b) => b.rank - a.rank || a.entry.date - b.entry.date)
    .slice(0, slots)
    .map(({ entry }) => entry)
    .sort((a, b) => a.date - b.date)
  return [...dense, ...kept]
}

const STATIC_ZZZ: readonly Particle[] = [
  { kind: 'zzz', x: 20, y: -3, bornMs: 0, lifeMs: 2200 },
  { kind: 'zzz', x: 25, y: -10, bornMs: -1700, lifeMs: 2200 },
]

const STATIC_SPARKLES: readonly Particle[] = [
  { kind: 'sparkle', x: 1, y: 6, bornMs: -450, lifeMs: 900 },
  { kind: 'sparkle', x: 28, y: 3, bornMs: -150, lifeMs: 900 },
  { kind: 'sparkle', x: 3, y: 21, bornMs: -150, lifeMs: 900 },
  { kind: 'sparkle', x: 29, y: 17, bornMs: -450, lifeMs: 900 },
]

function staticParticles(state: PetWidgetState): ParticleState | null {
  const particles = [
    ...(state.asleep ? STATIC_ZZZ : []),
    ...(state.gold && !state.dead ? STATIC_SPARKLES : []),
  ]
  if (particles.length === 0) return null
  return { ...petParticles.createParticles(1), particles }
}

export function widgetSceneInput(
  pet: PetRecord,
  room: PetRoomSettings,
  sign: SignData,
  state: PetWidgetState,
  clockMs: number
): SceneInput {
  return {
    room: resolveRoom(room, { time: state.time, season: state.season }),
    sign,
    lampLevel: state.lampLevel,
    pet: {
      species: pet.species,
      coat: pet.coat,
      mood: state.mood,
      seed: petSeed(pet),
    },
    moments: {
      rainbow: state.rainbow,
      gold: state.gold,
      gift: state.gift,
      sill: state.sill,
    },
    hatLife: { growth: state.hatGrowth, wentOut: state.wentOut },
    clockMs,
    particles: staticParticles(state),
    reduceMotion: true,
  }
}

export const petImageName = (buffer: PixelBuffer): string =>
  `pet-${hashBuffer(buffer).toString(16).padStart(8, '0')}.png`

type RenderedImages = { small: PetWidgetFile; large: PetWidgetFile }

export function createPetImageCache(limit = 32) {
  const entries = new Map<string, RenderedImages>()
  return {
    get(key: string): RenderedImages | undefined {
      const hit = entries.get(key)
      if (hit) {
        entries.delete(key)
        entries.set(key, hit)
      }
      return hit
    },
    set(key: string, images: RenderedImages): void {
      entries.delete(key)
      entries.set(key, images)
      while (entries.size > limit) {
        const oldest = entries.keys().next().value
        if (oldest === undefined) break
        entries.delete(oldest)
      }
    },
    get size() {
      return entries.size
    },
  }
}

export type PetImageCache = ReturnType<typeof createPetImageCache>

const sharedCache = createPetImageCache()

const t = (key: string, options?: Record<string, unknown>): string =>
  i18n.t(key as TranslationKey, options)

export function petAccessibilityLabel(
  pet: Pick<PetRecord, 'name' | 'species'>,
  hearts: number
): string {
  const species = speciesName(pet.species)
  const values = {
    species,
    hearts: formatNumber(hearts, { maximumFractionDigits: 1 }),
    max: MAX_HEARTS,
  }
  const name = pet.name?.trim()
  return name
    ? t('pet.widget.accessibilityLabel', { ...values, name })
    : t('pet.widget.accessibilityLabelUnnamed', values)
}

const compactMinutes = (minutes: number): string =>
  formatMinutesCompact(minutes) || formatMinutesCompact(0, { unit: 'hours' })

export function petSignLine(
  kind: SignId,
  sign: SignData,
  nextPlanDate: Date | null
): string | null {
  switch (kind) {
    case 'none':
      return null
    case 'month':
      return sign.monthGoal > 0
        ? t('pet.widget.signMonth', {
            value: compactMinutes(sign.monthMinutes),
            goal: formatMinutesCompact(sign.monthGoal, { unit: 'hours' }),
          })
        : t('pet.widget.signMonthNoGoal', {
            value: compactMinutes(sign.monthMinutes),
          })
    case 'year':
      return t('pet.widget.signYear', {
        value: compactMinutes(sign.yearMinutes),
      })
    case 'shared':
      return t('pet.widget.signShared', {
        count: sign.sharedMonths.filter(Boolean).length,
        total: sign.sharedMonths.length,
      })
    case 'plan':
      return nextPlanDate && sign.planMinutes !== null
        ? t('pet.widget.signPlan', {
            date: formatMonthDayCompact(moment(nextPlanDate)),
            duration: compactMinutes(sign.planMinutes),
          })
        : t('pet.widget.signPlanNone')
    case 'convos':
      return t('pet.widget.signConvos', {
        conversations: t('pet.widget.conversations', {
          count: sign.conversations,
        }),
        returnVisits: t('pet.widget.returnVisits', {
          count: sign.returnVisits,
        }),
      })
  }
}

export type PetWidgetPlanEntry = {
  entry: Omit<PetWidgetEntry, 'small' | 'medium' | 'large'>
  state: PetWidgetState

  sign: SignData | null

  graphics?: WidgetGraphics
  sampleMs: number
  sceneKey: string
  imageKey: string
}

export type PetWidgetPlan = {
  pet: PetRecord
  room: PetRoomSettings
  name: string
  entries: PetWidgetPlanEntry[]

  hash: string
}

export function planPetWidget(
  input: PetWidgetInput,
  now: Date
): PetWidgetPlan | null {
  if (!input.pet) return null
  const pet = readPet(input.pet)
  const room = readRoom(input.room, input.roomDefaults)
  const name = petDisplayName(pet)
  const entries = petWidgetTimeline(input, now).map(
    ({ date, state, windowDate, sign }, index): PetWidgetPlanEntry => {
      const graphics =
        index === 0 && input.graphics && input.regionalWeather
          ? { ...input.graphics, weather: input.regionalWeather }
          : input.graphics
      const sampleMs = index === 0 ? now.getTime() : windowDate
      const clockKey =
        graphics || room.hat === 'cuckoo'
          ? [
              Math.floor(sampleMs / SKY_REFRESH_MS),
              new Date(sampleMs).getTimezoneOffset(),
            ]
          : null
      const artKey = contentHash(
        JSON.stringify([
          PET_WIDGET_RENDER_VERSION,
          pet.species,
          pet.coat,
          petSeed(pet),
          input.graphics,
          room,
          { ...state, hearts: undefined },
          signKey(room.sign, sign),
        ])
      )
      const drawn = room.sign === 'none' || !sign ? null : sign.sign
      return {
        entry: {
          date,
          hearts: state.hearts,
          dead: state.dead,
          gold: state.gold,
          status: {
            lampLevel: state.lampLevel,
            signLine: sign
              ? petSignLine(room.sign, sign.sign, sign.nextPlanDate)
              : null,
            accessibilityLabel: petAccessibilityLabel(pet, state.hearts),
          },
        },
        state,
        sign: drawn,
        sampleMs,
        graphics,
        sceneKey: contentHash(JSON.stringify([artKey, name, state.hearts])),
        imageKey: contentHash(
          JSON.stringify([artKey, graphics?.weather, clockKey])
        ),
      }
    }
  )
  const hash = contentHash(
    JSON.stringify([
      PET_WIDGET_RENDER_VERSION,
      name,
      entries.map(({ entry, imageKey }) => [entry, imageKey]),
    ])
  )
  return { pet, room, name, entries, hash }
}

export async function renderPetWidget(
  plan: PetWidgetPlan,
  encode: PetWidgetEncoder,
  cache: PetImageCache = sharedCache,
  snapshot?: SnapshotRoom
): Promise<PetWidgetBuild> {
  const files = new Map<string, PetWidgetFile>()
  const entries: PetWidgetEntry[] = []
  let fallback = false
  for (const {
    entry,
    state,
    sign,
    imageKey,
    graphics,
    sampleMs,
  } of plan.entries) {
    let images = cache.get(imageKey)
    if (!images) {
      const input = widgetSceneInput(
        plan.pet,
        plan.room,
        sign ?? DEMO_SIGN_DATA,
        state,
        sampleMs
      )
      const lit =
        graphics && snapshot && !fallback
          ? await lightWidgetScene(
              input,
              plan.room.window.time === 'live',
              graphics,
              sampleMs,
              snapshot
            )
          : null
      if (graphics && !lit) fallback = true
      const scene = lit ?? composeScene(input, 0)
      const scale = scene.width / SCENE_W
      const crop = ([x, y, w, h]: Viewport) =>
        cropScene(scene, [x * scale, y * scale, w * scale, h * scale])
      const small = crop(
        isBigHat(plan.room.hat) ? VIEW_PET_TALL_HAT : VIEW_PET_SQUARE
      )
      const large = crop(VIEW_WIDGET_LARGE)
      const smallData = encode(small)
      const largeData = encode(large)
      if (smallData === null || largeData === null)
        throw new PetWidgetRenderError()
      images = {
        small: { name: petImageName(small), base64: smallData },
        large: { name: petImageName(large), base64: largeData },
      }
      if (!fallback) cache.set(imageKey, images)
    }
    files.set(images.small.name, images.small)
    files.set(images.large.name, images.large)
    entries.push({
      ...entry,
      small: images.small.name,
      medium: images.small.name,
      large: images.large.name,
    })
  }

  const current = entries[0]
  return {
    snapshot: {
      name: plan.name,
      accessibilityLabel:
        current?.status.accessibilityLabel ??
        petAccessibilityLabel(plan.pet, 0),
      hearts: current?.hearts ?? 0,
      dead: current?.dead ?? false,
      gold: current?.gold ?? false,
      lampLevel: current?.status.lampLevel ?? 0,
      signLine: current?.status.signLine ?? null,
      entries,
    },
    files: [...files.values()],
    hash: fallback ? null : plan.hash,
  }
}

export async function buildPetWidget(
  input: PetWidgetInput,
  now: Date,
  encode: PetWidgetEncoder,
  cache: PetImageCache = sharedCache
): Promise<PetWidgetBuild> {
  const plan = planPetWidget(input, now)
  if (!plan) return { snapshot: null, files: [], hash: null }
  return renderPetWidget(plan, encode, cache)
}
