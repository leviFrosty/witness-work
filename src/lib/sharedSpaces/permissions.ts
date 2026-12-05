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

const NONE: ActionSet = {
  read: false,
  create: false,
  update: false,
  delete: false,
}

const READ_ONLY: ActionSet = {
  read: true,
  create: false,
  update: false,
  delete: false,
}

const READ_CREATE: ActionSet = {
  read: true,
  create: true,
  update: false,
  delete: false,
}

const READ_CREATE_UPDATE: ActionSet = {
  read: true,
  create: true,
  update: true,
  delete: false,
}

const ALL: ActionSet = {
  read: true,
  create: true,
  update: true,
  delete: true,
}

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

export const mayPerformScopedAction = (
  role: ScopedRole,
  resource: ScopedResource,
  action: ScopedAction
): boolean => SCOPED_ROLE_PERMISSIONS[role][resource][action]

export const recordActionForPut = ({
  deleted,
  exists,
}: {
  deleted: boolean
  exists: boolean
}): Exclude<ScopedAction, 'read'> =>
  deleted ? 'delete' : exists ? 'update' : 'create'
