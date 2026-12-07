import { generateText, type LanguageModelUsage } from 'ai'
import { createOpenRouter } from '@openrouter/ai-sdk-provider'
import type { ScribeKv, ScribeModelTarget } from './config'
import { billedCost } from './step'
import type {
  ScribeErrorCode,
  ScribeSuggestionSlot,
  ScribeSuggestionTemplate,
  ScribeSuggestionWhen,
} from './wire'

/**
 * Shared, globally cached starter templates for Scribe AI
 * (`GET /scribe/v1/suggestions?protocol=1&locale=<bcp47>`).
 *
 * Cost & privacy design:
 * - Zero user-specific data is ever sent to this endpoint.
 * - The model generates a catalog of ~14 creative, localized templates with
 *   typed placeholders (`{hours}`, `{buddy}`, `{contact}`, `{day}`) and
 *   relevance tags (`when`).
 * - The catalog is cached globally per canonical locale in `NOTES_KV` (36 h
 *   fresh, 72 h stale-while-revalidate) plus per-isolate memory (5 min), so
 *   all users on a locale share one OpenRouter call every 36 hours, and each
 *   device fills in its own names, hours, and days locally.
 */

export const SUGGESTIONS_FRESH_MS = 36 * 60 * 60 * 1000
export const SUGGESTIONS_STALE_MAX_MS = 72 * 60 * 60 * 1000
export const SUGGESTIONS_KV_TTL_SECONDS = 72 * 60 * 60
export const SUGGESTIONS_KV_EDGE_TTL_SECONDS = 60 * 60
export const SUGGESTIONS_ISOLATE_TTL_MS = 5 * 60 * 1000
export const SUGGESTIONS_MAX_OUTPUT_TOKENS = 900
export const SUGGESTIONS_TIMEOUT_MS = 20_000
export const SUGGESTIONS_TARGET_COUNT = 16
export const SUGGESTIONS_MIN_COUNT = 6
export const SUGGESTIONS_MIN_CHARS = 4
export const SUGGESTIONS_MAX_CHARS = 72

const KV_PREFIX = 'scribe:suggestions:v1:'
const LOCALE_RE = /^[A-Za-z]{2,3}(?:-[A-Za-z0-9]{2,8}){0,3}$/

export const SUGGESTION_WHEN_TAGS: readonly ScribeSuggestionWhen[] = [
  'hours',
  'goal',
  'checkbox',
  'has_plan',
  'plan_new',
  'buddy',
  'followup',
  'visit',
  'any',
]

export const SUGGESTION_SLOTS: readonly ScribeSuggestionSlot[] = [
  'hours',
  'buddy',
  'contact',
  'day',
]

const ALLOWED_WHEN = new Set<string>(SUGGESTION_WHEN_TAGS)
const ALLOWED_SLOTS = new Set<string>(SUGGESTION_SLOTS)

/**
 * WitnessWork's shipped locales (`src/locales/*.json`). Normalizing incoming
 * tags to this bounded set prevents cache fragmentation across regional tags
 * (`en-GB` → `en-US`, `es-MX` → `es-ES`) and blocks unbounded KV keys.
 */
export const SUPPORTED_SUGGESTION_LOCALES = [
  'ar',
  'bem-ZM',
  'de-DE',
  'en-US',
  'es-ES',
  'fr-FR',
  'it-IT',
  'ja-JP',
  'ko-KR',
  'nl-NL',
  'pt-BR',
  'pt-PT',
  'ru-RU',
  'rw-RW',
  'sw-KE',
  'uk-UA',
  'vi-VN',
  'zh-CN',
  'zh-TW',
] as const

const EXACT_LOCALE_MAP = new Map<string, string>(
  SUPPORTED_SUGGESTION_LOCALES.map((loc) => [loc.toLowerCase(), loc])
)

const BASE_LANGUAGE_MAP = new Map<string, string>([
  ['ar', 'ar'],
  ['bem', 'bem-ZM'],
  ['de', 'de-DE'],
  ['en', 'en-US'],
  ['es', 'es-ES'],
  ['fr', 'fr-FR'],
  ['it', 'it-IT'],
  ['ja', 'ja-JP'],
  ['ko', 'ko-KR'],
  ['nl', 'nl-NL'],
  ['pt', 'pt-PT'],
  ['ru', 'ru-RU'],
  ['rw', 'rw-RW'],
  ['sw', 'sw-KE'],
  ['uk', 'uk-UA'],
  ['vi', 'vi-VN'],
  ['zh', 'zh-CN'],
])

export type LocaleValidation =
  | { ok: true; locale: string }
  | { ok: false; status: number; code: ScribeErrorCode; rule: string }

