import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  SUGGESTIONS_FRESH_MS,
  SUGGESTIONS_INSTRUCTIONS,
  extractTemplateSlots,
  generateScribeSuggestions,
  parseSuggestionsOutput,
  resetSuggestionsCache,
  resolveSharedSuggestions,
  suggestionsKvKey,
  validateSuggestionsLocale,
} from './suggestions'

const mocks = vi.hoisted(() => ({ generateText: vi.fn() }))

vi.mock('ai', async (importOriginal) => ({
  ...(await importOriginal<typeof import('ai')>()),
  generateText: mocks.generateText,
}))

const SAMPLE_TEMPLATES = [
  { text: 'Add {hours}', when: 'hours' },
  { text: 'Log {hours} from today', when: 'hours' },
  { text: 'How am I pacing toward my goal?', when: 'goal' },
  { text: 'Mark that I shared this month', when: 'checkbox' },
  { text: "What's my next service plan?", when: 'has_plan' },
  { text: 'Cancel my {day} plan', when: 'has_plan' },
  { text: 'Plan service for {day}', when: 'plan_new' },
  { text: 'When is my next plan with {buddy}?', when: 'buddy' },
  { text: 'Move my follow-up with {contact} to {day}', when: 'followup' },
  { text: 'Log a return visit with {contact}', when: 'visit' },
]

beforeEach(() => {
  resetSuggestionsCache()
  mocks.generateText.mockReset()
})

