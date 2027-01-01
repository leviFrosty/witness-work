import { deviceAccountKey } from '@/lib/accountKey'
import { fromB64u } from '@/lib/bytes'
import { isKnownOffline } from '@/lib/http/online'
import i18n from '@/lib/locales'
import { getPasskey } from '@/lib/passkeys'
import { PASSKEY_RP_ID } from '@/lib/passkeys/rpId'
import { bearerOptions } from '@/lib/serverAccount'
import {
  finishPasskeyStepUp,
  startPasskeyStepUp,
} from '@/lib/serverAccount/passkeyClient'
import {
  createPasskeyStepUp,
  type StepUpResult,
} from '@/lib/serverAccount/stepUp'
import { toast } from '@/stores/toasts'

export async function requestAndroidStepUp(): Promise<StepUpResult> {
  const key = await deviceAccountKey.peek()
  if (!key) return { status: 'cancelled' }
  const options = bearerOptions(fromB64u(key))
  const stepUp = createPasskeyStepUp({
    online: () => !isKnownOffline(),
    challenge: () => startPasskeyStepUp({ rpId: PASSKEY_RP_ID }, options),
    get: getPasskey,
    assert: (args) => finishPasskeyStepUp(args, options),
    elapsed: () => globalThis.performance.now(),
  })
  const prepared = await stepUp.prepare()
  const result =
    prepared.status === 'ready' ? await stepUp.complete(prepared) : prepared
  if (result.status === 'noPasskey')
    toast.error(i18n.t('stepUp_noPasskeyTitle'), {
      message: i18n.t('stepUp_noPasskeyAndroid'),
    })
  else if (result.status === 'failed' || result.status === 'offline')
    toast.error(i18n.t('stepUp_title'), {
      message: i18n.t(
        result.status === 'failed' && result.reason === 'no_credentials'
          ? 'stepUp_failedNoCredentials'
          : 'stepUp_failedRefused'
      ),
    })
  return result
}
