import { eq } from 'drizzle-orm'
import { accountProofGuards, accountProofs, accounts } from './schema'
import { accountsDb } from './store'
import { signAccessToken, type AccessTokenKeys } from './tokens'

/**
 * Unreserved accounts keep stateless bearers. Before enrollment, reserve the
 * account in D1 and let existing access tokens and their tickets expire. All
 * subsequent v1 tokens for it require an authoritative check. Date issuance
 * before the read, so a delayed response cannot extend the unguarded window.
 * Neither a rollout pause nor auth:legacy changes this authorization policy.
 */
export const signSessionAccess = async (
  d1: D1Database,
  keys: AccessTokenKeys,
  session: Parameters<typeof signAccessToken>[1]
) => {
  const now = Date.now()
  const guard = session.proofVersion === 2 ? null : await accountsDb(d1)
    .select({ accountId: accountProofGuards.accountId })
    .from(accountProofGuards)
    .where(eq(accountProofGuards.accountId, session.accountId))
    .get()
  return signAccessToken(keys, { ...session, proofGuard: !!guard }, now)
}

export const sessionProofRefusal = async (
  d1: D1Database,
  account: { accountId: string; proofVersion?: 2 }
): Promise<'unauthorized' | 'upgrade_required' | null> => {
  const row = await accountsDb(d1)
    .select({ minimum: accountProofs.minimumVersion })
    .from(accounts)
    .leftJoin(accountProofs, eq(accountProofs.accountId, accounts.id))
    .where(eq(accounts.id, account.accountId))
    .get()
  if (!row || (row.minimum == null && account.proofVersion === 2))
    return 'unauthorized'
  if (row.minimum == null) return null
  return row.minimum === 2 && account.proofVersion === 2 ? null : 'upgrade_required'
}

/** The old public key remains a lookup key even after it stops authorizing. */
export const accountWithProof = (d1: D1Database, accountPub: string) =>
  accountsDb(d1)
    .select({
      id: accounts.id, accountPub: accounts.accountPub, status: accounts.status,
      keyEpoch: accounts.keyEpoch, minimum: accountProofs.minimumVersion,
    })
    .from(accounts)
    .leftJoin(accountProofs, eq(accountProofs.accountId, accounts.id))
    .where(eq(accounts.accountPub, accountPub))
    .get()

export const hasCommittedProof = async (d1: D1Database, accountPub: string) =>
  (await accountWithProof(d1, accountPub))?.minimum != null