export const validateSuggestionsLocale = (
  localeQuery?: string | null
): LocaleValidation => {
  if (localeQuery == null || localeQuery === '') {
    return { ok: true, locale: 'en-US' }
  }
  if (!LOCALE_RE.test(localeQuery) || localeQuery.length > 35) {
    return { ok: false, status: 400, code: 'bad_request', rule: 'locale' }
  }
  const lower = localeQuery.toLowerCase()
  const exact = EXACT_LOCALE_MAP.get(lower)
  if (exact) return { ok: true, locale: exact }

  const parts = lower.split('-')
  const base = parts[0]
  if (base === 'zh') {
    const isTraditional =
      parts.includes('hant') ||
      parts.includes('tw') ||
      parts.includes('hk') ||
      parts.includes('mo')
    return { ok: true, locale: isTraditional ? 'zh-TW' : 'zh-CN' }
  }
  if (base === 'pt') {
    return { ok: true, locale: parts.includes('br') ? 'pt-BR' : 'pt-PT' }
  }
  return { ok: true, locale: BASE_LANGUAGE_MAP.get(base) ?? 'en-US' }
}

/**
 * Static system instructions for generating a shared catalog of parameterized
 * Scribe AI starter templates.
 */
export const SUGGESTIONS_INSTRUCTIONS = `You craft a shared catalog of 14 short starter prompt templates for Scribe AI inside WitnessWork, an app a Jehovah's Witness uses to plan and record their field ministry. Your templates are cached for everyone speaking "locale", and each device fills in placeholders locally.

What Scribe AI helps with:
- Log, update, or remove ministry time, credit time, and Bible studies (or mark monthly participation without hours).
- Plan service time, move a plan, or cancel/skip a plan date.
- Log, update, or remove a return visit or Bible study visit, add a contact, or reschedule/clear a follow-up.
- Answer questions about plans, monthly goal pace, logged time, follow-ups due, or a buddy's shared plans.

Allowed placeholders (use ONLY these exact tokens in braces, or none):
- {hours} — a duration that ALREADY includes its unit ("2 hrs", "1.5 hrs"). Write "Add {hours}" or "Log {hours} from today" — NEVER write "hours" or "hrs" after {hours}.
- {buddy} — a service buddy's name ("When is my next plan with {buddy}?").
- {contact} — a contact's name. Prefer "with {contact}" or "for {contact}" ("Move my follow-up with {contact} to {day}", "Log a return visit with {contact}") so any name fits cleanly.
- {day} — a weekday name like Saturday or Thursday ("Plan service for {day}", "Cancel my {day} plan").

Allowed "when" tags (output 14 templates balanced across all of these):
- "hours" (2–3): logging or checking service time, with or without {hours}.
- "goal" (2): checking pace or remaining time toward their monthly goal.
- "checkbox" (1): marking that they shared this month (never mention hours, minutes, or {hours}).
- "has_plan" (2–3): asking what their next plan is, or moving/canceling a {day} plan.
- "plan_new" (2): planning new ministry time for {day}.
- "buddy" (2): asking about or planning time with {buddy}.
- "followup" (2): checking due follow-ups or rescheduling a follow-up with {contact} (optionally to {day}).
- "visit" (1): logging a return visit (with {contact} or no placeholder).

Style:
- Write "text" in "locale", keeping placeholder tokens and "when" tags in English.
- Keep each prompt 3–8 words (at most 58 characters). No trailing periods on commands; keep question marks on questions.
- Mix actions and questions, using "cycleSeed" for fresh phrasing each cycle.
- Use natural Jehovah's Witness ministry terms in "locale". Never use the word "magic", "volunteer hours", or "field work".

Output only this JSON, no markdown fences:
{"templates":[{"text":"...","when":"..."}]}`

export const renderSuggestionsCatalogPrompt = (args: {
  locale: string
  cycleSeed: number
}): string => JSON.stringify({ locale: args.locale, cycleSeed: args.cycleSeed })

const stripFence = (text: string): string => {
  const trimmed = text.trim()
  const match = /^```(?:json)?\s*([\s\S]*?)\s*```$/i.exec(trimmed)
  return match ? match[1].trim() : trimmed
}

