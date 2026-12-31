import { and, eq } from 'drizzle-orm'
import { accountProofs, accounts } from '../accounts/schema'
import { accountsDb } from '../accounts/store'
import type { CommittedAccountProof } from './accountEnvelope'

/** No lookup by a client-supplied signing key, no staged or retired keys. */
export async function loadCommittedAccountProof(
  d1: D1Database,
  accountId: string
): Promise<CommittedAccountProof | null> {
  const record = await accountsDb(d1)
    .select({
      accountId: accounts.id,
      accountPub: accounts.accountPub,
      keyEpoch: accounts.keyEpoch,
      minimumVersion: accountProofs.minimumVersion,
      generation: accountProofs.generation,
      publicKey: accountProofs.publicKey,
    })
    .from(accounts)
    .innerJoin(
      accountProofs,
      and(
        eq(accounts.id, accountProofs.accountId),
        eq(accounts.keyEpoch, accountProofs.keyEpoch)
      )
    )
    .where(eq(accounts.id, accountId))
    .get()
  return record ?? null
}
