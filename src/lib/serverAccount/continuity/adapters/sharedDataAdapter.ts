import { canonicalJson } from '@/lib/canonicalJson'
import {
  localValueDigest,
  zeroizeBytes,
} from '@/lib/serverAccount/continuity/crypto'
import type {
  ContinuityAdapterContext,
  ContinuityAdapterPage,
  ContinuityDomainAdapter,
  ContinuityInventoryItem,
  PermissionSummary,
  UnreadableReason,
} from '@/lib/serverAccount/continuity/types'
import type { SpaceSyncPage, SpaceWireRecord } from '@/lib/sharedSpaces/client'
import {
  deriveSpaceMember,
  SpaceOpenError,
  unwrapSpaceKey,
} from '@/lib/sharedSpaces/crypto'
import {
  createSpaceKeyring,
  memoryKeyringStorage,
} from '@/lib/sharedSpaces/keyring'
import { openLink, verifyCandidate } from '@/lib/sharedSpaces/keyTrust'
import {
  epochOfKeysRecord,
  idInRecordId,
  memberRecordId,
  openRecord,
  openRecordWithKey,
  parseScopedRecordId,
  readInviteData,
  readMemberData,
  scopedRecordKey,
  scopedRoleOf,
  spaceKindOf,
} from '@/lib/sharedSpaces/records'
import {
  deriveLinkCredentials,
  deriveLinkSecret,
} from '@/lib/sharedSpaces/scopes'

export type SharedSpaceSnapshotInput = {
  spaceId: string
  pages: readonly SpaceSyncPage[]
  trustedEpochKeys?: Readonly<Record<number, Uint8Array>>
  knownRemovedMemberIds?: readonly string[]
  localPendingEdits?: readonly {
    recordId: string
    revision: string
    updatedAt: number
    value: unknown
  }[]
  localPendingInvites?: readonly {
    inviteId: string
    revision: string
    updatedAt: number
    summary: Record<string, unknown>
  }[]
  truncated?: boolean
}

export type BuddiesContinuitySnapshotInput = {
  inboxId: string
  revision: string
  updatedAt: number
  activeBuddyIds: readonly string[]
  pendingInviteIds: readonly string[]
  removedBuddyIds: readonly string[]
  localUnsyncedEdits?: readonly {
    editId: string
    revision: string
    updatedAt: number
    value: unknown
  }[]
}

export type SharedDataAdapterDeps = {
  readSpaces: (
    context: ContinuityAdapterContext
  ) => Promise<readonly SharedSpaceSnapshotInput[]>
  readBuddies?: (
    context: ContinuityAdapterContext
  ) => Promise<BuddiesContinuitySnapshotInput | null>
  pageSize?: number
}

function mapSpaceProblem(error: unknown): UnreadableReason {
  if (error instanceof SpaceOpenError) return error.problem
  return 'unknown'
}

function sortedUnique(values: readonly string[]): string[] {
  return [...new Set(values)].sort()
}

function parseSharedCursor(cursor: string | null): {
  afterSpaceId: string | null
  priorTruncated: boolean
} {
  if (!cursor) return { afterSpaceId: null, priorTruncated: false }
  const match = /^v1:t=([01]):after=(.*)$/.exec(cursor)
  if (!match) return { afterSpaceId: null, priorTruncated: false }
  return {
    priorTruncated: match[1] === '1',
    afterSpaceId: match[2].length > 0 ? match[2] : null,
  }
}

function formatSharedCursor(afterSpaceId: string, truncated: boolean): string {
  return `v1:t=${truncated ? '1' : '0'}:after=${afterSpaceId}`
}

