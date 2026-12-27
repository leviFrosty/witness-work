import { accountSignedMessage, rekeyNewKeyMessage } from '../accounts/contracts'
import { bytesToBase64Url } from '../crypto'

const encoder = new TextEncoder()

const randomBytes = (size: number): Uint8Array => {
  const bytes = new Uint8Array(size)
  crypto.getRandomValues(bytes)
  return bytes
}

export const inviteSecrets = async () => {
  const claimSecret = randomBytes(32)
  const verifier = new Uint8Array(await crypto.subtle.digest('SHA-256', claimSecret))
  return {
    inviteId: bytesToBase64Url(randomBytes(16)),
    claimSecret: bytesToBase64Url(claimSecret),
    claimVerifier: bytesToBase64Url(verifier),
  }
}

export const burst = async <T extends { status: number }>(
  limit: number,
  send: (i: number) => Promise<T>
): Promise<{ statuses: number[]; refused: T | null }> => {
  const statuses: number[] = []
  for (let i = 0; i < 2 * limit + 1; i++) {
    const res = await send(i)
    statuses.push(res.status)
    if (res.status === 429) return { statuses, refused: res }
  }
  return { statuses, refused: null }
}

export interface KeySigner {
  readonly publicKey: string
  sign(message: Uint8Array): Promise<Uint8Array>
}

export const rekeyPayload = async (
  currentKey: KeySigner,
  newKey: KeySigner,
  keyEpoch = 0,
  historySize = 300
) => {
  const bytes = encoder.encode(
    JSON.stringify({
      accountPub: currentKey.publicKey,
      ts: Date.now(),
      nonce: bytesToBase64Url(randomBytes(16)),
      newAccountPub: newKey.publicKey,
      keyEpoch,
      history: bytesToBase64Url(randomBytes(historySize)),
    })
  )
  return {
    payload: bytesToBase64Url(bytes),
    signature: bytesToBase64Url(
      await currentKey.sign(accountSignedMessage('account/rekey', bytes))
    ),
    newSignature: bytesToBase64Url(await newKey.sign(rekeyNewKeyMessage(bytes))),
  }
}
