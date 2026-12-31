import { parseRecoveryKey } from '@/lib/accountKey/recoveryKey'
import { sameBytes } from '@/lib/bytes'
import {
  localValueDigest,
  zeroizeBytes,
} from '@/lib/serverAccount/continuity/crypto'
import type {
  ContinuityAdapterContext,
  ContinuityAdapterPage,
  ContinuityDomainAdapter,
  ContinuityInventoryItem,
  RecoveryCredentialChecks,
} from '@/lib/serverAccount/continuity/types'
import { openKeyHistory } from '@/lib/serverAccount/keyHistory'
import { deriveAccountSigningKey } from '@/lib/serverAccount/keys'
import {
  openPasskeyWraps,
  type PasskeyWrap,
} from '@/lib/serverAccount/passkeys'

export type RecoveryPasskeyInput = {
  credentialId: string
  prfOutput: Uint8Array | null
  wraps: readonly PasskeyWrap[]
}

export type RecoveryCheckInput = {
  recoveryKeyText?: string | null
  passkey?: RecoveryPasskeyInput | null
  deviceApprovalVerified?: boolean | null
  sealedKeyHistory?: string | null
  protocolFloor?: number | null
  serverCapabilities?: readonly string[] | null
}

export type RecoveryAdapterDeps = {
  readRecoveryInputs: (
    context: ContinuityAdapterContext
  ) => Promise<RecoveryCheckInput>
}

