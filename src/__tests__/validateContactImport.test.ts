import { describe, expect, it, vi } from 'vitest'

vi.mock('expo-document-picker', () => ({
  getDocumentAsync: vi.fn(),
}))

vi.mock('expo-file-system/legacy', () => ({
  readAsStringAsync: vi.fn(),
}))

vi.mock('react-native', () => ({
  Alert: {
    alert: vi.fn(),
  },
  Platform: {
    OS: 'ios',
  },
}))

vi.mock('@/lib/locales', () => ({
  default: {
    t: vi.fn((key: string) => key),
  },
}))

vi.mock('@/lib/logger', () => import('@/__tests__/mocks/logger'))

import {
  validateContactImport,
  processContactImport,
  ContactImportData,
} from '@/features/contacts/lib/contactImport'
import { stripContactForTombstone } from '@/lib/dataProtection'
import { Contact } from '@/types/contact'

describe('validateContactImport', () => {
  describe('avatar sanitization (security)', () => {
    it('strips image avatars from imported contacts', () => {
      const malicious = {
        type: 'witnesswork-contact',
        version: '1.0',
        contact: {
          id: 'evil-1',
          name: 'Bob Smith',
          createdAt: '2026-01-01T00:00:00.000Z',
          avatar: {
            type: 'image',
            value:
              'file:///var/mobile/Containers/Data/Application/UUID/Documents/mmkv-secret',
          },
          avatarMeta: {
            width: 1,
            height: 1,
          },
        },
      }
      const result = validateContactImport(malicious)

      expect(result.success).toBe(true)

      expect(result.data?.contact.avatar).toBeUndefined()
      expect(result.data?.contact.avatarMeta).toBeUndefined()
    })
  })
})

describe('processContactImport', () => {
  const shared: Contact = {
    id: 'shared-1',
    name: 'John Doe',
    createdAt: new Date('2023-01-01'),
  }
  const importData: ContactImportData = {
    version: '1.0',
    type: 'witnesswork-contact',
    exportedAt: '2026-10-01T00:00:00.000Z',
    contact: shared,
  }

  it('offers to recover a contact waiting in Recover Contacts', () => {
    const result = processContactImport(importData, [], [shared])
    expect(result.isDeleted).toBe(true)
    expect(result.deletedContact).toBe(shared)
  })

  it('imports afresh over a permanently deleted contact', () => {
    const tombstone = stripContactForTombstone(shared, 1)
    const result = processContactImport(importData, [], [tombstone])
    expect(result.isDeleted).toBe(false)
    expect(result.deletedContact).toBeUndefined()
    expect(result.conflictExists).toBe(false)
  })
})