const stripWrappingQuotes = (value: string): string => {
  if (
    (value.startsWith('"') && value.endsWith('"')) ||
    (value.startsWith('“') && value.endsWith('”')) ||
    (value.startsWith("'") && value.endsWith("'"))
  ) {
    return value.slice(1, -1).trim()
  }
  return value
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

/**
 * Extracts and validates `{slot}` tokens in a template string. Returns `null`
 * if any `{...}` token is unknown or braces are unbalanced.
 */
export const extractTemplateSlots = (
  text: string
): ScribeSuggestionSlot[] | null => {
  const slots: ScribeSuggestionSlot[] = []
  let index = 0
  while (index < text.length) {
    const open = text.indexOf('{', index)
    const close = text.indexOf('}', index)
    if (open === -1 && close === -1) break
    if (open === -1 || close === -1 || close < open) return null
    const token = text.slice(open + 1, close)
    if (token.includes('{') || !ALLOWED_SLOTS.has(token)) return null
    const slot = token as ScribeSuggestionSlot
    if (!slots.includes(slot)) slots.push(slot)
    index = close + 1
  }
  return slots
}

export interface ParsedSuggestionTemplates {
  templates: ScribeSuggestionTemplate[]
  dropped: number
  malformed: boolean
}

export const parseSuggestionsOutput = (
  rawText: string
): ParsedSuggestionTemplates => {
  let parsed: unknown
  try {
    parsed = JSON.parse(stripFence(rawText))
  } catch {
    return { templates: [], dropped: 0, malformed: true }
  }
  if (!isRecord(parsed) || !Array.isArray(parsed.templates)) {
    return { templates: [], dropped: 0, malformed: true }
  }

  const seen = new Set<string>()
  const templates: ScribeSuggestionTemplate[] = []
  let dropped = 0

  for (const item of parsed.templates.slice(0, 24)) {
    if (
      !isRecord(item) ||
      typeof item.text !== 'string' ||
      typeof item.when !== 'string' ||
      !ALLOWED_WHEN.has(item.when)
    ) {
      dropped++
      continue
    }
    const when = item.when as ScribeSuggestionWhen
    const cleaned = stripWrappingQuotes(
      item.text
        .replace(/[\r\n\t]+/g, ' ')
        .replace(/^\s*(?:[-*•]|\d+[.)])\s*/, '')
        .replace(/\s+/g, ' ')
        .trim()
    )
    const slots = extractTemplateSlots(cleaned)
    if (
      !slots ||
      cleaned.length < SUGGESTIONS_MIN_CHARS ||
      cleaned.length > SUGGESTIONS_MAX_CHARS ||
      /\bmagic(?:al|ally)?\b/i.test(cleaned) ||
      /\{hours\}\s*(?:hours?|hrs?|minutes?|mins?)\b/i.test(cleaned) ||
      (when === 'checkbox' &&
        (slots.includes('hours') ||
          /\b(?:hours?|hrs?|minutes?|mins?)\b/i.test(cleaned)))
    ) {
      dropped++
      continue
    }
    const dedupeKey = `${when}:${cleaned.toLowerCase()}`
    if (seen.has(dedupeKey)) {
      dropped++
      continue
    }
    seen.add(dedupeKey)
    templates.push({ text: cleaned, when, slots })
    if (templates.length >= SUGGESTIONS_TARGET_COUNT) break
  }

  if (templates.length < SUGGESTIONS_MIN_COUNT) {
    return { templates: [], dropped, malformed: true }
  }
  return { templates, dropped, malformed: false }
}

// --- Model call ------------------------------------------------------------------

export interface GenerateSuggestionsArgs {
  apiKey: string
  target: ScribeModelTarget
  locale: string
  cycleSeed?: number
  abortSignal?: AbortSignal
}

export interface GenerateSuggestionsOutput {
  text: string
  usage: LanguageModelUsage
  costUsd: number | null
  resolvedProvider?: string
  finishReason: string
}

export const defaultCycleSeed = (now = Date.now()): number =>
  Math.abs((Math.floor(now / SUGGESTIONS_FRESH_MS) * 2654435761) % 1_000_000)

export const generateScribeSuggestions = async ({
  apiKey,
  target,
  locale,
  cycleSeed = defaultCycleSeed(),
  abortSignal,
}: GenerateSuggestionsArgs): Promise<GenerateSuggestionsOutput> => {
  const openrouter = createOpenRouter({ apiKey })
  const result = await generateText({
    model: openrouter(target.model),
    system: SUGGESTIONS_INSTRUCTIONS,
    messages: [
      {
        role: 'user',
        content: renderSuggestionsCatalogPrompt({ locale, cycleSeed }),
      },
    ],
    // No temperature: Azure's GPT-6 Luna rejects temperature overrides.
    maxOutputTokens: SUGGESTIONS_MAX_OUTPUT_TOKENS,
    maxRetries: 1,
    abortSignal,
    providerOptions: {
      openrouter: {
        // HARD ZDR INVARIANT (ADR 0008): never widen the allowlist.
        provider: {
          only: target.providers,
          order: target.providers,
          data_collection: 'deny',
          zdr: true,
          allow_fallbacks: true,
          require_parameters: true,
        },
        user: 'ww_shared_suggestions_catalog',
        reasoning: { enabled: false },
        prompt_cache_options: { mode: 'explicit' },
      },
    },
  })
  return {
    text: result.text,
    usage: result.usage,
    costUsd: billedCost(result.providerMetadata),
    resolvedProvider: (
      result.providerMetadata?.openrouter as { provider?: string } | undefined
    )?.provider,
    finishReason: result.finishReason,
  }
}

