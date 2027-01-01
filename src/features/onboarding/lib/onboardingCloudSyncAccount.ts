import { accountKey, accountKeyAvailable } from '@/app/account/accountKey'
import { logger } from '@/lib/logger'
import { accountSessions } from '@/lib/serverAccount'

let revealedKey: Uint8Array | null = null

export const getOnboardingRevealedKey = (): Uint8Array | null => revealedKey

export const rememberOnboardingRevealedKey = (key: Uint8Array | null): void => {
  revealedKey = key
}

export const forgetOnboardingAccountState = (): void => {
  revealedKey = null
}

export async function prepareOnboardingCloudSyncAccount(
  interactive = false
): Promise<void> {
  if (!accountKeyAvailable()) return
  try {
    const existing = await accountKey.peek()
    const key = existing ?? (await accountKey.getOrCreate())
    if (!existing) revealedKey = key
    if (interactive) {
      await accountSessions.ensure(key, { retry: true })
      return
    }
    void accountSessions.ensure().catch((error) => {
      logger.debug('[onboarding] cloud sync session warmup failed', error)
    })
  } catch (error) {
    logger.warn('[onboarding] cloud sync account setup failed', error)
  }
}
