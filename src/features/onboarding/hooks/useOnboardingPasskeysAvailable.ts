import { useEffect, useState } from 'react'
import { readPasskeyOffer } from '@/app/account/passkeyOffer'
import { analytics } from '@/lib/analytics'
import { onAccountChange } from '@/lib/serverAccount'
import { usePreferences } from '@/stores/preferences'

export default function useOnboardingPasskeysAvailable(
  reached: boolean,
  {
    cloudSyncAvailable = false,
    cloudSyncOptedIn = false,
  }: {
    cloudSyncAvailable?: boolean
    cloudSyncOptedIn?: boolean
  } = {}
): boolean {
  const allowNewAccount = cloudSyncAvailable && cloudSyncOptedIn
  const eligible = !cloudSyncAvailable || cloudSyncOptedIn
  const [checked, setChecked] = useState<{
    allowNewAccount: boolean
    offer: boolean
  } | null>(null)
  const [held, setHeld] = useState<boolean | null>(() =>
    reached && eligible
      ? usePreferences.getState().onboardingPasskeysOffered === true
      : null
  )

  useEffect(() => {
    if (held !== null) return
    let current = true
    const check = () =>
      void readPasskeyOffer({ allowNewAccount }).then((offer) => {
        if (current) setChecked({ allowNewAccount, offer: offer === 'offer' })
      })
    check()
    const unsubscribe = onAccountChange(check)
    return () => {
      current = false
      unsubscribe()
    }
  }, [held, allowNewAccount])

  useEffect(() => {
    if (!reached || !eligible || held !== null) return
    if (checked?.allowNewAccount !== allowNewAccount) return
    setHeld(checked.offer)
    usePreferences.getState().set({ onboardingPasskeysOffered: checked.offer })
    if (checked.offer) analytics.capture('passkey_onboarding_shown')
  }, [reached, eligible, held, checked, allowNewAccount])

  const live =
    checked?.allowNewAccount === allowNewAccount ? checked.offer : false
  return held ?? live
}
