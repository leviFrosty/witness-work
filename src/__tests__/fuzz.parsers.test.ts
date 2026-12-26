import { describe, expect, it, vi } from 'vitest'
import fc from 'fast-check'

vi.mock('react-native', () => ({
  Alert: { alert: vi.fn() },
  Platform: { OS: 'ios' },
}))
vi.mock('expo-document-picker', () => ({ getDocumentAsync: vi.fn() }))
vi.mock('expo-file-system/legacy', () => ({ readAsStringAsync: vi.fn() }))
vi.mock('@/lib/logger', () => import('@/__tests__/mocks/logger'))
vi.mock('@/lib/locales', () => ({ default: { t: (key: string) => key } }))

import {
  buildContactShareLink,
  parseContactShareLink,
} from '@/features/contacts/lib/contactShareLink'
import { validateContactImport } from '@/features/contacts/lib/contactImport'
import {
  buildInviteLink,
  parseInviteSecret,
} from '@/features/buddies/lib/inviteLink'

const seed = process.env.FC_SEED ? Number(process.env.FC_SEED) : undefined
const runs = { numRuns: 300, seed }

const shareOrigin = 'https://ww-proxy.leviwilkerson.com'
const newOrigins = ['https://witnesswork.app', 'https://beta.witnesswork.app']

const linkLike = fc.oneof(
  fc.string({ unit: 'binary' }),
  fc
    .tuple(
      fc.constantFrom(
        `${shareOrigin}/c#`,
        `${shareOrigin}/c/`,
        'witnesswork://import-contact/',
        `${shareOrigin}/b#1`,
        `${shareOrigin}/b/#1`,
        ...newOrigins.flatMap((origin) => [
          `${origin}/contacts#`,
          `${origin}/buddies/invite#1`,
          `${origin}/buddies/invite/#1`,

          `${origin}/c#`,
          `${origin}/c/`,
          `${origin}/b#1`,
        ])
      ),
      fc.string({ unit: 'binary', maxLength: 600 })
    )
    .map(([prefix, payload]) => prefix + payload),
  fc
    .base64String({ maxLength: 400 })
    .map(
      (b64) => `${shareOrigin}/c#${b64.replace(/\+/g, '-').replace(/\//g, '_')}`
    )
)

describe('contact share links', () => {
  it('never throw on arbitrary input', () => {
    fc.assert(
      fc.property(linkLike, (url) => {
        const parsed = parseContactShareLink(url)
        expect(() => validateContactImport(parsed)).not.toThrow()
      }),
      runs
    )
  })

  it('round-trip any contact name, phone, and note', () => {
    fc.assert(
      fc.property(
        fc.string({ unit: 'grapheme', minLength: 1, maxLength: 80 }),
        fc.option(fc.string({ unit: 'grapheme', maxLength: 30 }), {
          nil: undefined,
        }),
        fc.string({ unit: 'grapheme', maxLength: 200 }),
        (name, phone, note) => {
          const createdAt = new Date('2026-04-15T00:00:00.000Z')
          const contact = { id: 'fuzz-contact', name, phone, createdAt }
          const visit = {
            id: 'fuzz-visit',
            contact: { id: contact.id },
            date: createdAt,
            note,
            isBibleStudy: false,
          }
          const { url } = buildContactShareLink(contact, [visit])
          const result = validateContactImport(parseContactShareLink(url))
          expect(result.success).toBe(true)
          expect(result.data?.contact.name).toBe(name)
          expect(result.data?.contact.phone).toBe(phone || undefined)
          expect(result.data?.conversations?.[0]?.note ?? '').toBe(note)
        }
      ),
      { ...runs, numRuns: 150 }
    )
  })
})

describe('buddy invite links', () => {
  it('never throw on arbitrary input', () => {
    fc.assert(
      fc.property(linkLike, (text) => {
        const secret = parseInviteSecret(text)
        expect(secret === null || secret.length === 16).toBe(true)
      }),
      runs
    )
  })

  it('recover the exact secret from a link pasted inside any message', () => {
    fc.assert(
      fc.property(
        fc.uint8Array({ minLength: 16, maxLength: 16 }),
        fc.string({ unit: 'grapheme', maxLength: 60 }),
        fc.string({ unit: 'grapheme', maxLength: 60 }),
        (secret, before, after) => {
          const message = `${before} ${buildInviteLink(secret)} ${after}`
          const found = parseInviteSecret(message)
          expect(found && Array.from(found)).toEqual(Array.from(secret))
        }
      ),
      runs
    )
  })

  it('read the full-word path on the new hosts and never their short one', () => {
    fc.assert(
      fc.property(
        fc.uint8Array({ minLength: 16, maxLength: 16 }),
        fc.constantFrom(...newOrigins),
        fc.string({ unit: 'grapheme', maxLength: 60 }),
        (secret, origin, before) => {
          const fragment = buildInviteLink(secret).slice(
            buildInviteLink(secret).indexOf('#')
          )
          const found = parseInviteSecret(
            `${before} ${origin}/buddies/invite${fragment}`
          )
          expect(found && Array.from(found)).toEqual(Array.from(secret))
          expect(parseInviteSecret(`${before} ${origin}/b${fragment}`)).toBe(
            null
          )
        }
      ),
      runs
    )
  })
})
