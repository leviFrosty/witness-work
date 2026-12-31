import type { Harness } from './buddies'
import { ACCESS_TOKEN_SECONDS, IAT_SKEW_SECONDS } from '../accounts/tokens'

/** Move only the in-memory database's clock past the token-drain window. */
export const reserveProof = (h: Harness, accountId: string) => {
  const db = h.accountsDb!.db
  let seconds = Math.floor(Date.now() / 1000)
  db.function('unixepoch', () => seconds)
  db.prepare('INSERT INTO account_proof_guards (account_id) VALUES (?)').run(accountId)
  return (elapsed = ACCESS_TOKEN_SECONDS + 2 * IAT_SKEW_SECONDS + 1) => {
    seconds += elapsed
    return seconds * 1000
  }
}