// --- Shared KV + isolate cache ---------------------------------------------------

interface StoredCatalog {
  model: string
  locale: string
  templates: ScribeSuggestionTemplate[]
  generatedAt: number
}

interface IsolateCatalogEntry {
  catalog: StoredCatalog
  checkedAt: number
}

const isolateCache = new Map<string, IsolateCatalogEntry>()
const inFlight = new Map<string, Promise<GeneratedCatalogOutcome>>()

export const resetSuggestionsCache = (): void => {
  isolateCache.clear()
  inFlight.clear()
}

export const suggestionsKvKey = (locale: string): string =>
  `${KV_PREFIX}${locale}`

const parseStoredCatalog = (
  raw: string | null,
  expectedLocale: string,
  expectedModel: string
): StoredCatalog | null => {
  if (!raw) return null
  try {
    const parsed: unknown = JSON.parse(raw)
    if (
      !isRecord(parsed) ||
      parsed.locale !== expectedLocale ||
      parsed.model !== expectedModel ||
      typeof parsed.generatedAt !== 'number' ||
      !Array.isArray(parsed.templates) ||
      parsed.templates.length < SUGGESTIONS_MIN_COUNT
    ) {
      return null
    }
    const templates: ScribeSuggestionTemplate[] = []
    for (const item of parsed.templates) {
      if (
        !isRecord(item) ||
        typeof item.text !== 'string' ||
        typeof item.when !== 'string' ||
        !ALLOWED_WHEN.has(item.when)
      ) {
        return null
      }
      const slots = extractTemplateSlots(item.text)
      if (!slots) return null
      templates.push({
        text: item.text,
        when: item.when as ScribeSuggestionWhen,
        slots,
      })
    }
    return {
      model: expectedModel,
      locale: expectedLocale,
      templates,
      generatedAt: parsed.generatedAt,
    }
  } catch {
    return null
  }
}

export interface GeneratedCatalogMetrics {
  templatesCount: number
  dropped: number
  malformed: boolean
  truncated: boolean
  inputTokens: number
  cachedInputTokens: number
  cacheWriteTokens: number
  outputTokens: number
  costUsd: number | null
  provider: string | null
}

type GeneratedCatalogOutcome =
  | { ok: true; catalog: StoredCatalog; metrics: GeneratedCatalogMetrics }
  | {
      ok: false
      reason: 'timeout' | 'cancelled' | 'malformed' | 'upstream'
      error?: unknown
      metrics: GeneratedCatalogMetrics
    }

export type SuggestionsCacheStatus = 'hit' | 'stale' | 'miss'

export type ResolveSuggestionsOutcome =
  | {
      ok: true
      cacheStatus: SuggestionsCacheStatus
      locale: string
      templates: ScribeSuggestionTemplate[]
      generatedAt: number
      /** Populated only when this request called OpenRouter (`cacheStatus === 'miss'`). */
      metrics: GeneratedCatalogMetrics | null
    }
  | {
      ok: false
      reason: 'timeout' | 'cancelled' | 'malformed' | 'upstream'
      error?: unknown
      metrics: GeneratedCatalogMetrics
    }

const emptyMetrics = (): GeneratedCatalogMetrics => ({
  templatesCount: 0,
  dropped: 0,
  malformed: false,
  truncated: false,
  inputTokens: 0,
  cachedInputTokens: 0,
  cacheWriteTokens: 0,
  outputTokens: 0,
  costUsd: null,
  provider: null,
})

export type SuggestionsKv = ScribeKv & {
  put: (
    key: string,
    value: string,
    options?: { expirationTtl?: number }
  ) => Promise<void>
}