function openSpaceRecord(
  mode: SpaceSyncPage['mode'],
  spaceKey: Uint8Array,
  spaceId: string,
  record: SpaceWireRecord
) {
  const address = {
    spaceId,
    epoch: record.epoch,
    recordId: record.recordId,
    deleted: record.deleted,
    stamp: record.stamp,
  }
  if (mode === 'scoped') {
    const parsed = parseScopedRecordId(record.recordId)
    if (!parsed) throw new SpaceOpenError('format')
    const key = scopedRecordKey(spaceKey, record.recordId)
    return openRecordWithKey(key, address, record.blob)
  }
  return openRecord(spaceKey, address, record.blob)
}

export function createSharedDataContinuityAdapter(
  deps: SharedDataAdapterDeps
): ContinuityDomainAdapter {
  const pageSize = deps.pageSize ?? 20

  return {
    domain: 'shared',

    async capture(
      context: ContinuityAdapterContext
    ): Promise<ContinuityAdapterPage> {
      const spaces = [...(await deps.readSpaces(context))].sort((a, b) =>
        a.spaceId < b.spaceId ? -1 : a.spaceId > b.spaceId ? 1 : 0
      )
      const { afterSpaceId, priorTruncated } = parseSharedCursor(context.cursor)
      const remaining =
        afterSpaceId === null
          ? spaces
          : spaces.filter((space) => space.spaceId > afterSpaceId)
      const slice = remaining.slice(0, pageSize)
      const items: ContinuityInventoryItem[] = []
      let anyTruncated = priorTruncated

      for (const space of slice) {
        const lastPage = space.pages.at(-1)
        if (!lastPage || lastPage.more || space.truncated) {
          anyTruncated = true
          continue
        }

        const member = deriveSpaceMember(context.accountKey, space.spaceId)
        const isolatedKeyring = createSpaceKeyring(memoryKeyringStorage())
        await isolatedKeyring.ready()

        const epochKeysToZero: Uint8Array[] = []
        try {
          for (const [epochKey, bytes] of Object.entries(
            space.trustedEpochKeys ?? {}
          )) {
            const epoch = Number(epochKey)
            if (
              Number.isSafeInteger(epoch) &&
              epoch >= 1 &&
              bytes.length === 32
            ) {
              const copy = new Uint8Array(bytes)
              epochKeysToZero.push(copy)
              isolatedKeyring.trust(space.spaceId, epoch, copy)
            }
          }

          const allRecordsById = new Map<string, SpaceWireRecord>()
          for (const page of space.pages) {
            for (const record of page.records) {
              const prev = allRecordsById.get(record.recordId)
              if (!prev || record.seq >= prev.seq) {
                allRecordsById.set(record.recordId, record)
              }
            }
          }
          const allRecords = [...allRecordsById.values()].sort((a, b) =>
            a.recordId < b.recordId ? -1 : a.recordId > b.recordId ? 1 : 0
          )

          let wrapUnreadableReason: UnreadableReason | null = null
          let unwrappedCurrentKey: Uint8Array | null = null
          try {
            unwrappedCurrentKey = unwrapSpaceKey(lastPage.wrap, member, {
              spaceId: space.spaceId,
              epoch: lastPage.epoch,
              memberId: member.memberId,
            })
            epochKeysToZero.push(unwrappedCurrentKey)
          } catch (error) {
            wrapUnreadableReason = mapSpaceProblem(error)
          }

          if (unwrappedCurrentKey) {
            const linkRecords = allRecords.filter(
              (record) => epochOfKeysRecord(record.recordId) !== null
            )
            const ownRecords = allRecords.filter(
              (record) => record.recordId === memberRecordId(member.memberId)
            )
            const verdict = verifyCandidate({
              spaceId: space.spaceId,
              candidate: { epoch: lastPage.epoch, key: unwrappedCurrentKey },
              trusted: (epoch) => isolatedKeyring.key(space.spaceId, epoch),
              links: linkRecords,
              own: ownRecords,
              member: {
                memberId: member.memberId,
                checkKey: member.checkKey,
              },
            })

            if (verdict.status === 'trusted') {
              for (const entry of verdict.keys) {
                isolatedKeyring.trust(space.spaceId, entry.epoch, entry.key)
              }
            } else {
              wrapUnreadableReason = 'key'
            }

            if (wrapUnreadableReason === null) {
              const linkQueue = [...linkRecords].sort(
                (a, b) => b.epoch - a.epoch
              )
              let progressed = true
              while (progressed) {
                progressed = false
                for (const link of linkQueue) {
                  const currentKey = isolatedKeyring.key(
                    space.spaceId,
                    link.epoch
                  )
                  if (!currentKey) continue
                  const earlier = openLink(space.spaceId, link, currentKey)
                  if (!earlier) continue
                  if (!isolatedKeyring.key(space.spaceId, earlier.epoch)) {
                    epochKeysToZero.push(earlier.key)
                    isolatedKeyring.trust(
                      space.spaceId,
                      earlier.epoch,
                      earlier.key
                    )
                    progressed = true
                  }
                }
              }
            }
          }

          const decryptedInviteIds: string[] = []
          const scopedLinksById = new Map(
            (lastPage.scoped?.links ?? []).map((link) => [link.linkId, link])
          )

          for (const record of allRecords) {
            const ciphertextDigest = localValueDigest(
              'shared:record:cipher',
              record.blob
            )
            const revision = `e:${record.epoch}:s:${record.seq}:t:${record.stamp}:d:${record.deleted ? 1 : 0}`

            const parsedScoped =
              lastPage.mode === 'scoped'
                ? parseScopedRecordId(record.recordId)
                : null

            if (parsedScoped?.class === 'linkKeys') {
              const linkMeta = scopedLinksById.get(parsedScoped.linkId)
              if (linkMeta && linkMeta.createdBy !== member.memberId) {
                items.push({
                  itemId: `shared:record:${space.spaceId}:${record.recordId}`,
                  domain: 'shared',
                  kind: 'content',
                  scope: 'remote',
                  revision,
                  revisionOrder: record.seq,
                  status: 'readable',
                  contentDigest: localValueDigest('shared:peer-link:opaque', {
                    linkId: parsedScoped.linkId,
                    createdBy: linkMeta.createdBy,
                    ciphertextDigest,
                    deleted: record.deleted,
                  }),
                  ciphertextDigest,
                  keySource: 'none',
                })
                continue
              }

              const linkSecret = deriveLinkSecret(
                context.accountKey,
                space.spaceId,
                parsedScoped.linkId
              )
              const linkCreds = deriveLinkCredentials(linkSecret)
              try {
                const plaintext = openRecordWithKey(
                  linkCreds.linkKey,
                  {
                    spaceId: space.spaceId,
                    epoch: record.epoch,
                    recordId: record.recordId,
                    deleted: record.deleted,
                    stamp: record.stamp,
                  },
                  record.blob
                )
                items.push({
                  itemId: `shared:record:${space.spaceId}:${record.recordId}`,
                  domain: 'shared',
                  kind: 'content',
                  scope: 'remote',
                  revision,
                  revisionOrder: record.seq,
                  status: 'readable',
                  contentDigest: localValueDigest('shared:record:payload', {
                    v: plaintext.v,
                    kind: plaintext.kind,
                    deleted: record.deleted,
                    data: plaintext.data ?? null,
                  }),
                  ciphertextDigest,
                  keySource: 'current',
                })
              } catch (error) {
                if (
                  !linkMeta &&
                  error instanceof SpaceOpenError &&
                  error.problem === 'decrypt'
                ) {
                  items.push({
                    itemId: `shared:record:${space.spaceId}:${record.recordId}`,
                    domain: 'shared',
                    kind: 'content',
                    scope: 'remote',
                    revision,
                    revisionOrder: record.seq,
                    status: 'readable',
                    contentDigest: localValueDigest(
                      'shared:orphan-link:opaque',
                      {
                        linkId: parsedScoped.linkId,
                        ciphertextDigest,
                        deleted: record.deleted,
                      }
                    ),
                    ciphertextDigest,
                    keySource: 'none',
                  })
                } else {
                  items.push({
                    itemId: `shared:record:${space.spaceId}:${record.recordId}`,
                    domain: 'shared',
                    kind: 'content',
                    scope: 'remote',
                    revision,
                    revisionOrder: record.seq,
                    status: 'unreadable',
                    contentDigest: null,
                    ciphertextDigest,
                    unreadableReason: mapSpaceProblem(error),
                    keySource: 'none',
                  })
                }
              } finally {
                zeroizeBytes(linkSecret)
                zeroizeBytes(linkCreds.linkKey)
              }
              continue
            }

            const epochKey = isolatedKeyring.key(space.spaceId, record.epoch)

            if (!epochKey) {
              items.push({
                itemId: `shared:record:${space.spaceId}:${record.recordId}`,
                domain: 'shared',
                kind: 'content',
                scope: 'remote',
                revision,
                revisionOrder: record.seq,
                status: 'unreadable',
                contentDigest: null,
                ciphertextDigest,
                unreadableReason: wrapUnreadableReason ?? 'key',
                keySource: 'none',
              })
              continue
            }

            try {
              const plaintext = openSpaceRecord(
                lastPage.mode,
                epochKey,
                space.spaceId,
                record
              )

              if (
                !record.deleted &&
                spaceKindOf(record.recordId) === 'invite' &&
                plaintext.data &&
                readInviteData(plaintext.data)
              ) {
                const inviteId = idInRecordId(record.recordId)
                if (inviteId) decryptedInviteIds.push(inviteId)
              }
              if (
                !record.deleted &&
                spaceKindOf(record.recordId) === 'member'
              ) {
                if (!plaintext.data || !readMemberData(plaintext.data)) {
                  throw new SpaceOpenError('contents')
                }
              }

              items.push({
                itemId: `shared:record:${space.spaceId}:${record.recordId}`,
                domain: 'shared',
                kind: 'content',
                scope: 'remote',
                revision,
                revisionOrder: record.seq,
                status: 'readable',
                contentDigest: localValueDigest('shared:record:payload', {
                  v: plaintext.v,
                  kind: plaintext.kind,
                  deleted: record.deleted,
                  data: plaintext.data ?? null,
                }),
                ciphertextDigest,
                keySource:
                  record.epoch === lastPage.epoch ? 'current' : 'history',
              })
            } catch (error) {
              items.push({
                itemId: `shared:record:${space.spaceId}:${record.recordId}`,
                domain: 'shared',
                kind: 'content',
                scope: 'remote',
                revision,
                revisionOrder: record.seq,
                status: 'unreadable',
                contentDigest: null,
                ciphertextDigest,
                unreadableReason: mapSpaceProblem(error),
                keySource: 'none',
              })
            }
          }

          const scopedView = lastPage.scoped
            ? {
                ownerId: lastPage.ownerId,
                members: lastPage.scoped.members,
                invites: lastPage.scoped.invites,
                holders: lastPage.scoped.holders,
                links: lastPage.scoped.links,
              }
            : null

          const selfScopedMember = lastPage.scoped?.members.find(
            (entry) => entry.memberId === member.memberId
          )
          const selfActiveMember = lastPage.members.find(
            (entry) => entry.memberId === member.memberId
          )
          const selfRole = scopedView
            ? scopedRoleOf(scopedView, member.memberId)
            : lastPage.ownerId === member.memberId
              ? 'owner'
              : selfActiveMember
                ? 'member'
                : null

          const memberEntries = lastPage.scoped
            ? sortedUnique(
                lastPage.scoped.members.map((entry) =>
                  canonicalJson({
                    memberId: entry.memberId,
                    role: scopedRoleOf(scopedView!, entry.memberId),
                    scopes: entry.scopes ? sortedUnique(entry.scopes) : null,
                    invitedBy: entry.invitedBy,
                  })
                )
              )
            : sortedUnique(
                lastPage.members.map((entry) =>
                  canonicalJson({
                    memberId: entry.memberId,
                    role:
                      entry.memberId === lastPage.ownerId ? 'owner' : 'member',
                    scopes: null,
                    invitedBy: null,
                  })
                )
              )

          const inviteEntries = lastPage.scoped
            ? sortedUnique(
                lastPage.scoped.invites.map(
                  (entry) =>
                    `${entry.inviteId}|${canonicalJson({
                      invitedBy: entry.invitedBy,
                      expiresAt: entry.expiresAt,
                      scopes: entry.scopes ? sortedUnique(entry.scopes) : null,
                      handoff: entry.handoff,
                    })}`
                )
              )
            : sortedUnique(
                lastPage.invites.map(
                  (entry) =>
                    `${entry.inviteId}|${canonicalJson({
                      invitedBy: entry.invitedBy,
                      expiresAt: entry.expiresAt,
                      scopes: null,
                      handoff: false,
                    })}`
                )
              )

          const linkEntries = sortedUnique(
            (lastPage.scoped?.links ?? [])
              .filter((link) => link.endedAt === null)
              .map((link) =>
                canonicalJson({
                  linkId: link.linkId,
                  createdBy: link.createdBy,
                  scopes: sortedUnique(link.scopes),
                  expiresAt: link.expiresAt,
                })
              )
          )

          const pendingTransfer = lastPage.pendingTransfer
            ? canonicalJson({
                transferId: lastPage.pendingTransfer.transferId,
                fromOwnerId: lastPage.pendingTransfer.fromOwnerId,
                targetMemberId: lastPage.pendingTransfer.targetMemberId ?? null,
                inviteId: lastPage.pendingTransfer.inviteId ?? null,
                expiresAt: lastPage.pendingTransfer.expiresAt,
              })
            : null

          const permissionSummary: PermissionSummary = {
            ownerId: lastPage.ownerId,
            selfMemberId: member.memberId,
            selfRole,
            selfScopes: selfScopedMember?.scopes
              ? sortedUnique(selfScopedMember.scopes)
              : null,
            memberIds: sortedUnique(
              lastPage.members.map((entry) => entry.memberId)
            ),
            memberEntries,
            pendingInviteIds: sortedUnique([
              ...lastPage.invites.map((entry) => entry.inviteId),
              ...decryptedInviteIds,
            ]),
            inviteEntries,
            removedMemberIds: sortedUnique(space.knownRemovedMemberIds ?? []),
            holderScopes: sortedUnique(
              (lastPage.scoped?.holders ?? [])
                .filter(
                  (holder) =>
                    holder.memberId !== null || holder.inviteId !== null
                )
                .map(
                  (holder) =>
                    `${holder.scopeId}:${holder.memberId ?? ''}:${holder.inviteId ?? ''}`
                )
            ),
            activeLinkIds: sortedUnique(
              (lastPage.scoped?.links ?? [])
                .filter((link) => link.endedAt === null)
                .map((link) => link.linkId)
            ),
            linkEntries,
            pendingTransfer,
            epoch: lastPage.epoch,
            rekeyNeeded: lastPage.rekeyNeeded,
          }

          items.push({
            itemId: `shared:permissions:${space.spaceId}`,
            domain: 'shared',
            kind: 'permission',
            scope: 'remote',
            revision: `e:${lastPage.epoch}:s:${lastPage.seq}`,
            revisionOrder: lastPage.seq,
            status: wrapUnreadableReason ? 'unreadable' : 'readable',
            contentDigest: wrapUnreadableReason
              ? null
              : localValueDigest('shared:permissions', permissionSummary),
            ciphertextDigest: localValueDigest('shared:wrap', lastPage.wrap),
            ...(wrapUnreadableReason && {
              unreadableReason: wrapUnreadableReason,
            }),
            keySource: wrapUnreadableReason ? 'none' : 'current',
            permissionSummary,
          })

          for (const edit of space.localPendingEdits ?? []) {
            items.push({
              itemId: `shared:local-unsynced:${space.spaceId}:${edit.recordId}`,
              domain: 'shared',
              kind: 'content',
              scope: 'local_unsynced',
              revision: edit.revision,
              revisionOrder: edit.updatedAt,
              status: 'readable',
              contentDigest: localValueDigest('shared:local:edit', edit.value),
              ciphertextDigest: null,
              keySource: 'none',
            })
          }

          for (const invite of space.localPendingInvites ?? []) {
            items.push({
              itemId: `shared:local-invite:${space.spaceId}:${invite.inviteId}`,
              domain: 'shared',
              kind: 'permission',
              scope: 'local_unsynced',
              revision: invite.revision,
              revisionOrder: invite.updatedAt,
              status: 'readable',
              contentDigest: localValueDigest(
                'shared:local:invite',
                invite.summary
              ),
              ciphertextDigest: null,
              keySource: 'none',
            })
          }
        } finally {
          zeroizeBytes(member.dhPrivate)
          zeroizeBytes(member.checkKey)
          for (const bytes of epochKeysToZero) zeroizeBytes(bytes)
        }
      }

      const spacesDone = remaining.length <= slice.length
      const lastSpaceId = slice.at(-1)?.spaceId ?? ''

      if (spacesDone && deps.readBuddies) {
        const buddies = await deps.readBuddies(context)
        if (buddies) {
          const activeBuddyIds = sortedUnique(buddies.activeBuddyIds)
          const pendingInviteIds = sortedUnique(buddies.pendingInviteIds)
          const permissionSummary: PermissionSummary = {
            ownerId: buddies.inboxId,
            selfMemberId: buddies.inboxId,
            selfRole: 'owner',
            selfScopes: null,
            memberIds: activeBuddyIds,
            memberEntries: activeBuddyIds.map((id) =>
              canonicalJson({
                memberId: id,
                role: 'buddy',
                scopes: null,
                invitedBy: null,
              })
            ),
            pendingInviteIds,
            inviteEntries: pendingInviteIds.map(
              (id) => `${id}|${canonicalJson({ inviteId: id })}`
            ),
            removedMemberIds: sortedUnique(buddies.removedBuddyIds),
            holderScopes: [],
            activeLinkIds: [],
            linkEntries: [],
            pendingTransfer: null,
            epoch: 1,
            rekeyNeeded: false,
          }
          items.push({
            itemId: `shared:buddies:permissions:${buddies.inboxId}`,
            domain: 'shared',
            kind: 'permission',
            scope: 'remote',
            revision: buddies.revision,
            revisionOrder: buddies.updatedAt,
            status: 'readable',
            contentDigest: localValueDigest(
              'shared:buddies:permissions',
              permissionSummary
            ),
            ciphertextDigest: null,
            keySource: 'current',
            permissionSummary,
          })
          for (const edit of buddies.localUnsyncedEdits ?? []) {
            items.push({
              itemId: `shared:buddies:local-unsynced:${edit.editId}`,
              domain: 'shared',
              kind: 'content',
              scope: 'local_unsynced',
              revision: edit.revision,
              revisionOrder: edit.updatedAt,
              status: 'readable',
              contentDigest: localValueDigest(
                'shared:buddies:local',
                edit.value
              ),
              ciphertextDigest: null,
              keySource: 'none',
            })
          }
        }
      }

      return {
        items,
        nextCursor: spacesDone
          ? anyTruncated
            ? 'truncated'
            : null
          : formatSharedCursor(lastSpaceId, anyTruncated),
        done: spacesDone && !anyTruncated,
      }
    },
  }
}
