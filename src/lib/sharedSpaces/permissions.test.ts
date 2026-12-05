import { describe, expect, it } from 'vitest'
import {
  mayPerformScopedAction,
  recordActionForPut,
  SCOPED_ROLE_PERMISSIONS,
  type ScopedAction,
  type ScopedResource,
  type ScopedRole,
} from '@/lib/sharedSpaces/permissions'

const ACTIONS: readonly ScopedAction[] = ['read', 'create', 'update', 'delete']
const RESOURCES: readonly ScopedResource[] = [
  'header',
  'street',
  'worked',
  'door',
  'streetDoNotCall',
  'territoryDoNotCall',
  'member',
  'invite',
  'keys',
  'linkKeys',
]
const ROLES: readonly ScopedRole[] = [
  'owner',
  'whole',
  'street',
  'onward',
  'guest',
]

const rights = (role: ScopedRole, resource: ScopedResource) =>
  ACTIONS.filter((action) => mayPerformScopedAction(role, resource, action))

describe('scoped space permissions', () => {
  it('defines a boolean permission for every role, resource, and action', () => {
    for (const role of ROLES) {
      for (const resource of RESOURCES) {
        for (const action of ACTIONS) {
          expect(typeof SCOPED_ROLE_PERMISSIONS[role][resource][action]).toBe(
            'boolean'
          )
        }
      }
    }
  })

  it('allows guests full CRUD on house entries, read/create only on street Do Not Calls, and read/create/update on worked', () => {
    expect(rights('guest', 'door')).toEqual([
      'read',
      'create',
      'update',
      'delete',
    ])
    expect(rights('guest', 'streetDoNotCall')).toEqual(['read', 'create'])
    expect(rights('guest', 'worked')).toEqual(['read', 'create', 'update'])
    expect(rights('guest', 'street')).toEqual(['read'])
    expect(rights('guest', 'linkKeys')).toEqual(['read'])
    for (const denied of [
      'header',
      'territoryDoNotCall',
      'member',
      'invite',
      'keys',
    ] as const) {
      expect(rights('guest', denied), denied).toEqual([])
    }
  })

  it('grants owners full actions on every resource', () => {
    for (const resource of RESOURCES)
      expect(rights('owner', resource), resource).toEqual(ACTIONS)
  })

  it('grants whole members full street and territory DNC actions, and read-only on header and keys', () => {
    expect(rights('whole', 'header')).toEqual(['read'])
    expect(rights('whole', 'keys')).toEqual(['read'])
    for (const writable of [
      'street',
      'worked',
      'door',
      'streetDoNotCall',
      'territoryDoNotCall',
      'member',
      'invite',
      'linkKeys',
    ] as const) {
      expect(rights('whole', writable), writable).toEqual(ACTIONS)
    }
  })

  it('grants street and onward members full street actions, no territoryDoNotCall, and read-only on header and keys', () => {
    for (const role of ['street', 'onward'] as const) {
      expect(rights(role, 'header')).toEqual(['read'])
      expect(rights(role, 'keys')).toEqual(['read'])
      expect(rights(role, 'territoryDoNotCall')).toEqual([])
      for (const writable of [
        'street',
        'worked',
        'door',
        'streetDoNotCall',
        'member',
        'invite',
        'linkKeys',
      ] as const) {
        expect(rights(role, writable), `${role}:${writable}`).toEqual(ACTIONS)
      }
    }
  })

  it('maps put mutations to create, update, or delete', () => {
    expect(recordActionForPut({ deleted: false, exists: false })).toBe('create')
    expect(recordActionForPut({ deleted: false, exists: true })).toBe('update')
    expect(recordActionForPut({ deleted: true, exists: false })).toBe('delete')
    expect(recordActionForPut({ deleted: true, exists: true })).toBe('delete')
  })
})