describe('SUGGESTIONS_INSTRUCTIONS', () => {
  it('is static: no placeholders to interpolate', () => {
    expect(SUGGESTIONS_INSTRUCTIONS).not.toMatch(/\$\{|\{\{|<%/)
  })

  it('stays under 1,000 tokens (estimated at 3 bytes a token)', () => {
    const bytes = new TextEncoder().encode(SUGGESTIONS_INSTRUCTIONS).byteLength
    expect(Math.ceil(bytes / 3)).toBeLessThanOrEqual(1_000)
  })

  it('documents all 4 allowed placeholders, when tags, and non-magic rules', () => {
    for (const phrase of [
      '{hours}',
      '{buddy}',
      '{contact}',
      '{day}',
      'ALREADY includes its unit',
      '"checkbox"',
      'Never use the word "magic"',
      '{"templates":[{"text":"...","when":"..."}]}',
    ]) {
      expect(SUGGESTIONS_INSTRUCTIONS).toContain(phrase)
    }
  })
})

describe('validateSuggestionsLocale', () => {
  it('normalizes regional variants to canonical shipped locales to prevent cache fragmentation', () => {
    expect(validateSuggestionsLocale(null)).toEqual({ ok: true, locale: 'en-US' })
    expect(validateSuggestionsLocale('en-GB')).toEqual({ ok: true, locale: 'en-US' })
    expect(validateSuggestionsLocale('es-MX')).toEqual({ ok: true, locale: 'es-ES' })
    expect(validateSuggestionsLocale('fr-CA')).toEqual({ ok: true, locale: 'fr-FR' })
    expect(validateSuggestionsLocale('pt-BR')).toEqual({ ok: true, locale: 'pt-BR' })
    expect(validateSuggestionsLocale('pt-AO')).toEqual({ ok: true, locale: 'pt-PT' })
    expect(validateSuggestionsLocale('zh-HK')).toEqual({ ok: true, locale: 'zh-TW' })
    expect(validateSuggestionsLocale('zh-Hans')).toEqual({ ok: true, locale: 'zh-CN' })
    expect(validateSuggestionsLocale('sv-SE')).toEqual({ ok: true, locale: 'en-US' })
  })

  it('rejects malformed locale strings with 400 bad_request', () => {
    expect(validateSuggestionsLocale('english please')).toEqual({
      ok: false,
      status: 400,
      code: 'bad_request',
      rule: 'locale',
    })
  })
})

describe('extractTemplateSlots & parseSuggestionsOutput', () => {
  it('extracts valid slots and rejects unknown or unbalanced braces', () => {
    expect(extractTemplateSlots('Move follow-up with {contact} to {day}')).toEqual([
      'contact',
      'day',
    ])
    expect(extractTemplateSlots('What is my next plan?')).toEqual([])
    expect(extractTemplateSlots('Hello {username}')).toBeNull()
    expect(extractTemplateSlots('Broken {hours')).toBeNull()
  })

  it('parses valid templates and drops double-unit {hours}, magic, or hour-referencing checkbox templates', () => {
    const raw =
      '```json\n' +
      JSON.stringify({
        templates: [
          ...SAMPLE_TEMPLATES,
          { text: 'Add {hours} hours today', when: 'hours' },
          { text: 'Do magic on my plans', when: 'has_plan' },
          { text: 'Log 2 hours this month', when: 'checkbox' },
          { text: 'Ask {unknownSlot}', when: 'any' },
        ],
      }) +
      '\n```'
    const parsed = parseSuggestionsOutput(raw)
    expect(parsed.malformed).toBe(false)
    expect(parsed.dropped).toBe(4)
    expect(parsed.templates).toHaveLength(SAMPLE_TEMPLATES.length)
    expect(parsed.templates[0]).toEqual({
      text: 'Add {hours}',
      when: 'hours',
      slots: ['hours'],
    })
    expect(parsed.templates[8]).toEqual({
      text: 'Move my follow-up with {contact} to {day}',
      when: 'followup',
      slots: ['contact', 'day'],
    })
  })
})

describe('resolveSharedSuggestions & generateScribeSuggestions', () => {
  const makeKv = () => {
    const map = new Map<string, string>()
    return {
      map,
      kv: {
        get: vi.fn(async (key: string) => map.get(key) ?? null),
        put: vi.fn(async (key: string, value: string) => {
          map.set(key, value)
        }),
      },
    }
  }

  it('generates once on a cold miss and serves subsequent users from cache without hitting OpenRouter', async () => {
    mocks.generateText.mockResolvedValue({
      text: JSON.stringify({ templates: SAMPLE_TEMPLATES }),
      usage: { inputTokens: 480, outputTokens: 140, totalTokens: 620 },
      providerMetadata: { openrouter: { provider: 'Azure', usage: { cost: 0.00021 } } },
      finishReason: 'stop',
    })

    const { kv, map } = makeKv()
    const target = { model: 'openai/gpt-6-luna', providers: ['azure'] }

    const first = await resolveSharedSuggestions({
      kv,
      apiKey: 'sk-test',
      target,
      locale: 'en-US',
      now: 1_000_000,
    })
    expect(first.ok).toBe(true)
    if (!first.ok) throw new Error('expected ok')
    expect(first.cacheStatus).toBe('miss')
    expect(first.templates).toHaveLength(SAMPLE_TEMPLATES.length)
    expect(mocks.generateText).toHaveBeenCalledTimes(1)
    expect(map.has(suggestionsKvKey('en-US'))).toBe(true)

    resetSuggestionsCache()
    const second = await resolveSharedSuggestions({
      kv,
      apiKey: 'sk-test',
      target,
      locale: 'en-US',
      now: first.generatedAt + 60_000,
    })
    expect(second.ok).toBe(true)
    if (!second.ok) throw new Error('expected ok')
    expect(second.cacheStatus).toBe('hit')
    expect(second.generatedAt).toBe(first.generatedAt)
    expect(second.metrics).toBeNull()
    expect(mocks.generateText).toHaveBeenCalledTimes(1)

    resetSuggestionsCache()
    let backgroundPromise: Promise<unknown> | undefined
    const stale = await resolveSharedSuggestions({
      kv,
      apiKey: 'sk-test',
      target,
      locale: 'en-US',
      now: first.generatedAt + SUGGESTIONS_FRESH_MS + 1_000,
      waitUntil: (p) => {
        backgroundPromise = p
      },
    })
    expect(stale.ok).toBe(true)
    if (!stale.ok) throw new Error('expected ok')
    expect(stale.cacheStatus).toBe('stale')
    await backgroundPromise
    expect(mocks.generateText).toHaveBeenCalledTimes(2)
  })

  it('does not share pending generation promises across concurrent cold requests', async () => {
    let call = 0
    mocks.generateText.mockImplementation(async ({ abortSignal }: { abortSignal?: AbortSignal }) => {
      call += 1
      if (call === 1) {
        return await new Promise((_, reject) => {
          abortSignal?.addEventListener('abort', () => reject(new Error('aborted')))
        })
      }
      return {
        text: JSON.stringify({ templates: SAMPLE_TEMPLATES }),
        usage: { inputTokens: 480, outputTokens: 140, totalTokens: 620 },
        providerMetadata: { openrouter: { provider: 'Azure', usage: { cost: 0.00021 } } },
        finishReason: 'stop',
      }
    })

    const { kv } = makeKv()
    const target = { model: 'openai/gpt-6-luna', providers: ['azure'] }
    const firstAbort = new AbortController()

    const first = resolveSharedSuggestions({
      kv,
      apiKey: 'sk-test',
      target,
      locale: 'en-US',
      now: 1_000_000,
      abortSignal: firstAbort.signal,
    })
    const second = resolveSharedSuggestions({
      kv,
      apiKey: 'sk-test',
      target,
      locale: 'en-US',
      now: 1_000_000,
    })

    // Second request must complete independently without awaiting the first request's I/O.
    const secondResult = await second
    expect(secondResult.ok).toBe(true)
    expect(mocks.generateText).toHaveBeenCalledTimes(2)

    firstAbort.abort()
    const firstResult = await first
    expect(firstResult.ok).toBe(false)
  })

  it('calls OpenRouter with strict ZDR provider pinning, explicit cache mode, and zero user data', async () => {
    mocks.generateText.mockResolvedValue({
      text: JSON.stringify({ templates: SAMPLE_TEMPLATES }),
      usage: { inputTokens: 480, outputTokens: 140, totalTokens: 620 },
      providerMetadata: { openrouter: { provider: 'Azure', usage: { cost: 0.00021 } } },
      finishReason: 'stop',
    })

    await generateScribeSuggestions({
      apiKey: 'sk-test',
      target: { model: 'openai/gpt-6-luna', providers: ['azure'] },
      locale: 'es-ES',
      cycleSeed: 123,
    })

    const call = mocks.generateText.mock.calls[0][0]
    expect(call.temperature).toBeUndefined()
    expect(call.messages).toEqual([
      { role: 'user', content: JSON.stringify({ locale: 'es-ES', cycleSeed: 123 }) },
    ])
    expect(call.providerOptions.openrouter).toMatchObject({
      provider: {
        only: ['azure'],
        order: ['azure'],
        data_collection: 'deny',
        zdr: true,
        allow_fallbacks: true,
        require_parameters: true,
      },
      user: 'ww_shared_suggestions_catalog',
      reasoning: { enabled: false },
      prompt_cache_options: { mode: 'explicit' },
    })
  })
})