export function createRecoveryContinuityAdapter(
  deps: RecoveryAdapterDeps
): ContinuityDomainAdapter {
  return {
    domain: 'recovery',

    async capture(
      context: ContinuityAdapterContext
    ): Promise<ContinuityAdapterPage> {
      const inputs = await deps.readRecoveryInputs(context)
      const signingKey = deriveAccountSigningKey(context.accountKey)
      const items: ContinuityInventoryItem[] = []

      let recoveryKeyVerified: boolean | null = null
      let passkeyWrapVerified: boolean | null = null
      let deviceApprovalVerified: boolean | null = null
      let keyHistoryVerified: boolean | null = null

      try {
        if (
          inputs.recoveryKeyText !== undefined &&
          inputs.recoveryKeyText !== null
        ) {
          const parsed = parseRecoveryKey(inputs.recoveryKeyText)
          if (parsed.ok) {
            try {
              const matches = sameBytes(parsed.accountKey, context.accountKey)
              recoveryKeyVerified = matches
              items.push({
                itemId: 'recovery:credential:recovery-key',
                domain: 'recovery',
                kind: 'credential',
                scope: 'remote',
                revision: `epoch:${context.keyEpoch}`,
                revisionOrder: context.keyEpoch,
                status: matches ? 'readable' : 'unreadable',
                contentDigest: matches
                  ? localValueDigest('recovery:key', {
                      ok: true,
                      accountId: context.accountId,
                    })
                  : null,
                ciphertextDigest: null,
                ...(!matches && { unreadableReason: 'key' as const }),
                keySource: matches ? 'current' : 'none',
              })
            } finally {
              zeroizeBytes(parsed.accountKey)
            }
          } else {
            recoveryKeyVerified = false
            items.push({
              itemId: 'recovery:credential:recovery-key',
              domain: 'recovery',
              kind: 'credential',
              scope: 'remote',
              revision: `epoch:${context.keyEpoch}`,
              revisionOrder: context.keyEpoch,
              status: 'unreadable',
              contentDigest: null,
              ciphertextDigest: null,
              unreadableReason: 'format',
              keySource: 'none',
            })
          }
        }

        if (inputs.passkey !== undefined && inputs.passkey !== null) {
          const unlocked = openPasskeyWraps({
            prfOutput: inputs.passkey.prfOutput,
            accountId: context.accountId,
            accountPub: signingKey.publicKey,
            credentialId: inputs.passkey.credentialId,
            keyEpoch: context.keyEpoch,
            wraps: inputs.passkey.wraps,
          })
          if (unlocked.ok) {
            try {
              const matches = sameBytes(unlocked.accountKey, context.accountKey)
              passkeyWrapVerified = matches
              items.push({
                itemId: 'recovery:credential:passkey-wrap',
                domain: 'recovery',
                kind: 'credential',
                scope: 'remote',
                revision: `epoch:${unlocked.keyEpoch}`,
                revisionOrder: unlocked.keyEpoch,
                status: matches ? 'readable' : 'unreadable',
                contentDigest: matches
                  ? localValueDigest('recovery:passkey', {
                      ok: true,
                      accountId: context.accountId,
                    })
                  : null,
                ciphertextDigest: null,
                ...(!matches && { unreadableReason: 'key' as const }),
                keySource: matches ? 'current' : 'none',
              })
            } finally {
              zeroizeBytes(unlocked.accountKey)
            }
          } else {
            passkeyWrapVerified = false
            items.push({
              itemId: 'recovery:credential:passkey-wrap',
              domain: 'recovery',
              kind: 'credential',
              scope: 'remote',
              revision: `epoch:${context.keyEpoch}`,
              revisionOrder: context.keyEpoch,
              status: 'unreadable',
              contentDigest: null,
              ciphertextDigest: null,
              unreadableReason: 'decrypt',
              keySource: 'none',
            })
          }
        }

        if (
          inputs.deviceApprovalVerified !== undefined &&
          inputs.deviceApprovalVerified !== null
        ) {
          const approved = inputs.deviceApprovalVerified === true
          deviceApprovalVerified = approved
          items.push({
            itemId: 'recovery:credential:device-approval',
            domain: 'recovery',
            kind: 'credential',
            scope: 'remote',
            revision: `epoch:${context.keyEpoch}`,
            revisionOrder: context.keyEpoch,
            status: approved ? 'readable' : 'unreadable',
            contentDigest: approved
              ? localValueDigest('recovery:device-approval', {
                  ok: true,
                  accountId: context.accountId,
                })
              : null,
            ciphertextDigest: null,
            ...(!approved && { unreadableReason: 'key' as const }),
            keySource: approved ? 'current' : 'none',
          })
        }

        if (
          inputs.sealedKeyHistory !== undefined &&
          inputs.sealedKeyHistory !== null
        ) {
          try {
            const history = openKeyHistory(
              context.accountKey,
              context.accountId,
              context.keyEpoch,
              inputs.sealedKeyHistory
            )
            const epochs = history.entries.map((entry) => entry.keyEpoch)
            const uniqueEpochs = new Set(epochs)
            const monotonic =
              uniqueEpochs.size === epochs.length &&
              epochs.every((epoch) => epoch < context.keyEpoch)
            keyHistoryVerified = monotonic
            items.push({
              itemId: 'recovery:credential:key-history',
              domain: 'recovery',
              kind: 'credential',
              scope: 'remote',
              revision: `epoch:${context.keyEpoch}:entries:${history.entries.length}`,
              revisionOrder: context.keyEpoch,
              status: monotonic ? 'readable' : 'unreadable',
              contentDigest: monotonic
                ? localValueDigest('recovery:history', {
                    v: history.v,
                    entries: history.entries,
                  })
                : null,
              ciphertextDigest: localValueDigest(
                'recovery:history:cipher',
                inputs.sealedKeyHistory
              ),
              ...(!monotonic && { unreadableReason: 'contents' as const }),
              keySource: monotonic ? 'current' : 'none',
            })
          } catch {
            keyHistoryVerified = false
            items.push({
              itemId: 'recovery:credential:key-history',
              domain: 'recovery',
              kind: 'credential',
              scope: 'remote',
              revision: `epoch:${context.keyEpoch}`,
              revisionOrder: context.keyEpoch,
              status: 'unreadable',
              contentDigest: null,
              ciphertextDigest: localValueDigest(
                'recovery:history:cipher',
                inputs.sealedKeyHistory
              ),
              unreadableReason: 'decrypt',
              keySource: 'none',
            })
          }
        } else if (context.keyHistory !== null) {
          const epochs = context.keyHistory.entries.map(
            (entry) => entry.keyEpoch
          )
          const uniqueEpochs = new Set(epochs)
          const monotonic =
            uniqueEpochs.size === epochs.length &&
            epochs.every((epoch) => epoch < context.keyEpoch)
          keyHistoryVerified = monotonic
          items.push({
            itemId: 'recovery:credential:key-history',
            domain: 'recovery',
            kind: 'credential',
            scope: 'remote',
            revision: `epoch:${context.keyEpoch}:entries:${context.keyHistory.entries.length}`,
            revisionOrder: context.keyEpoch,
            status: monotonic ? 'readable' : 'unreadable',
            contentDigest: monotonic
              ? localValueDigest('recovery:history', {
                  v: context.keyHistory.v,
                  entries: context.keyHistory.entries,
                })
              : null,
            ciphertextDigest: null,
            ...(!monotonic && { unreadableReason: 'contents' as const }),
            keySource: monotonic ? 'current' : 'none',
          })
        }

        const credentialChecks: RecoveryCredentialChecks = {
          recoveryKeyVerified,
          passkeyWrapVerified,
          deviceApprovalVerified,
          keyHistoryVerified,
          keyEpoch: context.keyEpoch,
          protocolFloor: inputs.protocolFloor ?? null,
          serverCapabilities: inputs.serverCapabilities ?? null,
        }

        return {
          items,
          nextCursor: null,
          done: true,
          credentialChecks,
        }
      } finally {
        zeroizeBytes(signingKey.seed)
      }
    },
  }
}