export const resolveSharedSuggestions = async (args: {
  kv: SuggestionsKv | undefined
  apiKey: string
  target: ScribeModelTarget
  locale: string
  now?: number
  abortSignal?: AbortSignal
  waitUntil?: (promise: Promise<unknown>) => void
  generate?: typeof generateScribeSuggestions
  onBackgroundRefresh?: (outcome: GeneratedCatalogOutcome) => void
}): Promise<ResolveSuggestionsOutcome> => {
  const now = args.now ?? Date.now()
  const generate = args.generate ?? generateScribeSuggestions
  const key = suggestionsKvKey(args.locale)

  const mem = isolateCache.get(key)
  if (
    mem &&
    mem.catalog.model === args.target.model &&
    now - mem.checkedAt < SUGGESTIONS_ISOLATE_TTL_MS &&
    now - mem.catalog.generatedAt < SUGGESTIONS_FRESH_MS
  ) {
    return {
      ok: true,
      cacheStatus: 'hit',
      locale: mem.catalog.locale,
      templates: mem.catalog.templates,
      generatedAt: mem.catalog.generatedAt,
      metrics: null,
    }
  }

  let stored: StoredCatalog | null = null
  if (args.kv) {
    try {
      const raw = await args.kv.get(key, {
        cacheTtl: SUGGESTIONS_KV_EDGE_TTL_SECONDS,
      })
      stored = parseStoredCatalog(raw, args.locale, args.target.model)
    } catch {
      stored = null
    }
  }

  const refresh = (signal?: AbortSignal): Promise<GeneratedCatalogOutcome> => {
    const existing = inFlight.get(key)
    if (existing) return existing

    const work = (async (): Promise<GeneratedCatalogOutcome> => {
      const metrics = emptyMetrics()
      const timeout = AbortSignal.timeout(SUGGESTIONS_TIMEOUT_MS)
      const combined = signal ? AbortSignal.any([signal, timeout]) : timeout
      let output: GenerateSuggestionsOutput
      try {
        output = await generate({
          apiKey: args.apiKey,
          target: args.target,
          locale: args.locale,
          cycleSeed: defaultCycleSeed(now),
          abortSignal: combined,
        })
      } catch (error) {
        if (combined.aborted) {
          return {
            ok: false,
            reason: timeout.aborted ? 'timeout' : 'cancelled',
            metrics,
          }
        }
        return { ok: false, reason: 'upstream', error, metrics }
      }

      metrics.inputTokens = output.usage.inputTokens ?? 0
      metrics.cachedInputTokens =
        output.usage.inputTokenDetails?.cacheReadTokens ?? 0
      metrics.cacheWriteTokens =
        output.usage.inputTokenDetails?.cacheWriteTokens ?? 0
      metrics.outputTokens = output.usage.outputTokens ?? 0
      metrics.costUsd = output.costUsd ?? null
      metrics.provider = output.resolvedProvider ?? null
      metrics.truncated = output.finishReason === 'length'

      const parsed = parseSuggestionsOutput(output.text)
      metrics.dropped = parsed.dropped
      if (parsed.malformed) {
        metrics.malformed = true
        return { ok: false, reason: 'malformed', metrics }
      }
      metrics.templatesCount = parsed.templates.length

      const generatedAt = Date.now()
      const catalog: StoredCatalog = {
        model: args.target.model,
        locale: args.locale,
        templates: parsed.templates,
        generatedAt,
      }
      isolateCache.set(key, { catalog, checkedAt: generatedAt })
      if (args.kv) {
        await args.kv
          .put(key, JSON.stringify(catalog), {
            expirationTtl: SUGGESTIONS_KV_TTL_SECONDS,
          })
          .catch(() => undefined)
      }
      return { ok: true, catalog, metrics }
    })().finally(() => {
      inFlight.delete(key)
    })

    inFlight.set(key, work)
    return work
  }

  if (stored) {
    const age = now - stored.generatedAt
    if (age < SUGGESTIONS_FRESH_MS) {
      isolateCache.set(key, { catalog: stored, checkedAt: now })
      return {
        ok: true,
        cacheStatus: 'hit',
        locale: stored.locale,
        templates: stored.templates,
        generatedAt: stored.generatedAt,
        metrics: null,
      }
    }
    if (age < SUGGESTIONS_STALE_MAX_MS) {
      isolateCache.set(key, { catalog: stored, checkedAt: now })
      const bg = refresh().then((outcome) => {
        args.onBackgroundRefresh?.(outcome)
      })
      args.waitUntil?.(bg)
      return {
        ok: true,
        cacheStatus: 'stale',
        locale: stored.locale,
        templates: stored.templates,
        generatedAt: stored.generatedAt,
        metrics: null,
      }
    }
  }

  const generated = await refresh(args.abortSignal)
  if (!generated.ok) return generated
  return {
    ok: true,
    cacheStatus: 'miss',
    locale: generated.catalog.locale,
    templates: generated.catalog.templates,
    generatedAt: generated.catalog.generatedAt,
    metrics: generated.metrics,
  }
}
