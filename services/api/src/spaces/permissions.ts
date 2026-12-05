import type { ScopedRecordClass } from './contracts'

/**
 * Declarative permissions for scoped Shared Spaces (Territories).
 *
 * Roles:
 * - `owner`: space creator, full control over territory header, keys, and streets.
 * - `whole`: member granted the whole territory (`scopes: null`).
 * - `street`: member invited by the owner for specific streets.
 * - `onward`: member invited by a street holder for specific streets.
 * - `guest`: unauthenticated holder of a guest link token for specific streets.
 *
 * Scope authorization (whether the actor may read/write a particular street)
 * and record ownership (e.g. own `m.<memberId>`, own `i.<inviteId>`, own
 * `g.<linkId>`) are enforced alongside this role × resource × action matrix.
 */
export type ScopedRole = 'owner' | 'whole' | 'street' | 'onward' | 'guest'

export type ScopedMemberRole = Exclude<ScopedRole, 'guest'>

export type ScopedResource =
  | 'header'
  | 'street'
  | 'worked'
  | 'door'
  | 'streetDoNotCall'
  | 'territoryDoNotCall'
  | 'member'
  | 'invite'
  | 'keys'
  | 'linkKeys'

export type ScopedAction = 'read' | 'create' | 'update' | 'delete'

type ActionSet = Readonly<Record<ScopedAction, boolean>>

const NONE: ActionSet = { read: false, create: false, update: false, delete: false }
const READ_ONLY: ActionSet = { read: true, create: false, update: false, delete: false }
const READ_CREATE: ActionSet = { read: true, create: true, update: false, delete: false }
const READ_CREATE_UPDATE: ActionSet = { read: true, create: true, update: true, delete: false }
const ALL: ActionSet = { read: true, create: true, update: true, delete: true }

export const SCOPED_ROLE_PERMISSIONS: Readonly<
  Record<ScopedRole, Readonly<Record<ScopedResource, ActionSet>>>
> = {
  owner: {
    header: ALL,
    street: ALL,
    worked: ALL,
    door: ALL,
    streetDoNotCall: ALL,
    territoryDoNotCall: ALL,
    member: ALL,
    invite: ALL,
    keys: ALL,
    linkKeys: ALL,
  },
  whole: {
    header: READ_ONLY,
    street: ALL,
    worked: ALL,
    door: ALL,
    streetDoNotCall: ALL,
    territoryDoNotCall: ALL,
    member: ALL,
    invite: ALL,
    keys: READ_ONLY,
    linkKeys: ALL,
  },
  street: {
    header: READ_ONLY,
    street: ALL,
    worked: ALL,
    door: ALL,
    streetDoNotCall: ALL,
    territoryDoNotCall: NONE,
    member: ALL,
    invite: ALL,
    keys: READ_ONLY,
    linkKeys: ALL,
  },
  onward: {
    header: READ_ONLY,
    street: ALL,
    worked: ALL,
    door: ALL,
    streetDoNotCall: ALL,
    territoryDoNotCall: NONE,
    member: ALL,
    invite: ALL,
    keys: READ_ONLY,
    linkKeys: ALL,
  },
  guest: {
    header: NONE,
    street: READ_ONLY,
    worked: READ_CREATE_UPDATE,
    door: ALL,
    streetDoNotCall: READ_CREATE,
    territoryDoNotCall: NONE,
    member: NONE,
    invite: NONE,
    keys: NONE,
    linkKeys: READ_ONLY,
  },
}

/** Whether `role` is allowed to perform `action` on `resource` in a scoped space. */
export const mayPerformScopedAction = (
  role: ScopedRole,
  resource: ScopedResource,
  action: ScopedAction
): boolean => SCOPED_ROLE_PERMISSIONS[role][resource][action]

/**
 * Classifies a `put` / `guest/put` record mutation into its write action.
 * Any `deleted: true` write is `delete` (even if the record doesn't exist yet),
 * so a caller without delete permission cannot pre-tombstone a record id.
 */
export const recordActionForPut = ({
  deleted,
  exists,
}: {
  deleted: boolean
  exists: boolean
}): Exclude<ScopedAction, 'read'> =>
  deleted ? 'delete' : exists ? 'update' : 'create'

/** Maps a classified scoped record id to its `ScopedResource`. */
export const scopedResourceOf = (record: ScopedRecordClass): ScopedResource => {
  switch (record.kind) {
    case 'header':
      return 'header'
    case 'street':
      return 'street'
    case 'worked':
      return 'worked'
    case 'inScope':
      return 'door'
    case 'streetDoNotCall':
      return 'streetDoNotCall'
    case 'territory':
      return 'territoryDoNotCall'
    case 'member':
      return 'member'
    case 'invite':
      return 'invite'
    case 'keys':
      return 'keys'
    case 'linkKeys':
      return 'linkKeys'
  }
}
