import { eq } from 'drizzle-orm'
import { accountProofGuards, accountProofs, accounts } from './schema'
import { accountsDb } from './store'
import { signAccessToken, type AccessTokenKeys } from './tokens'

/**
 * Unreserved accounts keep stateless bearers. Before enrollment, reserve the
 * account in D1 and let existing access tokens and their tickets expire. All
 * subsequent v1 tokens for it carry `pg: true` and require an authoritative
 * D1 check. Committed v2 tokens are unguarded and stay stateless (0 D1 reads)
 * because committed minimums never decrease; sensitive routes always enforce
 * `requireLiveSession: true`. Date issuance before the read, so a delayed
 * response cannot extend the unguarded window. Neither a rollout pause nor
 * auth:legacy changes this authorization policy.
 */
export const signSessionAccess = async (
  d1: D1Database,
  keys: AccessTokenKeys,
  session: Parameters<typeof signAccessToken>[1]
) => {
  const now = Date.now()
  if (session.proofVersion === 2) return signAccessToken(keys, session, now)
  const policy = await accountsDb(d1)
    .select({ guard: accountProofGuards.accountId, minimum: accountProofs.minimumVersion })
    .from(accounts)
    .leftJoin(accountProofGuards, eq(accountProofGuards.accountId, accounts.id))
    .leftJoin(accountProofs, eq(accountProofs.accountId, accounts.id))
    .where(eq(accounts.id, session.accountId))
    .get()
  const proofGuard = !policy || policy.guard != null || policy.minimum != null
  return signAccessToken(keys, { ...session, proofGuard }, now)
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
  if (row.minimum === 2 && account.proofVersion === 2) return null
  return (account.proofVersion ?? 1) < row.minimum ? 'upgrade_required' : 'unauthorized'
}

/**
 * Authoritative proof check for a live session read from D1: refuses
 * token/session version mismatches and missing committed proofs with
 * `unauthorized` (never a sticky 426), and obsolete sessions below the
 * committed minimum with `upgrade_required`.
 */
export const liveSessionProofRefusal = (
  session: { proofVersion: number; minimumVersion: number | null },
  tokenProofVersion: 1 | 2
): 'unauthorized' | 'upgrade_required' | null => {
  if (session.proofVersion !== tokenProofVersion) return 'unauthorized'
  if (session.minimumVersion == null)
    return session.proofVersion === 1 ? null : 'unauthorized'
  if (session.minimumVersion === 2 && session.proofVersion === 2) return null
  return session.proofVersion < session.minimumVersion
    ? 'upgrade_required'
    : 'unauthorized'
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
